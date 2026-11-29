// Run: npx tsx scripts/test-image-input.ts
import assert from 'node:assert/strict';
import { normalizeImageInput, ImageInputError, IMAGE_READ_ERROR } from '../server/imageInput.ts';

// 1x1 PNG
const PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const pngBytes = Buffer.from(PNG, 'base64');
const JPEG_HEAD = Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(0x3f)]).toString('base64');

let passed = 0;
function ok(name: string, fn: () => void) {
  fn();
  passed++;
  console.log(`ok - ${name}`);
}
function rejects(name: string, input: unknown, msg = IMAGE_READ_ERROR) {
  ok(name, () => {
    assert.throws(
      () => normalizeImageInput(input),
      (e: unknown) => e instanceof ImageInputError && e.status === 400 && e.message === msg
    );
  });
}

ok('data URL', () => {
  const r = normalizeImageInput(`data:image/png;base64,${PNG}`);
  assert.equal(r.mimeType, 'image/png');
  assert.deepEqual(Buffer.from(r.data, 'base64'), pngBytes);
});
ok('raw base64 (mime sniffed)', () => {
  const r = normalizeImageInput(PNG);
  assert.equal(r.mimeType, 'image/png');
  assert.equal(r.data, PNG);
});
ok('base64url without padding', () => {
  const url = pngBytes.toString('base64url');
  assert.ok(!url.includes('='));
  const r = normalizeImageInput(url);
  assert.equal(r.data, PNG);
  assert.equal(r.mimeType, 'image/png');
});
ok('whitespace / line breaks stripped', () => {
  const wrapped = `data:image/png;base64,${PNG.match(/.{1,20}/g)!.join('\n ')}`;
  assert.equal(normalizeImageInput(wrapped).data, PNG);
});
ok('image/jpg label -> image/jpeg', () => {
  assert.equal(normalizeImageInput(`data:image/jpg;base64,${JPEG_HEAD}`).mimeType, 'image/jpeg');
});
ok('wrong label corrected by magic bytes', () => {
  assert.equal(normalizeImageInput(`data:image/jpeg;base64,${PNG}`).mimeType, 'image/png');
});
rejects('empty string', '');
rejects('undefined', undefined);
rejects('garbage text', 'hello world, not an image!!');
rejects('too short', 'AAAA');
rejects('raw base64 of unknown type', Buffer.from('just some plain text bytes here').toString('base64'));
rejects(
  'svg utf8 data URL (sample cards)',
  `data:image/svg+xml;utf8,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"></svg>')}`,
  'SVG images are not supported, please re-upload as JPG or PNG'
);
rejects(
  'svg base64 data URL',
  `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10"></svg>').toString('base64')}`,
  'SVG images are not supported, please re-upload as JPG or PNG'
);
rejects('gif', `data:image/gif;base64,${Buffer.from('GIF89a' + 'x'.repeat(30)).toString('base64')}`);
rejects('data URL with no comma', 'data:image/png;base64');

console.log(`\n${passed} passed`);
