// Fal image-to-image fallback, used only after Google's models AND the softened Google
// retry were all safety-blocked, and only when FAL_KEY is set. Sends the ORIGINAL
// (non-softened) prompt plus the reference photo to a Fal edit model via the fal
// queue REST API. Never logs or returns the key, image data or full URLs.
//
// Default model: fal-ai/qwen-image-edit-2511 (Qwen Image Edit 2511). Input params used:
//   prompt (string), image_urls (string[]; data URIs accepted), image_size (enum),
//   num_images (1), output_format ('png'), enable_safety_checker (false).
// Output: { images: [{ url, content_type, width, height }], has_nsfw_concepts, seed, prompt }.
// Note from fal's schema: disabling the safety checker requires account authorization;
// unauthorized requests are still checked, and flagged images may come back black.
// Override the model with FAL_IMAGE_MODEL (must accept prompt + image_urls).

export const DEFAULT_FAL_IMAGE_MODEL = 'fal-ai/qwen-image-edit-2511';
const FAL_QUEUE_BASE = 'https://queue.fal.run';
const DEFAULT_TIMEOUT_MS = 150_000;
const POLL_INTERVAL_MS = 1_500;

export interface FalImageResult {
  imageUrl: string; // data URI
  usedModel: string;
  notes: string;
}

export class FalFallbackError extends Error {
  status: number | null;
  constructor(message: string, status: number | null = null) {
    super(message);
    this.name = 'FalFallbackError';
    this.status = status;
  }
}

type FetchLike = (input: string, init?: any) => Promise<any>;

export interface FalFallbackOptions {
  fetchImpl?: FetchLike;
  timeoutMs?: number;
  pollIntervalMs?: number;
  env?: NodeJS.ProcessEnv;
}

export function getFalKey(env: NodeJS.ProcessEnv = process.env): string {
  return (env.FAL_KEY || '').trim();
}

export function isFalConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return getFalKey(env).length > 0;
}

export function getFalImageModel(env: NodeJS.ProcessEnv = process.env): string {
  return (env.FAL_IMAGE_MODEL || '').trim() || DEFAULT_FAL_IMAGE_MODEL;
}

/** Maps the app's aspect ratios to fal's image_size enum. */
export function falImageSizeFor(aspectRatio: string): string {
  switch (aspectRatio) {
    case '1:1':
      return 'square_hd';
    case '4:3':
      return 'landscape_4_3';
    case '16:9':
      return 'landscape_16_9';
    case '9:16':
      return 'portrait_16_9';
    case '3:4':
    default:
      return 'portrait_4_3';
  }
}

export function buildFalInput(prompt: string, imageDataUri: string, aspectRatio: string) {
  return {
    prompt,
    image_urls: [imageDataUri],
    image_size: falImageSizeFor(aspectRatio),
    num_images: 1,
    output_format: 'png',
    enable_safety_checker: false,
  };
}

// Strip anything that looks like a key or a URL query string before it reaches logs / clients.
function redact(text: string, key: string): string {
  let out = String(text || '');
  if (key) out = out.split(key).join('[redacted]');
  return out.replace(/Key\s+[A-Za-z0-9:_\-.]+/g, 'Key [redacted]').slice(0, 300);
}

async function readJson(res: any, key: string, stage: string): Promise<any> {
  const raw = await res.text();
  if (!res.ok) {
    let message = raw;
    try {
      const parsed = JSON.parse(raw);
      message = typeof parsed?.detail === 'string' ? parsed.detail : JSON.stringify(parsed?.detail ?? parsed);
    } catch {
      /* keep raw */
    }
    throw new FalFallbackError(`fal ${stage} failed (${res.status}): ${redact(message, key)}`, res.status);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new FalFallbackError(`fal ${stage} returned non-JSON`, res.status);
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function toDataUri(url: string, fetchImpl: FetchLike, fallbackMime: string): Promise<string> {
  if (url.startsWith('data:')) return url;
  const res = await fetchImpl(url);
  if (!res.ok) throw new FalFallbackError(`fal image download failed (${res.status})`, res.status);
  const mime = (res.headers?.get?.('content-type') || fallbackMime || 'image/png').split(';')[0];
  const buf = Buffer.from(await res.arrayBuffer());
  if (!buf.length) throw new FalFallbackError('fal image download was empty');
  return `data:${mime};base64,${buf.toString('base64')}`;
}

/**
 * Runs the Fal edit model with the original prompt + reference image (data URI).
 * Throws FalFallbackError on any failure. Caller must check isFalConfigured() first.
 */
export async function runFalImageFallback(
  prompt: string,
  imageDataUri: string,
  aspectRatio: string,
  opts: FalFallbackOptions = {}
): Promise<FalImageResult> {
  const env = opts.env ?? process.env;
  const key = getFalKey(env);
  if (!key) throw new FalFallbackError('FAL_KEY is not set');
  const fetchImpl: FetchLike = opts.fetchImpl ?? (globalThis.fetch as any);
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pollMs = opts.pollIntervalMs ?? POLL_INTERVAL_MS;
  const model = getFalImageModel(env);
  const headers = { Authorization: `Key ${key}`, 'Content-Type': 'application/json' };

  const submitRes = await fetchImpl(`${FAL_QUEUE_BASE}/${model}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(buildFalInput(prompt, imageDataUri, aspectRatio)),
  });
  const submitted = await readJson(submitRes, key, 'submit');
  const requestId: string | undefined = submitted?.request_id;
  const statusUrl: string = submitted?.status_url || (requestId ? `${FAL_QUEUE_BASE}/${model}/requests/${requestId}/status` : '');
  const responseUrl: string = submitted?.response_url || (requestId ? `${FAL_QUEUE_BASE}/${model}/requests/${requestId}` : '');
  if (!statusUrl || !responseUrl) throw new FalFallbackError('fal submit returned no request id');

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const statusRes = await fetchImpl(statusUrl, { headers: { Authorization: `Key ${key}` } });
    const status = await readJson(statusRes, key, 'status');
    const state = String(status?.status || '').toUpperCase();
    if (state === 'COMPLETED') {
      if (status?.error) throw new FalFallbackError(`fal job error: ${redact(String(status.error), key)}`);
      break;
    }
    if (state && !['IN_QUEUE', 'IN_PROGRESS'].includes(state)) {
      throw new FalFallbackError(`fal job ended with status ${redact(state, key)}`);
    }
    if (Date.now() > deadline) throw new FalFallbackError('fal job timed out');
    await sleep(pollMs);
  }

  const resultRes = await fetchImpl(responseUrl, { headers: { Authorization: `Key ${key}` } });
  const result = await readJson(resultRes, key, 'result');
  const image = result?.images?.[0];
  if (!image?.url) throw new FalFallbackError('fal result had no image');
  const imageUrl = await toDataUri(String(image.url), fetchImpl, image.content_type || 'image/png');
  const nsfwFlag = Array.isArray(result?.has_nsfw_concepts) && result.has_nsfw_concepts[0] === true;
  return {
    imageUrl,
    usedModel: model,
    notes: nsfwFlag ? 'fal flagged this image as NSFW (it may be blacked out if the account is not authorized to disable the safety checker).' : '',
  };
}
