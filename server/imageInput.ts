// Normalizes image payloads sent by the browser before they go to Gemini as inlineData.
// Accepts a data URL (data:<mime>;base64,<data>) or raw base64 / base64url.
// Vertex AI rejects anything that is not clean standard base64 with
// "Invalid value at 'contents[0].parts[0].inline_data.data' (TYPE_BYTES)".

export const IMAGE_READ_ERROR = 'Image could not be read, please re-upload as JPG or PNG';

// Image types Gemini accepts as inline input. SVG and GIF are not on the list.
export const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/heic',
  'image/heif',
]);

export class ImageInputError extends Error {
  readonly status = 400;
  constructor(message: string = IMAGE_READ_ERROR) {
    super(message);
    this.name = 'ImageInputError';
  }
}

export type InlineImage = { mimeType: string; data: string };

function sniffMimeType(data: string): string | null {
  // Magic bytes, read from the first base64 characters.
  if (data.startsWith('iVBORw0KGgo')) return 'image/png';
  if (data.startsWith('/9j/')) return 'image/jpeg';
  if (data.startsWith('UklGR')) return 'image/webp';
  if (data.startsWith('R0lGOD')) return 'image/gif';
  if (data.startsWith('PHN2Zy') || data.startsWith('PD94bWwg')) return 'image/svg+xml';
  // ISO-BMFF "ftyp" box at byte 4 (HEIC/HEIF/AVIF).
  try {
    const head = Buffer.from(data.slice(0, 24), 'base64').toString('latin1');
    if (head.slice(4, 8) === 'ftyp') {
      const brand = head.slice(8, 12);
      if (/^(heic|heix|hevc|hevx|heim|heis)$/.test(brand)) return 'image/heic';
      if (/^(mif1|msf1)$/.test(brand)) return 'image/heif';
      if (/^(avif|avis)$/.test(brand)) return 'image/avif';
    }
  } catch {
    // fall through
  }
  return null;
}

/**
 * Returns clean { mimeType, data } for Gemini inlineData, or throws ImageInputError (HTTP 400).
 */
export function normalizeImageInput(input: unknown): InlineImage {
  if (typeof input !== 'string') throw new ImageInputError();
  let raw = input.trim();
  if (!raw) throw new ImageInputError();

  let declaredMime: string | null = null;
  if (/^data:/i.test(raw)) {
    const comma = raw.indexOf(',');
    if (comma < 0) throw new ImageInputError();
    const header = raw.slice(5, comma); // e.g. "image/png;base64"
    const params = header.split(';').map((p) => p.trim().toLowerCase());
    declaredMime = params[0] || null;
    if (!params.includes('base64')) {
      // e.g. data:image/svg+xml;utf8,<svg ...> is not image bytes Gemini can read.
      if (declaredMime === 'image/svg+xml') {
        throw new ImageInputError('SVG images are not supported, please re-upload as JPG or PNG');
      }
      throw new ImageInputError();
    }
    raw = raw.slice(comma + 1);
    // Some clients URL-encode the payload.
    if (/%[0-9a-f]{2}/i.test(raw)) {
      try {
        raw = decodeURIComponent(raw);
      } catch {
        throw new ImageInputError();
      }
    }
  }

  // Strip whitespace, convert base64url to standard base64, fix padding.
  let data = raw.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  if (!data || !/^[A-Za-z0-9+/]+$/.test(data) || data.length % 4 === 1) {
    throw new ImageInputError();
  }
  data += '='.repeat((4 - (data.length % 4)) % 4);

  // Must decode to a non-trivial byte payload.
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length < 16) throw new ImageInputError();

  const sniffed = sniffMimeType(data);
  let mimeType = declaredMime === 'image/jpg' ? 'image/jpeg' : declaredMime;
  // Trust the actual bytes over the label when they disagree or the label is missing.
  if (sniffed && sniffed !== mimeType) mimeType = sniffed;
  if (!mimeType) throw new ImageInputError();

  if (mimeType === 'image/svg+xml') {
    throw new ImageInputError('SVG images are not supported, please re-upload as JPG or PNG');
  }
  if (!SUPPORTED_IMAGE_MIME_TYPES.has(mimeType)) {
    throw new ImageInputError();
  }

  return { mimeType, data };
}
