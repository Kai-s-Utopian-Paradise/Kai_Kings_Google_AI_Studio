// Run: npx tsx scripts/test-hf.ts   (no network: fetch is mocked)
import assert from 'node:assert/strict';
import {
  runHfImageFallback,
  parseGradioSse,
  getHfSpaces,
  isHfFallbackEnabled,
  buildHfPrompt,
  qwenAspectFor,
  HF_PRESERVE_PREFIX,
  HF_SPACES,
  HfFallbackError,
} from '../server/hfFallback.ts';
import { friendlyImageError, HF_QUOTA_MESSAGE, SAFETY_BLOCK_MESSAGE } from '../src/lib/imageErrors.ts';

const FAKE_TOKEN = 'hf_FAKEtoken1234567890abcdef';
const PNG = Buffer.from('89504e470d0a1a0a', 'hex');
const REF = `data:image/png;base64,${PNG.toString('base64')}`;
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

type Behaviour = { sse?: string; callStatus?: number };
function mockGradio(per: Record<string, Behaviour> = {}) {
  const calls: { url: string; init?: any }[] = [];
  const fetchImpl = async (url: string, init?: any) => {
    calls.push({ url, init });
    const host = Object.values(HF_SPACES).find((s) => url.startsWith(s.host))!;
    const b = per[host.key] || {};
    if (url.endsWith('/gradio_api/upload')) return res(200, ['/tmp/gradio/abc/reference.png']);
    if (url.endsWith(`/gradio_api/call/${host.apiName}`)) {
      return b.callStatus ? res(b.callStatus, { detail: 'nope' }) : res(200, { event_id: 'ev1' });
    }
    if (url.endsWith(`/gradio_api/call/${host.apiName}/ev1`)) {
      return res(200, b.sse ?? `event: generating\ndata: null\n\nevent: complete\ndata: [{"path":"/tmp/gradio/x/out.webp","url":"${host.host}/gradio_api/file=/tmp/gradio/x/out.webp","mime_type":"image/webp"}, 42]\n\n`, 'text/event-stream');
    }
    if (url.includes('/gradio_api/file=')) return res(200, '', 'image/webp');
    throw new Error(`unexpected url ${url}`);
  };
  return { calls, fetchImpl };
}

await ok('parseGradioSse complete', () => {
  const r = parseGradioSse('event: heartbeat\ndata: null\n\nevent: complete\ndata: [1,2]\n\n');
  assert.deepEqual(r, { ok: true, data: [1, 2] });
});
await ok('parseGradioSse error', () => {
  const r = parseGradioSse('event: error\ndata: "You have exceeded your ZeroGPU quota"\n\n');
  assert.equal(r.ok, false);
  assert.match((r as any).error, /quota/);
});
await ok('parseGradioSse null error gets a message', () => {
  const r = parseGradioSse('event: error\ndata: null\n\n');
  assert.equal(r.ok, false);
  assert.ok((r as any).error.length > 0);
});
await ok('enabled by default, HF_FALLBACK=off disables', () => {
  assert.equal(isHfFallbackEnabled({} as any), true);
  assert.equal(isHfFallbackEnabled({ HF_FALLBACK: 'off' } as any), false);
});
await ok('default space order kontext then qwen; override works; junk ignored', () => {
  assert.deepEqual(getHfSpaces({} as any).map((s) => s.key), ['kontext', 'qwen']);
  assert.deepEqual(getHfSpaces({ HF_FALLBACK_SPACES: 'qwen' } as any).map((s) => s.key), ['qwen']);
  assert.deepEqual(getHfSpaces({ HF_FALLBACK_SPACES: 'bogus' } as any).map((s) => s.key), ['kontext', 'qwen']);
});
await ok('prompt gets preserve prefix and is capped', () => {
  assert.ok(buildHfPrompt('anime').startsWith(HF_PRESERVE_PREFIX));
  assert.ok(buildHfPrompt('x'.repeat(5000)).length <= 1500);
});
await ok('qwen aspect mapping', () => {
  assert.equal(qwenAspectFor('9:16'), 'Portrait · 9:16 (768x1344)');
  assert.equal(qwenAspectFor('weird'), 'Portrait · 3:4 (864x1152)');
});

await ok('kontext success returns data URI, model id, sends token as Bearer', async () => {
  const m = mockGradio();
  const r = await runHfImageFallback('anime', REF, '3:4', { fetchImpl: m.fetchImpl, env: { HF_TOKEN: FAKE_TOKEN } as any });
  assert.match(r.imageUrl, /^data:image\/webp;base64,/);
  assert.equal(r.usedModel, 'hf:black-forest-labs/FLUX.1-Kontext-Dev');
  assert.equal(m.calls[0].init.headers.Authorization, `Bearer ${FAKE_TOKEN}`);
  const body = JSON.parse(m.calls[1].init.body);
  assert.equal(body.data[0].path, '/tmp/gradio/abc/reference.png');
  assert.equal(body.data[0].meta._type, 'gradio.FileData');
  assert.ok(body.data[1].startsWith(HF_PRESERVE_PREFIX));
  assert.equal(m.calls.length, 4);
});

await ok('no token -> no Authorization header', async () => {
  const m = mockGradio();
  await runHfImageFallback('anime', REF, '3:4', { fetchImpl: m.fetchImpl, env: {} as any });
  assert.equal(m.calls[0].init.headers.Authorization, undefined);
});

await ok('kontext quota error falls through to qwen', async () => {
  const m = mockGradio({ kontext: { sse: 'event: error\ndata: "You have exceeded your ZeroGPU quota"\n\n' } });
  const r = await runHfImageFallback('anime', REF, '9:16', { fetchImpl: m.fetchImpl, env: {} as any });
  assert.equal(r.usedModel, 'hf:Guaryn/qwen-image-2.1-uncensored-aio-loras');
  const qwenCall = m.calls.find((c) => c.url.endsWith('/gradio_api/call/generate'))!;
  const data = JSON.parse(qwenCall.init.body).data;
  assert.equal(data[1], 'Edit Image (1 Ref)');
  assert.equal(data[8], 'Portrait · 9:16 (768x1344)');
});

await ok('all spaces fail -> HfFallbackError with quota hint, token redacted', async () => {
  const quota = { sse: `event: error\ndata: "exceeded your ZeroGPU quota ${FAKE_TOKEN}"\n\n` };
  const m = mockGradio({ kontext: quota, qwen: quota });
  await assert.rejects(
    runHfImageFallback('anime', REF, '3:4', { fetchImpl: m.fetchImpl, env: {} as any }),
    (err: any) => {
      assert.ok(err instanceof HfFallbackError);
      assert.equal(err.quotaExceeded, true);
      assert.match(err.message, /HF_TOKEN/);
      assert.ok(!err.message.includes(FAKE_TOKEN));
      return true;
    }
  );
});

await ok('call HTTP error is reported', async () => {
  const m = mockGradio({ kontext: { callStatus: 503 }, qwen: { callStatus: 503 } });
  await assert.rejects(runHfImageFallback('anime', REF, '3:4', { fetchImpl: m.fetchImpl, env: {} as any }), /call failed \(503\)/);
});

await ok('timeout per space', async () => {
  const hang = async () => new Promise<any>(() => {});
  await assert.rejects(runHfImageFallback('anime', REF, '3:4', { fetchImpl: hang, env: { HF_FALLBACK_SPACES: 'kontext' } as any, timeoutMs: 20 }), /timed out/);
});

await ok('bad reference image rejected', async () => {
  await assert.rejects(runHfImageFallback('anime', 'not-a-data-uri', '3:4', { fetchImpl: mockGradio().fetchImpl }), HfFallbackError);
});

await ok('frontend: quota message when hfQuotaHit', () => {
  assert.equal(friendlyImageError({ isSafetyBlock: true, hfQuotaHit: true }, 'x'), HF_QUOTA_MESSAGE);
  assert.equal(friendlyImageError({ isSafetyBlock: true }, 'x'), SAFETY_BLOCK_MESSAGE);
});

console.log(`\n${passed} tests passed`);
