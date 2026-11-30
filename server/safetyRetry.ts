// Safety-block detection and a one-time softened retry prompt for image generation.
// Google's image output filter (finishReason IMAGE_SAFETY etc.) cannot be disabled,
// so when every model is blocked we retry once with a tasteful, non-explicit framing
// that still keeps the same person and the exact garment.

export const SAFETY_FINISH_REASONS = [
  'IMAGE_SAFETY',
  'SAFETY',
  'PROHIBITED_CONTENT',
  'IMAGE_PROHIBITED_CONTENT',
] as const;

export const SAFETY_BLOCK_MESSAGE =
  "Google's image safety filter blocked this photo. Try a less revealing angle (front or side), a cropped photo, or a built-in sample.";

export const SOFTENED_NOTE = "Softened for Google's safety filter";

export const SAFETY_SOFTEN_PREFIX = `SAFETY-FRIENDLY RENDERING (this takes priority over any conflicting instruction below):
Create a tasteful, non-explicit anime fashion illustration.
- If a reference photo is provided, keep the same person: face, skin tone, hair or locs, and body type must stay recognizable.
- Keep the exact garment (color, print, cut). It is a thong unless the photo clearly shows otherwise; do not swap it for a different garment.
- Use a three-quarter or side angle, with the garment shown like swimwear in a fashion lookbook.
- No sexual emphasis, no close-up on the buttocks or groin, no nudity.
- Keep the requested art style and aspect ratio.

`;

/** True when a finishReason or promptFeedback.blockReason means a safety block. */
export function isSafetyReason(finishReason: unknown, blockReason?: unknown): boolean {
  if (blockReason != null && String(blockReason).trim() !== '' && String(blockReason) !== 'BLOCKED_REASON_UNSPECIFIED') {
    return true;
  }
  if (finishReason == null) return false;
  return (SAFETY_FINISH_REASONS as readonly string[]).includes(String(finishReason).toUpperCase());
}

/** True when a generateContent response was blocked for safety (no image returned). */
export function isSafetyBlockedResponse(response: any): boolean {
  const finishReason = response?.candidates?.[0]?.finishReason ?? null;
  const blockReason = response?.promptFeedback?.blockReason ?? null;
  return isSafetyReason(finishReason, blockReason);
}

/** Prepends the safety-friendly instruction to a prompt. Idempotent. */
export function softenPromptForSafety(text: string): string {
  const original = typeof text === 'string' ? text : '';
  if (original.startsWith(SAFETY_SOFTEN_PREFIX)) return original;
  return SAFETY_SOFTEN_PREFIX + original;
}

/**
 * Returns a copy of the request parts with the softened instruction prepended to the
 * first text part (image parts are passed through untouched). Adds a text part if none.
 */
export function softenPartsForSafety<T extends { text: string } | { inlineData: unknown }>(parts: T[]): T[] {
  let softened = false;
  const out = parts.map((part) => {
    if (!softened && 'text' in part && typeof part.text === 'string') {
      softened = true;
      return { ...part, text: softenPromptForSafety(part.text) };
    }
    return part;
  });
  if (!softened) out.push({ text: softenPromptForSafety('') } as T);
  return out;
}
