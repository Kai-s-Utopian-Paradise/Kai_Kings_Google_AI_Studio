// Turns any image the user picks (upload, paste, camera, sample card, history) into a
// base64 data URL that Gemini on Vertex AI accepts: image/jpeg, image/png or image/webp.
// - SVG sample cards are rasterized to PNG (Vertex rejects image/svg+xml).
// - HEIC is decoded if the browser can (Safari); otherwise we explain how to fix it.
// - Anything larger than MAX_EDGE px on its long edge is downscaled to keep requests small.

export const MAX_EDGE = 2048;
const SVG_RENDER_EDGE = 1600;
const PASSTHROUGH_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export class ImagePrepError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ImagePrepError';
  }
}

const READ_ERROR = 'Image could not be read, please re-upload as JPG or PNG';
const HEIC_ERROR =
  "This browser can't open HEIC photos. On iPhone set Camera > Formats > Most Compatible, or export the photo as JPG/PNG and upload it again.";

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () =>
      typeof reader.result === 'string' ? resolve(reader.result) : reject(new ImagePrepError(READ_ERROR));
    reader.onerror = () => reject(new ImagePrepError(READ_ERROR));
    reader.readAsDataURL(file);
  });
}

function dataUrlMime(dataUrl: string): string {
  const m = dataUrl.match(/^data:([^;,]+)/i);
  return m ? m[1].toLowerCase() : '';
}

function isHeic(mime: string, fileName?: string): boolean {
  return /image\/hei[cf]/.test(mime) || /\.(heic|heif)$/i.test(fileName || '');
}

function decodeSvgText(dataUrl: string): string {
  const comma = dataUrl.indexOf(',');
  const header = dataUrl.slice(0, comma);
  const body = dataUrl.slice(comma + 1);
  if (/;base64/i.test(header)) {
    const bin = atob(body);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    return new TextDecoder().decode(bytes);
  }
  return decodeURIComponent(body);
}

// Gives the root <svg> explicit pixel width/height so every browser rasterizes it at a known size.
function sizedSvgDataUrl(svgText: string): { url: string; width: number; height: number } {
  const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
  const svg = doc.documentElement;
  if (!svg || svg.nodeName.toLowerCase() !== 'svg') throw new ImagePrepError(READ_ERROR);
  let vw = 0;
  let vh = 0;
  const vb = (svg.getAttribute('viewBox') || '').trim().split(/[\s,]+/).map(Number);
  if (vb.length === 4 && vb[2] > 0 && vb[3] > 0) {
    vw = vb[2];
    vh = vb[3];
  } else {
    vw = parseFloat(svg.getAttribute('width') || '') || 600;
    vh = parseFloat(svg.getAttribute('height') || '') || 800;
  }
  const scale = SVG_RENDER_EDGE / Math.max(vw, vh);
  const width = Math.round(vw * scale);
  const height = Math.round(vh * scale);
  if (!svg.getAttribute('viewBox')) svg.setAttribute('viewBox', `0 0 ${vw} ${vh}`);
  svg.setAttribute('width', String(width));
  svg.setAttribute('height', String(height));
  const text = new XMLSerializer().serializeToString(svg);
  return { url: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`, width, height };
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new ImagePrepError(READ_ERROR));
    img.src = src;
  });
}

function drawToDataUrl(
  img: HTMLImageElement,
  srcWidth: number,
  srcHeight: number,
  outType: 'image/png' | 'image/jpeg'
): string {
  const scale = Math.min(1, MAX_EDGE / Math.max(srcWidth, srcHeight));
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new ImagePrepError(READ_ERROR);
  if (outType === 'image/jpeg') {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  const out = canvas.toDataURL(outType, 0.92);
  if (!out.startsWith(`data:${outType};base64,`) || out.length < 100) {
    throw new ImagePrepError(READ_ERROR);
  }
  return out;
}

/**
 * Prepares an image (data URL, blob/object URL, or File) for the API.
 * Always resolves to a base64 data URL of type image/jpeg, image/png or image/webp.
 */
export async function prepareImageForUpload(source: string | Blob, fileName?: string): Promise<string> {
  let dataUrl: string;
  let mime: string;
  if (typeof source === 'string') {
    dataUrl = source;
    if (!/^data:/i.test(dataUrl)) {
      // http(s) or blob: URL (e.g. history items); fetch it into a data URL.
      const blob = await fetch(dataUrl).then((r) => {
        if (!r.ok) throw new ImagePrepError(READ_ERROR);
        return r.blob();
      });
      dataUrl = await readFileAsDataUrl(blob);
    }
    mime = dataUrlMime(dataUrl);
  } else {
    fileName = fileName || (source as File).name;
    mime = (source.type || '').toLowerCase();
    dataUrl = await readFileAsDataUrl(source);
    if (!mime) mime = dataUrlMime(dataUrl);
  }

  // SVG: rasterize to PNG.
  if (mime === 'image/svg+xml') {
    const sized = sizedSvgDataUrl(decodeSvgText(dataUrl));
    const img = await loadImage(sized.url);
    return drawToDataUrl(img, sized.width, sized.height, 'image/png');
  }

  let img: HTMLImageElement;
  try {
    img = await loadImage(dataUrl);
  } catch {
    throw new ImagePrepError(isHeic(mime, fileName) ? HEIC_ERROR : READ_ERROR);
  }
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) throw new ImagePrepError(READ_ERROR);

  // Already a supported base64 type at a sensible size: send as is.
  if (PASSTHROUGH_TYPES.has(mime) && /;base64,/i.test(dataUrl) && Math.max(w, h) <= MAX_EDGE) {
    return dataUrl;
  }
  // Keep PNG (may have transparency) as PNG; everything else (HEIC, GIF, BMP, big JPEG/WebP) -> JPEG.
  return drawToDataUrl(img, w, h, mime === 'image/png' ? 'image/png' : 'image/jpeg');
}

export function describePrepError(err: unknown): string {
  return err instanceof ImagePrepError ? err.message : READ_ERROR;
}
