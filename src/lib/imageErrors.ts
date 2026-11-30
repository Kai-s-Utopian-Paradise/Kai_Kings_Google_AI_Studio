// Friendly text for image-generation failures returned by the API.

export const SAFETY_BLOCK_MESSAGE =
  "Google's image safety filter blocked this photo. Try a less revealing angle (front or side), a cropped photo, or a built-in sample.";

export const SOFTENED_NOTE = "Softened for Google's safety filter";

export const FAL_NOTE = 'Rendered via Fal';

export const HF_NOTE = 'Rendered via free backup model';

export const HF_QUOTA_MESSAGE =
  "Google's filter blocked this photo and the free backup model is out of its daily GPU quota. Try again later, or try a front or side angle.";

const RAW_SAFETY_PATTERN = /(IMAGE_SAFETY|IMAGE_PROHIBITED_CONTENT|PROHIBITED_CONTENT|finishReason=SAFETY|blockReason=)/i;

/** True when the API response (or a raw error string) is a Google safety block. */
export function isSafetyBlockResponse(data: any): boolean {
  if (data?.isSafetyBlock) return true;
  const text = [data?.error, data?.details].filter((v) => typeof v === 'string').join(' ');
  return RAW_SAFETY_PATTERN.test(text);
}

/** Error message to show the user, never the raw finishReason=IMAGE_SAFETY string. */
export function friendlyImageError(data: any, fallback: string): string {
  if (isSafetyBlockResponse(data)) return data?.hfQuotaHit ? HF_QUOTA_MESSAGE : SAFETY_BLOCK_MESSAGE;
  return (typeof data?.error === 'string' && data.error) || fallback;
}
