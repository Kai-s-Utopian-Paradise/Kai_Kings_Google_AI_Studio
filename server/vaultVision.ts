// Private Catalog & Archive (kaidagodsemperor.info/#vault) vision endpoint.
// Analyzes a small preview JPEG with Gemini (same server-side client as the rest
// of this server) and returns strict catalog JSON. Stateless: images are never
// stored or logged. CORS is limited to the kaidagodsemperor.info site.
import type express from 'express';
import type { GoogleGenAI } from '@google/genai';
import { normalizeImageInput, ImageInputError } from './imageInput.ts';

type Deps = {
  getClient: () => GoogleGenAI;
  getModel: () => string;
};

const ALLOWED_ORIGINS = new Set(['https://kaidagodsemperor.info', 'https://www.kaidagodsemperor.info']);
const MAX_BASE64_CHARS = 4 * 1024 * 1024; // ~3 MB decoded
const PATTERNS = ['Solid', 'Print', 'Lace / Mesh', 'Satin / Metallic'];
const ALBUMS = ['Ready to Post', 'Thong Archive', 'Warm-Up Clips', 'Toy Sets', 'AI vs Real'];
const CROSS_PROMO = 'Warm-ups on RedGifs: kaithagodking | More at allmylinks.com/blkmalethonger8';

function applyCors(req: express.Request, res: express.Response): boolean {
  const origin = String(req.headers.origin || '');
  res.setHeader('Vary', 'Origin');
  if (ALLOWED_ORIGINS.has(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    res.setHeader('Access-Control-Max-Age', '3600');
    return true;
  }
  return false;
}

const EMOJI_RE = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu;
function clean(v: unknown, max = 600): string {
  return typeof v === 'string' ? v.replace(EMOJI_RE, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, max) : '';
}

function normCut(v: unknown): string {
  const s = String(v || '').toLowerCase();
  if (/side[\s-]*tie/.test(s)) return 'Side-Tie G-String';
  if (/g[\s-]*string/.test(s)) return 'G-String';
  if (/cheeky/.test(s)) return 'Cheeky Brief';
  if (/bikini/.test(s)) return 'Low-Rise Bikini Brief';
  return 'Thong';
}
function normPattern(v: unknown): string {
  const s = String(v || '').toLowerCase();
  const hit = PATTERNS.find((p) => p.toLowerCase() === s);
  if (hit) return hit;
  if (/lace|mesh|sheer|fishnet/.test(s)) return 'Lace / Mesh';
  if (/satin|metal|silk|shiny|gloss/.test(s)) return 'Satin / Metallic';
  if (/print|pattern|stripe|floral|logo|graphic|plaid|camo|leopard/.test(s)) return 'Print';
  return 'Solid';
}
function toBool(v: unknown): boolean {
  return v === true || v === 'true' || v === 1;
}

function buildPrompt(mediaType: string, durationSec: number, fileName: string): string {
  const isVideo = mediaType === 'video';
  return [
    "You are cataloging an adult content creator's own consented photo (or a video frame) of himself wearing men's underwear. Analyze ONLY what is visible.",
    'Return ONLY a JSON object with exactly these keys:',
    '- color: Identify the exact primary color(s) of ONLY the underwear garment (thong/g-string/brief) itself, lowercase plain words (e.g. "orange", "hot pink", "black") - ignore shirts, bedsheets, skin, walls, and background lighting. If the garment has a white base with colored print, say e.g. "white and red" or "white with holiday print" rather than guessing a tint from shadows.',
    '- pattern: exactly one of "Solid", "Print", "Lace / Mesh", "Satin / Metallic".',
    '- cut: exactly one of "Thong", "G-String", "Side-Tie G-String", "Cheeky Brief", "Low-Rise Bikini Brief". If the back is not visible, choose "Thong". Never answer just "briefs".',
    '- faceVisible: boolean. Return true ONLY when actual human facial features - eyes, nose, mouth, or a clear recognizable facial profile - are visibly present in the image. Return faceVisible: false for back/booty shots, neck-down or chin-down crops, shoulders, feet, hands, or hair/locs alone without visible eyes/nose/mouth. When unsure whether a face is visible, return false.',
    '- hasToy: boolean. true if any adult toy (dildo, plug, vibrator, etc.) is visible.',
    '- album: exactly one of "Ready to Post", "Thong Archive", "Warm-Up Clips", "Toy Sets", "AI vs Real". Use "Toy Sets" if a toy is visible; "Warm-Up Clips" for a short clip; "AI vs Real" for AI/anime art; otherwise "Ready to Post" or "Thong Archive". Only choose "AI vs Real" if the image is clearly AI-generated or anime-style artwork, not merely a simple or flat photo.',
    '- title: punchy, audience-grabbing teaser title, no emojis, naming the real underwear color and exact cut.',
    '- caption: playful, confident, plain-text caption with NO emojis, using the exact cut name, ending with: ' + CROSS_PROMO,
    '- tags: space-separated hashtags including #Thong #MaleThong #Pantyboy #BlackMaleBooty #BoysInThongs plus color, cut and toy tags.',
    '- notes: short practical private note. If faceVisible is true, warn that the face is visible and keep it private only. If hasToy is true, add "Toy-only X posts -> Gay Twitter or Femboy NSFW".' +
      (isVideo && durationSec >= 25 && durationSec <= 70 ? ' The clip is ' + Math.round(durationSec) + 's, so add "40-60s RedGifs warm-up ready".' : ''),
    'Context: media type ' + (isVideo ? 'video' : 'photo') + (durationSec ? ', duration ' + Math.round(durationSec) + 's' : '') + (fileName ? ', file name hint "' + fileName.slice(0, 80).replace(/"/g, '') + '"' : '') + '.',
  ].join('\n');
}

function parseJson(text: string): any {
  const t = text.replace(/```json/gi, '').replace(/```/g, '').trim();
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a >= 0 && b > a) return JSON.parse(t.slice(a, b + 1));
  throw new Error('bad json');
}

function isSafety(resp: any): boolean {
  const c = resp?.candidates?.[0];
  const fr = String(c?.finishReason || '');
  const br = String(resp?.promptFeedback?.blockReason || '');
  return /SAFETY|PROHIBITED|BLOCKLIST|IMAGE_SAFETY|SPII/i.test(fr) || !!br;
}

export function registerVaultVision(app: express.Express, deps: Deps) {
  app.options('/api/vault-vision', (req, res) => {
    applyCors(req, res);
    res.status(204).end();
  });

  app.post('/api/vault-vision', async (req, res) => {
    const allowed = applyCors(req, res);
    res.setHeader('Cache-Control', 'no-store');
    if (!allowed) return res.status(403).json({ fallback: true, reason: 'origin' });
    try {
      const body = req.body || {};
      let raw = typeof body.imageBase64 === 'string' ? body.imageBase64 : typeof body.image === 'string' ? body.image : '';
      if (!raw) return res.status(400).json({ fallback: true, reason: 'no_image' });
      if (raw.length > MAX_BASE64_CHARS) return res.status(413).json({ fallback: true, reason: 'too_large' });
      const mime = typeof body.mimeType === 'string' ? body.mimeType : typeof body.mime === 'string' ? body.mime : '';
      if (mime && !raw.startsWith('data:')) raw = 'data:' + mime + ';base64,' + raw;
      let image;
      try { image = normalizeImageInput(raw); } catch (e) {
        if (e instanceof ImageInputError) return res.status(400).json({ fallback: true, reason: 'bad_image' });
        throw e;
      }
      const mediaType = String(body.mediaType || body.kind || 'photo');
      const durationSec = Number(body.durationSec ?? body.duration ?? 0) || 0;
      const fileName = typeof body.fileName === 'string' ? body.fileName : '';
      const prompt = buildPrompt(mediaType, durationSec, fileName);

      const ai = deps.getClient();
      const models = Array.from(new Set([deps.getModel(), 'gemini-2.5-flash']));
      let resp: any = null;
      let lastErr: any = null;
      for (const model of models) {
        try {
          resp = await ai.models.generateContent({
            model,
            contents: [{ role: 'user', parts: [{ inlineData: { mimeType: image.mimeType, data: image.data } }, { text: prompt }] }],
            config: {
              responseMimeType: 'application/json',
              temperature: 0.6,
              safetySettings: [
                { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_NONE' },
                { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_NONE' },
              ] as any,
            },
          });
          lastErr = null;
          break;
        } catch (err: any) {
          lastErr = err;
          if (!/not found|404|NOT_FOUND|unsupported/i.test(String(err?.message || err))) break;
        }
      }
      if (lastErr || !resp) {
        console.warn('vault-vision: model call failed:', String(lastErr?.message || lastErr).slice(0, 200));
        return res.status(200).json({ fallback: true, reason: 'error' });
      }
      const text: string = resp.text || resp.candidates?.[0]?.content?.parts?.map((p: any) => p.text || '').join('') || '';
      if (!text) {
        return res.status(200).json({ fallback: true, reason: isSafety(resp) ? 'safety' : 'empty' });
      }
      let g: any;
      try { g = parseJson(text); } catch { return res.status(200).json({ fallback: true, reason: 'parse' }); }
      if (Array.isArray(g)) g = g[0] || {};

      const faceVisible = toBool(g.faceVisible);
      const hasToy = toBool(g.hasToy);
      const cut = normCut(g.cut);
      const color = clean(Array.isArray(g.color) ? g.color.join(' and ') : g.color, 60).toLowerCase() || 'bold';
      let album = ALBUMS.includes(g.album) ? g.album : hasToy ? 'Toy Sets' : mediaType === 'video' ? 'Warm-Up Clips' : 'Ready to Post';
      if (hasToy) album = 'Toy Sets';
      let caption = clean(g.caption, 1200);
      if (!caption.includes('allmylinks.com/blkmalethonger8')) caption = (caption ? caption + '\n\n' : '') + CROSS_PROMO;
      let tags = clean(Array.isArray(g.tags) ? g.tags.join(' ') : g.tags, 600);
      if (!tags) tags = '#Thong #MaleThong #Pantyboy #BlackMaleBooty #BoysInThongs';
      const notes: string[] = [];
      const gn = clean(g.notes, 400);
      if (gn) notes.push(gn);
      if (faceVisible && !/face/i.test(gn)) notes.push('Face visible: keep this private only, not for public posts.');
      if (hasToy && !/Gay Twitter/i.test(gn)) notes.push('Toy-only X posts -> Gay Twitter or Femboy NSFW. Keep faceless for public posts.');
      if (mediaType === 'video' && durationSec >= 25 && durationSec <= 70 && !/warm-up ready/i.test(gn)) notes.push('40-60s RedGifs warm-up ready');

      return res.status(200).json({
        color,
        pattern: normPattern(g.pattern),
        cut,
        faceVisible,
        hasToy,
        album,
        title: clean(g.title, 140),
        caption,
        tags,
        notes: notes.join('\n'),
      });
    } catch (err: any) {
      console.warn('vault-vision error:', String(err?.message || err).slice(0, 200));
      return res.status(200).json({ fallback: true, reason: 'error' });
    }
  });
}
