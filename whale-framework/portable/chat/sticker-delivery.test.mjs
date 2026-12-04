import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import { createStickerDshDelivery } from './sticker-delivery.mjs';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const installed = existsSync(path.join(packageRoot, 'cetviabridge', 'media-library.mjs'));
const { inspectImage } = await import(pathToFileURL(installed ? path.join(packageRoot, 'cetviabridge', 'media-library.mjs') :
  fileURLToPath(new URL('../../../modular-source/cetviabridge/media-library.mjs', import.meta.url))));
const scratchParent = installed ? path.join(packageRoot, 'local', 'test-runs') : fileURLToPath(new URL('../../../../temp/', import.meta.url));
await mkdir(scratchParent, { recursive: true });

const gif = Buffer.from('47494638396101000100800000000000ffffff21f90400010000002c000000000100010000020244010021f90400010000002c00000000010001000002024401003b','hex');
const access = { origin: 'http://127.0.0.1:38999', consoleToken: 'fixture-console-token-0001', key: 'private:800020', scope: 'fixture|user-to-dsh' };
async function fixture(t, response, options = {}) {
  const dir = await mkdtemp(path.join(scratchParent, 'cetvia-023-delivery-'));
  const local = path.join(dir, 'local'); await mkdir(local);
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const deliver = createStickerDshDelivery({ local, getAccess: async () => access, inspectImage,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).startsWith('https://')) return new Response(gif);
      if (options.drop) throw Error('response lost');
      return new Response(JSON.stringify(response), { status: options.status || 200 });
    } });
  return { deliver, calls, local, input: { sticker: { desc: '收到', url: 'https://p.qpic.cn/fixture.gif' },
    requestId: 'fixture-request-0001', deliveryContext: access } };
}
test('remote GIF is fetched without credentials, staged unchanged and posted once into notify-ai with imageAccepted proof', async t => {
  const f = await fixture(t, { ok: true, key: access.key, imageAccepted: true, requestId: 'bridge-request-0001' });
  const result = await f.deliver(f.input);
  assert.equal(result.status, 'confirmed'); assert.equal(result.receiptId, 'bridge-request-0001');
  assert.equal(f.calls.length, 2);
  assert.equal(f.calls[0].init.headers['x-console-token'], undefined);
  assert.equal(f.calls[1].url, access.origin + '/api/console/notify-ai');
  const body = JSON.parse(f.calls[1].init.body);
  assert.equal(body.replyTo, 'console'); assert.equal(body.key, access.key);
  assert.deepEqual(await readFile(body.imagePath), gif);
  assert.equal(f.calls[1].init.headers['x-console-token'], access.consoleToken);
});
test('old 200, dropped response and definite image rejection never claim success or retry', async t => {
  for (const [body, options, expected] of [[{ ok: true, key: access.key }, {}, 'unknown'],
    [{}, { drop: true }, 'unknown'], [{ ok: false }, { status: 415 }, 'rejected']]) {
    const f = await fixture(t, body, options);
    assert.equal((await f.deliver({ ...f.input, bytes: gif })).status, expected);
    assert.equal(f.calls.length, 1);
  }
});
test('foreign URL and changed target fail before any network request', async t => {
  const f = await fixture(t, {});
  assert.equal((await f.deliver({ ...f.input, sticker: { url: 'https://example.com/a.gif' } })).status, 'rejected');
  assert.equal((await f.deliver({ ...f.input, deliveryContext: { ...access, scope: 'different' } })).code, 'STICKER_CONTEXT_CHANGED');
  assert.equal(f.calls.length, 0);
});

test('imageAccepted is the admission proof even when native DSH returns no provider request ID', async t => {
  const f = await fixture(t, { ok: true, key: access.key, imageAccepted: true, requestId: null });
  const result = await f.deliver({ ...f.input, bytes: gif });
  assert.equal(result.status, 'confirmed');
  assert.equal(result.receiptId, f.input.requestId);
  assert.equal(result.delivery, 'bridge-accepted');
});
