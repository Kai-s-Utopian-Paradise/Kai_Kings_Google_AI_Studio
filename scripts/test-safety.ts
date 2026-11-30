// Run: npx tsx scripts/test-safety.ts
import assert from 'node:assert/strict';
import {
  isSafetyReason,
  isSafetyBlockedResponse,
  softenPromptForSafety,
  softenPartsForSafety,
  SAFETY_SOFTEN_PREFIX,
  SAFETY_BLOCK_MESSAGE,
} from '../server/safetyRetry.ts';
import { friendlyImageError, isSafetyBlockResponse, SAFETY_BLOCK_MESSAGE as FE_SAFETY_BLOCK_MESSAGE } from '../src/lib/imageErrors.ts';

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}

const blocked = (finishReason: string) => ({ candidates: [{ finishReason, content: { parts: [] } }] });

for (const r of ['IMAGE_SAFETY', 'SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_PROHIBITED_CONTENT']) {
  ok(`detects finishReason=${r}`, () => assert.equal(isSafetyBlockedResponse(blocked(r)), true));
}
ok('detects promptFeedback.blockReason', () =>
  assert.equal(isSafetyBlockedResponse({ promptFeedback: { blockReason: 'OTHER' }, candidates: [] }), true)
);
ok('ignores BLOCKED_REASON_UNSPECIFIED', () =>
  assert.equal(isSafetyBlockedResponse({ promptFeedback: { blockReason: 'BLOCKED_REASON_UNSPECIFIED' } }), false)
);
ok('STOP is not a safety block', () => assert.equal(isSafetyBlockedResponse(blocked('STOP')), false));
ok('MAX_TOKENS is not a safety block', () => assert.equal(isSafetyReason('MAX_TOKENS', null), false));
ok('empty response is not a safety block', () => assert.equal(isSafetyBlockedResponse({}), false));

ok('softenPromptForSafety prepends instruction and keeps original', () => {
  const out = softenPromptForSafety('Transform into Makoto Shinkai style.');
  assert.ok(out.startsWith(SAFETY_SOFTEN_PREFIX));
  assert.ok(out.endsWith('Transform into Makoto Shinkai style.'));
  assert.match(out, /thong/);
  assert.doesNotMatch(out, /brief/i);
  assert.match(out, /three-quarter or side angle/);
  assert.match(out, /no nudity/i);
});
ok('softenPromptForSafety is idempotent', () => {
  const once = softenPromptForSafety('x');
  assert.equal(softenPromptForSafety(once), once);
});
ok('softenPartsForSafety keeps image part and softens text part', () => {
  const img = { inlineData: { mimeType: 'image/png', data: 'AAAA' } };
  const textPart = { text: 'prompt' };
  const parts: Array<typeof img | typeof textPart> = [img, textPart];
  const out = softenPartsForSafety(parts);
  assert.equal(out[0], img);
  assert.equal((out[1] as { text: string }).text, SAFETY_SOFTEN_PREFIX + 'prompt');
  assert.equal(textPart.text, 'prompt', 'input not mutated');
});
ok('softenPartsForSafety adds text part when missing', () => {
  const out = softenPartsForSafety([{ inlineData: { mimeType: 'image/png', data: 'AAAA' } }]);
  assert.equal(out.length, 2);
});

ok('frontend: 422 isSafetyBlock shows friendly message', () =>
  assert.equal(friendlyImageError({ error: SAFETY_BLOCK_MESSAGE, isSafetyBlock: true }, 'x'), SAFETY_BLOCK_MESSAGE)
);
ok('frontend: raw finishReason=IMAGE_SAFETY is replaced', () => {
  const data = { error: 'finishReason=IMAGE_SAFETY' };
  assert.equal(isSafetyBlockResponse(data), true);
  assert.equal(friendlyImageError(data, 'x'), SAFETY_BLOCK_MESSAGE);
});
ok('frontend: other errors pass through', () =>
  assert.equal(friendlyImageError({ error: '404 NOT_FOUND: model' }, 'x'), '404 NOT_FOUND: model')
);
ok('frontend and server messages match', () => assert.equal(FE_SAFETY_BLOCK_MESSAGE, SAFETY_BLOCK_MESSAGE));

console.log(`\n${passed} passed`);
