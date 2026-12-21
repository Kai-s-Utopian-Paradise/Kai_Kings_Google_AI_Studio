import express from 'express';
import dotenv from 'dotenv';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Modality } from '@google/genai';
import { normalizeImageInput, ImageInputError, IMAGE_READ_ERROR, type InlineImage } from './server/imageInput.ts';
import { registerVaultVision } from './server/vaultVision.ts';
import { isSafetyBlockedResponse, softenPartsForSafety, SAFETY_BLOCK_MESSAGE } from './server/safetyRetry.ts';
import { isFalConfigured, runFalImageFallback, FalFallbackError } from './server/falFallback.ts';
import { isHfFallbackEnabled, runHfImageFallback, HfFallbackError } from './server/hfFallback.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Helper to get Gemini client
// Two backends:
// - Default (unchanged): Gemini Developer API with GEMINI_API_KEY (AI Studio key).
//   Google Cloud Free Trial ($300) credits do NOT pay for this.
// - Opt-in: Vertex AI when GOOGLE_GENAI_USE_VERTEXAI=true. Auth comes from the
//   Cloud Run service account (Application Default Credentials), no API key, and
//   usage bills to the project's Cloud Billing account, where eligible Free Trial
//   credits apply.
function useVertexAI(): boolean {
  return (process.env.GOOGLE_GENAI_USE_VERTEXAI || '').toLowerCase() === 'true';
}

function getGeminiClient(locationOverride?: string): GoogleGenAI {
  if (useVertexAI()) {
    const project = process.env.GOOGLE_CLOUD_PROJECT;
    if (!project) {
      throw new Error('GOOGLE_GENAI_USE_VERTEXAI=true but GOOGLE_CLOUD_PROJECT is not set.');
    }
    return new GoogleGenAI({
      vertexai: true,
      project,
      // "global" has the widest Gemini model availability; override if needed.
      location: locationOverride || process.env.GOOGLE_CLOUD_LOCATION || 'global',
    });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY environment variable is not set. Please set it in Settings > Secrets.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

// Helper to parse GenAI errors cleanly
function parseGenAIError(err: any): { isQuotaError: boolean; message: string } {
  const raw = err?.message || err?.toString() || '';
  const isQuota =
    raw.includes('RESOURCE_EXHAUSTED') ||
    raw.includes('429') ||
    raw.includes('Quota exceeded') ||
    raw.includes('free_tier_requests') ||
    raw.includes('limit: 0');

  if (isQuota) {
    if (useVertexAI()) {
      return {
        isQuotaError: true,
        message:
          'Vertex AI quota or billing limit reached for this project. Check Vertex AI quotas and the billing account in Google Cloud console.',
      };
    }
    return {
      isQuotaError: true,
      message:
        'Image generation with Gemini requires an API key with pay-as-you-go billing enabled (free tier quota limit for image models is 0). Please select or update your API key in AI Studio to enable image generation.',
    };
  }

  // Attempt to parse nested JSON error if present
  try {
    const jsonMatch = raw.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]);
      if (parsed.error?.message) {
        return { isQuotaError: false, message: parsed.error.message };
      }
    }
  } catch {
    // ignore
  }

  return { isQuotaError: false, message: raw || 'Image processing failed. Please try again.' };
}

function redactSensitiveText(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z\-_]{10,}/g, '[redacted-api-key]')
    .replace(/([?&]key=)[^&\s]+/gi, '$1[redacted-api-key]')
    .replace(/data:[a-zA-Z0-9.+-]+\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+/g, '[redacted-image-data]')
    .replace(/\b[A-Za-z0-9+/]{200,}={0,2}\b/g, '[redacted-base64]');
}

function describeGoogleError(err: any): { status: unknown; code: unknown; message: string } {
  let bodyError = err?.error;
  const rawMessage = typeof err?.message === 'string' ? err.message : '';
  if (!bodyError && rawMessage) {
    try {
      const jsonMatch = rawMessage.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        bodyError = parsed?.error ?? parsed;
      }
    } catch {
      // The SDK often stores the Google error JSON in Error.message.
    }
  }
  const status = bodyError?.status ?? err?.status ?? err?.statusCode ?? null;
  const code = bodyError?.code ?? err?.code ?? err?.status ?? null;
  const messageSource =
    (typeof bodyError?.message === 'string' && bodyError.message) ||
    rawMessage ||
    (err ? String(err) : 'Unknown Google API error');
  return { status, code, message: redactSensitiveText(messageSource) };
}

function formatGoogleError(googleError: { status: unknown; code: unknown; message: string }): string {
  const status = googleError.status == null ? '' : String(googleError.status);
  const code = googleError.code == null ? '' : String(googleError.code);
  const label =
    status && code && status !== code ? `${status} ${code}` : status || code || 'error';
  return `${label}: ${googleError.message}`;
}

function describeMissingImage(response: any): {
  finishReason: unknown;
  blockReason: unknown;
  promptFeedback: { blockReason: unknown; safetyRatings: unknown };
  safetyRatings: unknown;
  text: string | null;
} {
  const candidate = response?.candidates?.[0];
  const parts = candidate?.content?.parts ?? [];
  const text = redactSensitiveText(
    parts
      .map((part: any) => (typeof part?.text === 'string' ? part.text : ''))
      .filter(Boolean)
      .join(' ')
  ).slice(0, 500);
  const blockReason = response?.promptFeedback?.blockReason ?? null;
  return {
    finishReason: candidate?.finishReason ?? null,
    blockReason,
    promptFeedback: {
      blockReason,
      safetyRatings: response?.promptFeedback?.safetyRatings ?? null,
    },
    safetyRatings: candidate?.safetyRatings ?? null,
    text: text || null,
  };
}

// Image payload helper: accepts a data URL or raw base64/base64url and returns clean
// standard base64 + a supported mimeType. Sends a 400 JSON error and returns null otherwise.
function readImageOr400(res: express.Response, input: unknown): InlineImage | null {
  try {
    return normalizeImageInput(input);
  } catch (err) {
    const message = err instanceof ImageInputError ? err.message : IMAGE_READ_ERROR;
    res.status(400).json({ error: message, isImageError: true });
    return null;
  }
}

// Text / analysis model. Override with TEXT_MODEL.
const DEFAULT_TEXT_MODEL = 'gemini-3.8-flash';
function getTextModel(): string {
  return (process.env.TEXT_MODEL || '').trim() || DEFAULT_TEXT_MODEL;
}

// ---------------------------------------------------------------------------
// Image generation (shared by transform, edit, create and AnimeLock)
// ---------------------------------------------------------------------------
// Models are tried in order until one returns an image. Both defaults are GA on
// Vertex AI at location "global" and also exist on the Gemini Developer API:
// - gemini-nano-banana-2.1 (Nano Banana 2.1, global only on Vertex)
// - gemini-3.1-flash-image (Nano Banana 2, global / us / eu on Vertex)
// The old *-preview image ids and all Imagen 3/4 models were retired on Vertex
// in 2026, so they are not used. Override with IMAGE_MODELS="id1,id2".
const DEFAULT_IMAGE_MODELS = ['gemini-nano-banana-2.1', 'gemini-3.1-flash-image'];
const IMAGE_ASPECT_RATIOS = ['1:1', '3:4', '4:3', '9:16', '16:9'];

function getImageModels(): string[] {
  const fromEnv = (process.env.IMAGE_MODELS || '')
    .split(',')
    .map((m) => m.trim())
    .filter(Boolean);
  return fromEnv.length ? fromEnv : DEFAULT_IMAGE_MODELS;
}

// Gemini image models are served from "global" on Vertex, even if
// GOOGLE_CLOUD_LOCATION points text calls at a region. Override with
// GOOGLE_CLOUD_IMAGE_LOCATION. Ignored in API-key mode.
function getImageClient(): GoogleGenAI {
  return getGeminiClient(process.env.GOOGLE_CLOUD_IMAGE_LOCATION || 'global');
}

function normalizeAspectRatio(aspectRatio: unknown, fallback = '3:4'): string {
  return typeof aspectRatio === 'string' && IMAGE_ASPECT_RATIOS.includes(aspectRatio) ? aspectRatio : fallback;
}

type ImagePart = { inlineData: { mimeType: string; data: string } } | { text: string };

interface ImageResult {
  imageUrl: string;
  usedModel: string;
  notes: string;
  lastError: any;
  missingImageReason: string;
  // True when no image came back and at least one model was blocked by Google's
  // safety filter (IMAGE_SAFETY / SAFETY / PROHIBITED_CONTENT / blockReason).
  safetyBlocked: boolean;
  // True when the image came from the one-time softened safety retry.
  softened: boolean;
  // Which backend produced the image.
  provider: 'google' | 'huggingface' | 'fal';
  // Set when the free Hugging Face fallback was attempted and failed (already redacted).
  hfError?: string;
  // Set when the Fal fallback was attempted and failed (already redacted).
  falError?: string;
}

async function generateImage(ai: GoogleGenAI, parts: ImagePart[], aspectRatio: string): Promise<ImageResult> {
  const result: ImageResult = {
    imageUrl: '',
    usedModel: '',
    notes: '',
    lastError: null,
    missingImageReason: '',
    safetyBlocked: false,
    softened: false,
    provider: 'google',
  };

  for (const modelName of getImageModels()) {
    try {
      console.log(`Image generation with model: ${modelName} (${useVertexAI() ? 'Vertex AI' : 'API key'})`);
      const response = await ai.models.generateContent({
        model: modelName,
        contents: [{ role: 'user', parts }],
        config: {
          responseModalities: [Modality.TEXT, Modality.IMAGE],
          imageConfig: {
            aspectRatio: normalizeAspectRatio(aspectRatio) as any,
            imageSize: '1K',
          },
        },
      });

      let notes = '';
      const candidate = response.candidates?.[0];
      for (const part of candidate?.content?.parts ?? []) {
        if (part.inlineData?.data) {
          const outMime = part.inlineData.mimeType || 'image/png';
          result.imageUrl = `data:${outMime};base64,${part.inlineData.data}`;
        } else if (part.text) {
          notes += part.text + ' ';
        }
      }

      if (result.imageUrl) {
        result.usedModel = modelName;
        result.notes = notes.trim();
        return result;
      }

      const missingImage = describeMissingImage(response);
      const reasonParts = [
        missingImage.finishReason ? `finishReason=${String(missingImage.finishReason)}` : '',
        missingImage.blockReason ? `blockReason=${String(missingImage.blockReason)}` : '',
        missingImage.text ? `text=${missingImage.text}` : '',
      ].filter(Boolean);
      result.missingImageReason = reasonParts.join('; ') || 'model returned no image part';
      if (isSafetyBlockedResponse(response)) result.safetyBlocked = true;
      console.error(`Model ${modelName} returned no image part:`, missingImage);
    } catch (err: any) {
      console.error(`Model ${modelName} image generation failed:`, describeGoogleError(err));
      result.lastError = err;
    }
  }

  if (result.imageUrl) result.safetyBlocked = false;
  return result;
}

// Runs generateImage; if no model returned an image because of a safety block, retries
// ONCE with a softened, non-explicit prompt (same person, same garment, same style and
// aspect ratio). Logs only route / model / softened flag, never image data or keys.
async function generateImageWithSafetyRetry(
  ai: GoogleGenAI,
  parts: ImagePart[],
  aspectRatio: string,
  route: string
): Promise<ImageResult> {
  const first = await generateImage(ai, parts, aspectRatio);
  if (first.imageUrl) {
    console.log(`[${route}] image ok: model=${first.usedModel} softened=no`);
    return first;
  }
  if (!first.safetyBlocked) {
    console.warn(`[${route}] image failed (not a safety block): softened=no`);
    return first;
  }

  console.warn(`[${route}] safety block on all models; retrying once with softened prompt`);
  const retry = await generateImage(ai, softenPartsForSafety(parts), aspectRatio);
  retry.softened = true;
  if (retry.imageUrl) {
    console.log(`[${route}] image ok: model=${retry.usedModel} softened=yes`);
    return retry;
  }
  console.warn(`[${route}] softened retry failed: safetyBlocked=${retry.safetyBlocked ? 'yes' : 'no'} softened=yes`);
  if (!retry.safetyBlocked) return retry;

  // Fallbacks use the ORIGINAL prompt + reference photo, so they only apply to requests
  // that carry a reference image. Order: free Hugging Face Spaces, then Fal (FAL_KEY only).
  const imagePart = parts.find((p): p is { inlineData: { mimeType: string; data: string } } => 'inlineData' in p);
  const textPart = parts.find((p): p is { text: string } => 'text' in p);
  if (!imagePart || !textPart) {
    console.warn(`[${route}] fallbacks skipped: no reference image`);
    return retry;
  }
  const imageDataUri = `data:${imagePart.inlineData.mimeType};base64,${imagePart.inlineData.data}`;
  const ratio = normalizeAspectRatio(aspectRatio);

  if (isHfFallbackEnabled()) {
    try {
      console.warn(`[${route}] trying free huggingface fallback`);
      const hf = await runHfImageFallback(textPart.text, imageDataUri, ratio);
      console.log(`[${route}] image ok: provider=huggingface model=${hf.usedModel} softened=no`);
      return {
        imageUrl: hf.imageUrl,
        usedModel: hf.usedModel,
        notes: hf.notes,
        lastError: null,
        missingImageReason: '',
        safetyBlocked: false,
        softened: false,
        provider: 'huggingface',
      };
    } catch (err) {
      const message = err instanceof HfFallbackError ? err.message : 'huggingface fallback failed';
      console.error(`[${route}] huggingface fallback failed: ${message}`);
      retry.hfError = message;
    }
  } else {
    console.warn(`[${route}] huggingface fallback skipped: HF_FALLBACK=off`);
  }

  if (!isFalConfigured()) {
    console.warn(`[${route}] fal fallback skipped: FAL_KEY not set`);
    return retry;
  }
  try {
    console.warn(`[${route}] trying fal fallback`);
    const fal = await runFalImageFallback(textPart.text, imageDataUri, ratio);
    console.log(`[${route}] image ok: provider=fal model=${fal.usedModel} softened=no`);
    return {
      imageUrl: fal.imageUrl,
      usedModel: fal.usedModel,
      notes: fal.notes,
      lastError: null,
      missingImageReason: '',
      safetyBlocked: false,
      softened: false,
      provider: 'fal',
    };
  } catch (err) {
    const message = err instanceof FalFallbackError ? err.message : 'fal fallback failed';
    console.error(`[${route}] fal fallback failed: ${message}`);
    retry.falError = message;
    return retry;
  }
}

function sendImageFailure(res: express.Response, result: ImageResult) {
  if (result.safetyBlocked) {
    return res.status(422).json({
      error: SAFETY_BLOCK_MESSAGE,
      isSafetyBlock: true,
      softenedRetryTried: result.softened,
      hfTried: !!result.hfError,
      hfQuotaHit: !!result.hfError && /quota/i.test(result.hfError),
      falTried: !!result.falError,
      details: [result.missingImageReason, result.hfError, result.falError].filter(Boolean).join(' | ') || undefined,
    });
  }
  const parsed = parseGenAIError(result.lastError);
  const googleError = result.lastError ? describeGoogleError(result.lastError) : null;
  const reason = googleError ? formatGoogleError(googleError) : result.missingImageReason || parsed.message;
  return res.status(parsed.isQuotaError ? 429 : 500).json({
    error: parsed.isQuotaError ? parsed.message : reason,
    isQuotaError: parsed.isQuotaError,
    details: googleError?.message || result.missingImageReason || undefined,
  });
}

// AnimeLock: one fixed prompt + a reference photo -> consistent MAPPA-style 2D cel
// frame in vertical 9:16. The prompt is intentionally locked (new photos carry the
// outfit and setting). Set ANIMELOCK_PROMPT to swap in a private locked prompt
// without committing it to this repo.
const DEFAULT_ANIMELOCK_PROMPT = `Redraw the person in this reference photo as a single frame of modern 2D Japanese TV anime in a locked MAPPA-style cel look (Jujutsu Kaisen / Chainsaw Man era).
STYLE (never changes): clean, confident ink linework with consistent line weight; flat cel colors with hard-edged two-tone shadows and crisp rim light; bold, high-contrast cinematic grading. Pure 2D cel animation only: no painterly or semi-realistic rendering, no photographic textures, no 3D look, no half-photo/half-drawing blend.
IDENTITY (match the photo exactly): face structure, skin tone, hair or locs and their colors, glasses, tattoos, body proportions, pose and expression. The viewer must instantly recognize the same person.
FROM THE PHOTO: keep the exact clothing (cut, color, fit, prints, waistbands) and the setting and lighting direction, redrawn as an anime background.
FRAME: vertical 9:16. Keep the source photo's exact crop, framing and camera angle (distance, height and tilt): do not zoom out, re-frame, rotate or reveal parts of the body or scene that the photo does not show. One single image. No text, captions, logos, watermarks, borders or split panels.
NO FACE ADDED: if the photo shows the subject from behind or with the head out of frame, keep it that way. Do not invent a face, profile, glasses, ears, neck or shoulders; if hair or locs are only a blur at the edge, draw only dark hair or locs there.
NO TEXT ANYWHERE: no letters, words, numbers, logos, brand marks or watermarks, including on clothing, waistbands and trims.
PRINTS AND TRIM EXACT: keep every print or pattern exactly as in the photo (for example tiger stripes stay tiger stripes at the same scale, direction and colors); never invent, simplify, blur or replace a print. Keep lace trim details (scalloped lace edges on waistbands and leg lines) and the garment's silhouette and fit.`;

function getAnimeLockPrompt(): string {
  return (process.env.ANIMELOCK_PROMPT || '').trim() || DEFAULT_ANIMELOCK_PROMPT;
}

/**
 * 1. Deep Feature & Garment Analysis using the text model (TEXT_MODEL, default gemini-3.8-flash)
 * Scans the user's portrait/outfit and identifies distinct facial features, hair structure,
 * and intricate garment attributes (textures, patterns, color schemes, cuts, accessories).
 */
registerVaultVision(app, { getClient: () => getGeminiClient(), getModel: () => getTextModel() });

app.post('/api/analyze-features', async (req, res) => {
  try {
    const { imageBase64 } = req.body;
    if (!imageBase64) {
      return res.status(400).json({ error: 'Image data is required' });
    }

    const image = readImageOr400(res, imageBase64);
    if (!image) return;
    const { mimeType, data } = image;
    const ai = getGeminiClient();

    const prompt = `Analyze this image in extreme high-fidelity detail for an anime conversion that MUST maintain 100% accurate, identical personal features and garment details.
The subject is a man wearing men's micro wear. Pay special attention to his cut (men's thong, g-string, side-tie g-string, cheeky brief, or low-rise bikini brief), recording exact strap widths, waistbands, front pouch shape, rear coverage, leg cuts, seam stitching, and contour lines. If the back cut is not visible, assume it is a thong.
Return your analysis in valid JSON format matching this exact JSON structure:
{
  "personalFeatures": {
    "faceShape": "Detailed description of face shape and jawline",
    "eyes": "Eye shape, color, eyelid crease, eyebrow style",
    "hair": "Hair texture, length, styling, parting, bangs, exact color and undertones",
    "distinctiveMarks": "Any freckles, beauty marks, facial hair, glasses, piercings, or distinct contours",
    "expression": "Facial expression and head angle"
  },
  "garmentDetails": {
    "primaryGarments": ["List of distinct garments (e.g., men's black thong, men's g-string, side-tie g-string, cheeky brief, low-rise bikini brief; if the back cut is not visible, call it a thong)"],
    "colors": ["List of primary and accent colors detected in clothing"],
    "patternsAndPrints": "Detailed description of any patterns, stripes, florals, graphics, embroideries, weaves, or logos",
    "texturesAndFabrics": "Description of materials (e.g., micro-rib knit, modal stretch, matte cotton, silk-satin, seamless microfiber)",
    "structuralElements": "Neckline, straps, waistbands, elastic underbands, seams, leg cuts, flatlock stitching, ribbing",
    "accessories": ["Hats, necklaces, rings, watches, belts, scarves, bags"]
  },
  "fidelityAnimePrompt": "A comprehensive, engineered anime transformation prompt that instructs the anime image generator to reproduce this exact individual and their exact garments/undergarments with 100% fidelity in Japanese anime art style."
}
Only output pure JSON. Do not wrap in markdown quotes if possible or use standard json blocks.`;

    const response = await ai.models.generateContent({
      model: getTextModel(),
      contents: [{
        role: 'user',
        parts: [
          {
            inlineData: {
              mimeType,
              data,
            },
          },
          {
            text: prompt,
          },
        ],
      }],
      config: {
        responseMimeType: 'application/json',
      },
    });

    const rawText = response.text || '{}';
    let analysis;
    try {
      analysis = JSON.parse(rawText);
    } catch {
      // Clean possible markdown code fences
      const cleaned = rawText.replace(/```json/g, '').replace(/```/g, '').trim();
      analysis = JSON.parse(cleaned);
    }

    res.json({ success: true, analysis });
  } catch (error: any) {
    console.error('Feature analysis error:', error);
    res.status(500).json({
      error: error.message || 'Failed to analyze features and garments',
      details: error.toString(),
    });
  }
});

/**
 * 2. Anime Transformation (Nano Banana 2.1, falls back to gemini-3.1-flash-image)
 * Preserves user's identity and exact garments into an authentic anime art style.
 */
app.post('/api/transform-anime', async (req, res) => {
  try {
    const {
      imageBase64,
      stylePreset = 'Makoto Shinkai',
      garmentFidelity = 'strict', // 'strict' | 'stylized'
      identityFidelity = 95, // 0-100%
      undergarmentSilhouette = 'Auto-Detect',
      customPrompt = '',
      aspectRatio = '3:4',
      analysis = null,
    } = req.body;

    if (!imageBase64) {
      return res.status(400).json({ error: 'Image data is required' });
    }

    const image = readImageOr400(res, imageBase64);
    if (!image) return;
    const { mimeType, data } = image;
    const ai = getImageClient();

    // Style preset descriptions tailored for authentic Japanese anime aesthetics
    const styleDescriptions: Record<string, string> = {
      'Makoto Shinkai':
        'Makoto Shinkai cinematic aesthetic (Your Name, Weathering With You), breathtaking luminous atmosphere, rich cumulus cloud skies, hyper-detailed golden hour rim lighting, soft lens flare, deep emotional depth, pristine cel shading with delicate watercolor undertones',
      'Studio Ghibli':
        'Classic Studio Ghibli Hayao Miyazaki hand-drawn aesthetic, organic nostalgic warmth, painterly gouache background, rich earth and jewel tones, gentle expressive character line art, soft natural lighting, timeless anime cinema craftsmanship',
      'Kyoto Animation (KyoAni)':
        'Kyoto Animation signature prestige style (Violet Evergarden, Hyouka), exceptionally intricate reflective anime eyes with multi-layered specular highlights, silky hair strands with soft glowing illumination, delicate clean linework, radiant ambient occlusion',
      'MAPPA Action Shonen':
        'Modern MAPPA action anime style (Jujutsu Kaisen, Chainsaw Man), bold sharp ink outlines, high-contrast dynamic chiaroscuro lighting, dramatic cinematic color grading, punchy edge rim lights, intense stylish presence',
      '90s Vintage Cel Shading':
        'Authentic 1990s retro anime aesthetic, nostalgic hand-painted animation cel look, classic bold black ink lines, gentle vintage film grain, warm chromatic aberration, rich vintage color palette, Evangelion and Cowboy Bebop era visual mastery',
      'Cyberpunk Neo-Tokyo':
        'Futuristic Neo-Tokyo anime aesthetic, vibrant holographic cyan and magenta rim lights, reflective rain-slicked atmosphere, sleek technical accents, high-contrast neon illumination, moody cybernetic cityscape ambiance',
      'Modern High-Fashion Anime':
        'Editorial fashion anime illustration, runway-level garment precision, crisp haute couture line work, refined minimalist background, ultra-crisp textile details, sophisticated color harmony',
    };

    const chosenStyle = styleDescriptions[stylePreset] || styleDescriptions['Makoto Shinkai'];

    let garmentInstructions = '';
    if (analysis && analysis.garmentDetails) {
      const g = analysis.garmentDetails;
      garmentInstructions = `
CRITICAL GARMENT REPLICATION REQUIREMENTS:
- Primary clothing to replicate identically: ${g.primaryGarments?.join(', ') || 'user outfit'}.
- Exact color scheme: ${g.colors?.join(', ') || 'match original photo'}.
- Exact patterns and prints: ${g.patternsAndPrints || 'reproduce all fabric motifs, graphics, and embroideries accurately'}.
- Textile texture & finish: ${g.texturesAndFabrics || 'match fabric drape and sheen'}.
- Structural garment cuts: ${g.structuralElements || 'reproduce collars, buttons, seams, and neckline identical to reference'}.
- Accessories: ${g.accessories?.join(', ') || 'reproduce all jewelry, headwear, or accessories'}.
`;
    }

    // Backward compatibility for silhouette values saved by older versions of the app.
    const LEGACY_SILHOUETTE_MAP: Record<string, string> = {
      Thongs: 'Thong',
      'Micro Wear': 'G-string',
      'Cheeky Brief & Strings': 'Side-tie G-string',
      'Seamless High-Waist': 'Low-rise bikini brief',
    };
    const silhouette = LEGACY_SILHOUETTE_MAP[undergarmentSilhouette] || undergarmentSilhouette;

    const silhouetteSpecs: Record<string, string> = {
      Thong: `
CRITICAL MEN'S MICRO WEAR SILHOUETTE (THONG):
- Render a men's THONG on the man's male body: full front pouch, thin rear strap, mid-to-low-rise elastic waistband, and clean edge binding.
- Keep his masculine build and proportions; integrate the thong into the anime cel shading with clean contour lines.`,
      'G-string': `
CRITICAL MEN'S MICRO WEAR SILHOUETTE (G-STRING):
- Render a men's G-STRING on the man's male body: minimal front pouch, string back, and a thin string waistband.
- Keep his masculine build and proportions; render the strings with crisp, fine anime inking.`,
      'Side-tie G-string': `
CRITICAL MEN'S MICRO WEAR SILHOUETTE (SIDE-TIE G-STRING):
- Render a men's SIDE-TIE G-STRING on the man's male body: front pouch, string back, and tie cords knotted at each hip.
- Keep his masculine build and proportions; show the hip ties with clean cel highlights.`,
      'Cheeky brief': `
CRITICAL MEN'S MICRO WEAR SILHOUETTE (CHEEKY BRIEF):
- Render a men's CHEEKY BRIEF on the man's male body: front pouch, partial rear coverage riding up the cheeks, low-rise waistband.
- Keep his masculine build and proportions with clean anime contour lines.`,
      'Low-rise bikini brief': `
CRITICAL MEN'S MICRO WEAR SILHOUETTE (LOW-RISE BIKINI BRIEF):
- Render a men's LOW-RISE BIKINI BRIEF on the man's male body: front pouch, full back coverage, low-rise waistband, and high-cut leg openings.
- Keep his masculine build and proportions with clean anime contour lines.`,
    };

    let silhouetteInstructions = '';
    if (silhouette && silhouette !== 'Auto-Detect') {
      silhouetteInstructions = silhouetteSpecs[silhouette] || silhouetteSpecs['Thong'];
    } else {
      silhouetteInstructions = `
MEN'S MICRO WEAR SILHOUETTE (AUTO-DETECT):
- Replicate the exact men's micro wear cut from the photo on the man's male body. If the back cut is not visible, render it as a thong.`;
    }

    let identityInstructions = '';
    if (analysis && analysis.personalFeatures) {
      const p = analysis.personalFeatures;
      identityInstructions = `
CRITICAL PERSONAL IDENTITY PRESERVATION (Fidelity Target: ${identityFidelity}%):
- Face shape: Maintain the distinctive ${p.faceShape}.
- Eyes: Translate ${p.eyes} faithfully into anime character eyes with identical color, shape, and gaze.
- Hairstyle: Accurately reproduce ${p.hair} with identical cut, parting, volume, and color in anime rendering.
- Distinctive features: Preserve ${p.distinctiveMarks || 'all unique facial traits'} identically.
- Demographics & Skin tone: Maintain exact ethnicity and natural skin tone.
`;
    }

    const masterPrompt = `Transform this photo into an authentic, stunning masterpiece anime illustration in ${chosenStyle}.

${garmentInstructions}
${silhouetteInstructions}
${identityInstructions}

CORE RULES:
1. Maintain ${garmentFidelity === 'strict' ? '100% STRICT IDENTICAL REPLICATION' : 'accurate stylized adaptation'} of all garments and undergarments worn by the subject (including his men's thongs, g-strings, side-tie g-strings, cheeky briefs, low-rise bikini briefs, front pouches, straps, waistbands, seam bindings, and fabric finish), always on his male body. The clothing/undergarments must be instantly recognizable as the exact garments in the source image, rendered in crisp anime cel-shading with accurate folds, seams, logos, patterns, and fabric drape with tasteful, elegant anime studio craftsmanship.
2. Maintain the subject's distinct identity and facial structure: the viewer must immediately recognize the person transformed into anime form.
3. Masterful Japanese anime art direction: elegant clean line art, master-level anime shading and highlights, balanced composition.
${customPrompt ? `Additional User Direction: ${customPrompt}` : ''}
Output a complete, high-resolution anime illustration.`;

    const result = await generateImageWithSafetyRetry(
      ai,
      [{ inlineData: { mimeType, data } }, { text: masterPrompt }],
      aspectRatio,
      'transform-anime'
    );
    if (!result.imageUrl) {
      return sendImageFailure(res, result);
    }

    res.json({
      success: true,
      animeImageUrl: result.imageUrl,
      usedModel: result.usedModel,
      stylePreset,
      undergarmentSilhouette: silhouette,
      notes: result.notes,
      softened: result.softened,
      provider: result.provider,
    });
  } catch (error: any) {
    console.error('Transformation error:', error);
    const parsed = parseGenAIError(error);
    res.status(parsed.isQuotaError ? 429 : 500).json({
      error: parsed.message,
      isQuotaError: parsed.isQuotaError,
      details: error.toString(),
    });
  }
});

/**
 * 3. Edit Existing Anime Image using text prompts
 * Allows iterative modifications (e.g. changing backgrounds, lighting, garment colors, accessories)
 */
app.post('/api/edit-anime', async (req, res) => {
  try {
    const {
      currentAnimeImage,
      editPrompt,
      aspectRatio = '3:4',
    } = req.body;

    if (!currentAnimeImage || !editPrompt) {
      return res.status(400).json({ error: 'currentAnimeImage and editPrompt are required' });
    }

    const image = readImageOr400(res, currentAnimeImage);
    if (!image) return;
    const { mimeType, data } = image;
    const ai = getImageClient();

    const fullEditPrompt = `Edit this anime image according to these specific instructions while strictly maintaining the character's facial identity, anime art style, and clothing continuity:
${editPrompt}
Ensure professional Japanese anime studio production quality.`;

    const result = await generateImageWithSafetyRetry(
      ai,
      [{ inlineData: { mimeType, data } }, { text: fullEditPrompt }],
      aspectRatio,
      'edit-anime'
    );
    if (!result.imageUrl) {
      return sendImageFailure(res, result);
    }

    res.json({
      success: true,
      editedImageUrl: result.imageUrl,
      usedModel: result.usedModel,
      notes: result.notes,
      softened: result.softened,
      provider: result.provider,
    });
  } catch (error: any) {
    console.error('Edit error:', error);
    const parsed = parseGenAIError(error);
    res.status(parsed.isQuotaError ? 429 : 500).json({
      error: parsed.message,
      isQuotaError: parsed.isQuotaError,
      details: error.toString(),
    });
  }
});

/**
 * 4. Text-to-Anime Image Generation
 * Allows creating new anime images directly from text prompts
 */
app.post('/api/create-image', async (req, res) => {
  try {
    const { prompt, stylePreset = 'Makoto Shinkai', aspectRatio = '3:4' } = req.body;

    if (!prompt) {
      return res.status(400).json({ error: 'Prompt is required' });
    }

    const ai = getImageClient();

    const fullPrompt = `Masterpiece Japanese anime artwork, high-definition anime film still in ${stylePreset} style: ${prompt}. Pristine line art, exquisite anime cel-shading, vibrant cinematic lighting, highly detailed garments and textures.`;

    const result = await generateImageWithSafetyRetry(ai, [{ text: fullPrompt }], aspectRatio, 'create-image');
    if (!result.imageUrl) {
      return sendImageFailure(res, result);
    }

    res.json({ success: true, imageUrl: result.imageUrl, usedModel: result.usedModel, softened: result.softened, provider: result.provider });
  } catch (error: any) {
    console.error('Create image error:', error);
    const parsed = parseGenAIError(error);
    res.status(parsed.isQuotaError ? 429 : 500).json({
      error: parsed.message,
      isQuotaError: parsed.isQuotaError,
      details: error.toString(),
    });
  }
});

/**
 * 5. AnimeLock: reference photo + fixed locked prompt -> MAPPA-style 2D cel, vertical 9:16.
 * The prompt never changes per request; the photo carries outfit and setting.
 */
app.post('/api/animelock', async (req, res) => {
  try {
    const { imageBase64 } = req.body;
    if (!imageBase64) {
      return res.status(400).json({ error: 'Image data is required' });
    }

    const image = readImageOr400(res, imageBase64);
    if (!image) return;
    const { mimeType, data } = image;
    const ai = getImageClient();
    const result = await generateImageWithSafetyRetry(
      ai,
      [{ inlineData: { mimeType, data } }, { text: getAnimeLockPrompt() }],
      '9:16',
      'animelock'
    );
    if (!result.imageUrl) {
      return sendImageFailure(res, result);
    }

    res.json({
      success: true,
      animeImageUrl: result.imageUrl,
      usedModel: result.usedModel,
      stylePreset: 'AnimeLock',
      aspectRatio: '9:16',
      notes: result.notes,
      softened: result.softened,
      provider: result.provider,
    });
  } catch (error: any) {
    console.error('AnimeLock error:', error);
    const parsed = parseGenAIError(error);
    res.status(parsed.isQuotaError ? 429 : 500).json({
      error: parsed.message,
      isQuotaError: parsed.isQuotaError,
      details: error.toString(),
    });
  }
});

// Setup Vite middleware or static serving
async function setupVite() {
  if (process.env.NODE_ENV !== 'production') {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true, port: PORT },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.join(__dirname, 'dist')));
    app.get('*', (req, res) => {
      res.sendFile(path.join(__dirname, 'dist', 'index.html'));
    });
  }

  console.log(`Gemini backend: ${useVertexAI() ? 'Vertex AI' : 'Gemini Developer API (API key)'}`);
  console.log(`Image models: ${getImageModels().join(', ')}`);
  console.log(`Text model: ${getTextModel()}`);
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server listening on http://0.0.0.0:${PORT}`);
  });
}

setupVite().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
