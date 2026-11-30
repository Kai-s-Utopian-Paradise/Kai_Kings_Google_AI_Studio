// Free Hugging Face Spaces (ZeroGPU) image-edit fallback. Used only after Google's models
// AND the softened Google retry were safety-blocked, and only for requests that carry a
// reference image. Costs $0: it calls public Spaces through the Gradio HTTP API
// (upload -> /gradio_api/call/<fn> -> SSE result). No new npm dependency.
//
// Spaces tried in order (override with HF_FALLBACK_SPACES, comma-separated keys):
//   kontext -> black-forest-labs/FLUX.1-Kontext-Dev  /infer
//              data: [image, prompt, seed, randomize_seed, guidance_scale, steps]
//   qwen    -> Guaryn/qwen-image-2.1-uncensored-aio-loras  /generate (mode "Edit Image (1 Ref)")
//              data: [prompt, mode, ref_image_1, ref_image_2, lora, lora_strength,
//                     custom_repo, custom_file, aspect_ratio, steps, seed, randomize_seed]
// Neither Space runs an output NSFW checker. Set HF_FALLBACK=off to disable.
// Optional HF_TOKEN (a free read token) gives a much larger ZeroGPU quota than anonymous
// calls. Never logs or returns the token, image data or full file URLs.

export interface HfImageResult {
  imageUrl: string; // data URI
  usedModel: string;
  notes: string;
}

export class HfFallbackError extends Error {
  quotaExceeded: boolean;
  constructor(message: string, quotaExceeded = false) {
    super(message);
    this.name = 'HfFallbackError';
    this.quotaExceeded = quotaExceeded;
  }
}

type FetchLike = (input: string, init?: any) => Promise<any>;

export interface HfFallbackOptions {
  fetchImpl?: FetchLike;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number; // per Space
}

export interface HfSpaceSpec {
  key: string;
  spaceId: string;
  host: string;
  apiName: string;
  buildData: (file: GradioFileData, prompt: string, aspectRatio: string) => unknown[];
}

export interface GradioFileData {
  path: string;
  orig_name: string;
  mime_type: string;
  meta: { _type: 'gradio.FileData' };
}

const DEFAULT_TIMEOUT_MS = 90_000; // per Space; keeps the whole request under Cloud Run's 300s default
const MAX_PROMPT_CHARS = 1500;

export const HF_PRESERVE_PREFIX =
  'Keep the exact same person: same face, skin tone, hairstyle, body, pose, outfit and colors. ';

export function qwenAspectFor(aspectRatio: string): string {
  switch (aspectRatio) {
    case '1:1':
      return 'Square · 1:1 (1024x1024)';
    case '16:9':
      return 'Landscape · 16:9 (1344x768)';
    case '9:16':
      return 'Portrait · 9:16 (768x1344)';
    case '4:3':
      return 'Landscape · 4:3 (1152x864)';
    case '3:4':
    default:
      return 'Portrait · 3:4 (864x1152)';
  }
}

export const HF_SPACES: Record<string, HfSpaceSpec> = {
  kontext: {
    key: 'kontext',
    spaceId: 'black-forest-labs/FLUX.1-Kontext-Dev',
    host: 'https://black-forest-labs-flux-1-kontext-dev.hf.space',
    apiName: 'infer',
    buildData: (file, prompt) => [file, prompt, 0, true, 2.5, 20],
  },
  qwen: {
    key: 'qwen',
    spaceId: 'Guaryn/qwen-image-2.1-uncensored-aio-loras',
    host: 'https://guaryn-qwen-image-2-1-uncensored-aio-loras.hf.space',
    apiName: 'generate',
    buildData: (file, prompt, aspectRatio) => [
      prompt,
      'Edit Image (1 Ref)',
      file,
      null,
      'Anime Consistency',
      1.0,
      '',
      '',
      qwenAspectFor(aspectRatio),
      24,
      0,
      true,
    ],
  },
};

export const DEFAULT_HF_SPACE_ORDER = ['kontext', 'qwen'];

export function isHfFallbackEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return !['off', 'false', '0', 'no'].includes(String(env.HF_FALLBACK || '').trim().toLowerCase());
}

export function getHfSpaces(env: NodeJS.ProcessEnv = process.env): HfSpaceSpec[] {
  const raw = String(env.HF_FALLBACK_SPACES || '').trim();
  const keys = raw ? raw.split(',').map((k) => k.trim().toLowerCase()).filter(Boolean) : DEFAULT_HF_SPACE_ORDER;
  const specs = keys.map((k) => HF_SPACES[k]).filter(Boolean);
  return specs.length ? specs : DEFAULT_HF_SPACE_ORDER.map((k) => HF_SPACES[k]);
}

export function buildHfPrompt(prompt: string): string {
  const p = `${HF_PRESERVE_PREFIX}${String(prompt || '').trim()}`;
  return p.length > MAX_PROMPT_CHARS ? p.slice(0, MAX_PROMPT_CHARS) : p;
}

function getToken(env: NodeJS.ProcessEnv): string {
  return String(env.HF_TOKEN || '').trim();
}

function redact(text: string, token: string): string {
  let out = String(text ?? '');
  if (token) out = out.split(token).join('[redacted]');
  return out.replace(/hf_[A-Za-z0-9]{10,}/g, '[redacted]').replace(/\s+/g, ' ').slice(0, 300);
}

const QUOTA_PATTERN = /(quota|exceeded|ZeroGPU|GPU duration|too many requests|rate limit)/i;

export function parseDataUri(dataUri: string): { mime: string; buf: Buffer } {
  const m = /^data:([^;,]+)?(;base64)?,(.*)$/s.exec(dataUri);
  if (!m) throw new HfFallbackError('reference image is not a data URI');
  const mime = m[1] || 'image/png';
  const buf = m[2] ? Buffer.from(m[3], 'base64') : Buffer.from(decodeURIComponent(m[3]));
  if (!buf.length) throw new HfFallbackError('reference image is empty');
  return { mime, buf };
}

function extFor(mime: string): string {
  if (mime.includes('jpeg') || mime.includes('jpg')) return 'jpg';
  if (mime.includes('webp')) return 'webp';
  return 'png';
}

/** Parses a Gradio SSE stream body; returns the data of the first `complete` event. */
export function parseGradioSse(body: string): { ok: true; data: any } | { ok: false; error: string } {
  const events = String(body || '').split(/\r?\n\r?\n/);
  for (const block of events) {
    let event = '';
    const dataLines: string[] = [];
    for (const line of block.split(/\r?\n/)) {
      if (line.startsWith('event:')) event = line.slice(6).trim();
      else if (line.startsWith('data:')) dataLines.push(line.slice(5).trim());
    }
    const dataRaw = dataLines.join('\n');
    if (event === 'complete') {
      try {
        return { ok: true, data: JSON.parse(dataRaw) };
      } catch {
        return { ok: false, error: 'Space returned unreadable result' };
      }
    }
    if (event === 'error') {
      let msg = dataRaw;
      try {
        const parsed = JSON.parse(dataRaw);
        msg = typeof parsed === 'string' ? parsed : parsed?.message || parsed?.error || (parsed == null ? '' : JSON.stringify(parsed));
      } catch {
        /* keep raw */
      }
      return { ok: false, error: msg || 'Space returned an error (often GPU quota or a busy queue)' };
    }
  }
  return { ok: false, error: 'Space stream ended without a result' };
}

function firstFile(output: any): { url?: string; path?: string; mime_type?: string } | null {
  if (!output) return null;
  if (Array.isArray(output)) {
    for (const item of output) {
      const f = firstFile(item);
      if (f) return f;
    }
    return null;
  }
  if (typeof output === 'object') {
    if (typeof output.url === 'string' || typeof output.path === 'string') return output;
    if (output.image) return firstFile(output.image);
  }
  return null;
}

async function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      p,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new HfFallbackError(`${label} timed out`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function runOneSpace(
  spec: HfSpaceSpec,
  prompt: string,
  image: { mime: string; buf: Buffer },
  aspectRatio: string,
  fetchImpl: FetchLike,
  token: string
): Promise<HfImageResult> {
  const auth: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  const base = `${spec.host}/gradio_api`;

  // 1. Upload the reference image.
  const form = new FormData();
  const name = `reference.${extFor(image.mime)}`;
  form.append('files', new Blob([new Uint8Array(image.buf)], { type: image.mime }), name);
  const upRes = await fetchImpl(`${base}/upload`, { method: 'POST', headers: auth, body: form });
  const upText = await upRes.text();
  if (!upRes.ok) throw new HfFallbackError(`upload failed (${upRes.status}): ${redact(upText, token)}`, QUOTA_PATTERN.test(upText));
  let uploadedPath = '';
  try {
    uploadedPath = JSON.parse(upText)?.[0] || '';
  } catch {
    /* handled below */
  }
  if (!uploadedPath) throw new HfFallbackError('upload returned no file path');
  const file: GradioFileData = { path: uploadedPath, orig_name: name, mime_type: image.mime, meta: { _type: 'gradio.FileData' } };

  // 2. Queue the job.
  const callRes = await fetchImpl(`${base}/call/${spec.apiName}`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ data: spec.buildData(file, prompt, aspectRatio) }),
  });
  const callText = await callRes.text();
  if (!callRes.ok) throw new HfFallbackError(`call failed (${callRes.status}): ${redact(callText, token)}`, QUOTA_PATTERN.test(callText));
  let eventId = '';
  try {
    eventId = JSON.parse(callText)?.event_id || '';
  } catch {
    /* handled below */
  }
  if (!eventId) throw new HfFallbackError('call returned no event id');

  // 3. Read the SSE result.
  const resultRes = await fetchImpl(`${base}/call/${spec.apiName}/${eventId}`, { headers: auth });
  const resultText = await resultRes.text();
  if (!resultRes.ok) throw new HfFallbackError(`result failed (${resultRes.status})`);
  const parsed = parseGradioSse(resultText);
  if (!parsed.ok) throw new HfFallbackError(redact(parsed.error, token), QUOTA_PATTERN.test(parsed.error));

  // 4. Download the output image into a data URI.
  const out = firstFile(parsed.data);
  if (!out) throw new HfFallbackError('Space result had no image');
  const fileUrl = out.url && /^https?:\/\//.test(out.url) ? out.url : `${base}/file=${out.path}`;
  if (!fileUrl.startsWith(spec.host)) throw new HfFallbackError('Space returned an unexpected file host');
  const imgRes = await fetchImpl(fileUrl, { headers: auth });
  if (!imgRes.ok) throw new HfFallbackError(`image download failed (${imgRes.status})`);
  const buf = Buffer.from(await imgRes.arrayBuffer());
  if (!buf.length) throw new HfFallbackError('image download was empty');
  const headerMime = String(imgRes.headers?.get?.('content-type') || '').split(';')[0];
  const mime = headerMime.startsWith('image/') ? headerMime : out.mime_type || (fileUrl.endsWith('.webp') ? 'image/webp' : 'image/png');
  return { imageUrl: `data:${mime};base64,${buf.toString('base64')}`, usedModel: `hf:${spec.spaceId}`, notes: '' };
}

/**
 * Tries each configured free Space in order with the ORIGINAL prompt + reference image.
 * Throws HfFallbackError (message lists each Space's redacted failure) if none returns an image.
 */
export async function runHfImageFallback(
  prompt: string,
  imageDataUri: string,
  aspectRatio: string,
  opts: HfFallbackOptions = {}
): Promise<HfImageResult> {
  const env = opts.env ?? process.env;
  const fetchImpl: FetchLike = opts.fetchImpl ?? (globalThis.fetch as any);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const token = getToken(env);
  const image = parseDataUri(imageDataUri);
  const fullPrompt = buildHfPrompt(prompt);
  const failures: string[] = [];
  let anyQuota = false;

  for (const spec of getHfSpaces(env)) {
    try {
      return await withTimeout(runOneSpace(spec, fullPrompt, image, aspectRatio, fetchImpl, token), timeoutMs, spec.key);
    } catch (err: any) {
      const msg = err instanceof HfFallbackError ? err.message : redact(err?.message || 'request failed', token);
      if (err instanceof HfFallbackError && err.quotaExceeded) anyQuota = true;
      failures.push(`${spec.key}: ${msg}`);
    }
  }
  const hint = anyQuota && !token ? ' (free GPU quota hit; adding a free HF_TOKEN raises it)' : '';
  throw new HfFallbackError(`free backup failed${hint}: ${failures.join(' | ')}`.slice(0, 600), anyQuota);
}
