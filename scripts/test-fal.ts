// Run: npx tsx scripts/test-fal.ts   (no network: fetch is mocked)
import assert from 'node:assert/strict';
import {
  runFalImageFallback,
  buildFalInput,
  falImageSizeFor,
  getFalImageModel,
  isFalConfigured,
  DEFAULT_FAL_IMAGE_MODEL,
  FalFallbackError,
} from '../server/falFallback.ts';

const FAKE_KEY = 'test-key-123:secret-abc';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
let passed = 0;
async function ok(name: string, fn: () => void | Promise<void>) {
  await fn();
  passed++;
  console.log(`ok - ${name}`);
}

function res(status: number, body: any, contentType = 'application/json') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (h: string) => (h.toLowerCase() === 'content-type' ? contentType : null) },
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
    arrayBuffer: async () => PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength),
  };
}

function mockFal(opts: { submitStatus?: number; submitBody?: any; finalState?: string } = {}) {
  const calls: { url: string; init?: any }[] = [];
  let polls = 0;
  const fetchImpl = async (url: string, init?: any) => {
    calls.push({ url, init });
    if (init?.method === 'POST') {
      return res(opts.submitStatus ?? 200, opts.submitBody ?? {
        request_id: 'r1',
        status_url: 'https://queue.fal.run/m/requests/r1/status',
        response_url: 'https://queue.fal.run/m/requests/r1',
      });
    }
    if (url.endsWith('/status')) {
      polls++;
      return res(200, { status: polls < 2 ? 'IN_PROGRESS' : opts.finalState ?? 'COMPLETED' });
    }
    if (url.endsWith('/requests/r1')) {
      return res(200, { images: [{ url: 'https://v3.fal.media/files/x.png', content_type: 'image/png' }], has_nsfw_concepts: [false] });
    }
    if (url.startsWith('https://v3.fal.media/')) return res(200, '', 'image/png');
    return res(404, { detail: 'unexpected' });
  };
  return { calls, fetchImpl };
}

await ok('default model and env override', () => {
  assert.equal(getFalImageModel({}), DEFAULT_FAL_IMAGE_MODEL);
  assert.equal(getFalImageModel({ FAL_IMAGE_MODEL: 'fal-ai/flux-kontext/dev' }), 'fal-ai/flux-kontext/dev');
});
await ok('isFalConfigured', () => {
  assert.equal(isFalConfigured({}), false);
  assert.equal(isFalConfigured({ FAL_KEY: '  ' }), false);
  assert.equal(isFalConfigured({ FAL_KEY: FAKE_KEY }), true);
});
await ok('aspect ratio -> image_size', () => {
  assert.equal(falImageSizeFor('3:4'), 'portrait_4_3');
  assert.equal(falImageSizeFor('9:16'), 'portrait_16_9');
  assert.equal(falImageSizeFor('1:1'), 'square_hd');
  assert.equal(falImageSizeFor('16:9'), 'landscape_16_9');
});
await ok('input disables safety checker and sends data URI', () => {
  const input = buildFalInput('p', 'data:image/png;base64,AAAA', '3:4');
  assert.equal(input.enable_safety_checker, false);
  assert.deepEqual(input.image_urls, ['data:image/png;base64,AAAA']);
  assert.equal(input.num_images, 1);
});
await ok('happy path: submit, poll, fetch result, download -> data URI', async () => {
  const m = mockFal();
  const out = await runFalImageFallback('ORIGINAL PROMPT', 'data:image/png;base64,AAAA', '3:4', {
    fetchImpl: m.fetchImpl, pollIntervalMs: 1, env: { FAL_KEY: FAKE_KEY },
  });
  assert.ok(out.imageUrl.startsWith('data:image/png;base64,'));
  assert.equal(Buffer.from(out.imageUrl.split(',')[1], 'base64').toString('hex'), PNG.toString('hex'));
  assert.equal(out.usedModel, DEFAULT_FAL_IMAGE_MODEL);
  const submit = m.calls[0];
  assert.equal(submit.url, `https://queue.fal.run/${DEFAULT_FAL_IMAGE_MODEL}`);
  assert.equal(submit.init.headers.Authorization, `Key ${FAKE_KEY}`);
  const body = JSON.parse(submit.init.body);
  assert.equal(body.prompt, 'ORIGINAL PROMPT');
  assert.equal(body.enable_safety_checker, false);
  // CDN download must not carry the key
  const dl = m.calls.find((c) => c.url.startsWith('https://v3.fal.media/'))!;
  assert.equal(dl.init, undefined);
});
await ok('submit error is redacted and never contains the key', async () => {
  const m = mockFal({ submitStatus: 401, submitBody: { detail: `Invalid key ${FAKE_KEY}` } });
  await assert.rejects(
    runFalImageFallback('p', 'data:image/png;base64,AAAA', '3:4', { fetchImpl: m.fetchImpl, env: { FAL_KEY: FAKE_KEY } }),
    (e: unknown) => e instanceof FalFallbackError && e.status === 401 && !e.message.includes(FAKE_KEY) && !e.message.includes('secret-abc')
  );
});
await ok('failed job status throws', async () => {
  const m = mockFal({ finalState: 'FAILED' });
  await assert.rejects(
    runFalImageFallback('p', 'data:image/png;base64,AAAA', '3:4', { fetchImpl: m.fetchImpl, pollIntervalMs: 1, env: { FAL_KEY: FAKE_KEY } }),
    FalFallbackError
  );
});
await ok('missing key throws without calling fetch', async () => {
  let called = false;
  await assert.rejects(
    runFalImageFallback('p', 'x', '3:4', { fetchImpl: async () => { called = true; return res(200, {}); }, env: {} }),
    FalFallbackError
  );
  assert.equal(called, false);
});

console.log(`\n${passed} passed`);
