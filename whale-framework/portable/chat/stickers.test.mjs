import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { createStickerCollection } from './stickers.mjs';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const installed = existsSync(path.join(packageRoot, 'cetviabridge', 'media-library.mjs'));
const { createMediaLibrary, inspectImage } = await import(pathToFileURL(installed ? path.join(packageRoot, 'cetviabridge', 'media-library.mjs') :
  fileURLToPath(new URL('../../../modular-source/cetviabridge/media-library.mjs', import.meta.url))));
const temp = installed ? path.join(packageRoot, 'local', 'test-runs') : fileURLToPath(new URL('../../../../temp/', import.meta.url));
await mkdir(temp, { recursive: true });
const token = 'synthetic-sticker-console-token';
const gif = Buffer.from('47494638396101000100800000000000ffffff21f90400010000002c000000000100010000020244010021f90400010000002c00000000010001000002024401003b', 'hex');
const remote = index => ({ id: 'fixture-' + index, md5: createHash('md5').update(String(index)).digest('hex'),
  desc: '收藏 ' + index, url: 'https://p.qpic.cn/cetvia-fixture/' + index + '.gif' });
const body = (count = 48) => ({ ok: true, total: count, matched: count, truncated: false,
  stickers: Array.from({ length: count }, (_, index) => remote(index)), syncedAt: '2026-01-01T00:00:00Z' });
const json = value => new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });

function png(size) {
  const chunk = (type, data) => {
    const result = Buffer.alloc(12 + data.length);
    result.writeUInt32BE(data.length); result.write(type, 4); data.copy(result, 8);
    result.writeUInt32BE(crc32(result.subarray(4, -4)), result.length - 4);
    return result;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(1); header.writeUInt32BE(1, 4); header[8] = 8; header[9] = 6;
  const chunks = [Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(5))), chunk('IEND', Buffer.alloc(0))];
  if (size) chunks.splice(2, 0, chunk('vpAg', Buffer.alloc(size - chunks.reduce((n, part) => n + part.length, 0) - 12)));
  return Buffer.concat(chunks);
}

async function fixture(t, overrides = {}) {
  await mkdir(temp, { recursive: true });
  const parent = await realpath(temp);
  const root = await mkdtemp(path.join(parent, 'cetvia-sticker-store-'));
  const local = path.join(root, 'local');
  await mkdir(local);
  const mediaLibrary = await createMediaLibrary({ local });
  const requests = [], deliveries = [], collections = [];
  const state = { payload: body(), clock: 1000000, scope: 'user-to-dsh:fixture-conversation', online: true };
  const options = { local, mediaLibrary, inspectImage, now: () => state.clock,
    getAccess: async () => ({ origin: 'http://127.0.0.1:3100', consoleToken: token, scope: state.scope }),
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      if (!state.online) throw Error('offline ' + token);
      return json(state.payload);
    },
    deliver: async packet => { deliveries.push(packet); return { status: 'confirmed', serverConfirmed: true,
      receiptId: 'dsh-fixture-receipt', delivery: 'user-to-dsh', message: '已送达小鲸' }; },
    ...overrides };
  const create = async extra => { const collection = await createStickerCollection({ ...options, ...extra }); collections.push(collection); return collection; };
  t.after(async () => {
    for (const collection of collections) await collection.close();
    assert.equal(path.dirname(await realpath(root)), parent);
    assert.match(path.basename(root), /^cetvia-sticker-store-[A-Za-z0-9]+$/);
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return { local, root, state, requests, deliveries, create, collection: await create() };
}

test('lists 48 remote stickers with current bridge authentication and never downloads the thumbnails', async t => {
  const f = await fixture(t);
  const result = await f.collection.list();
  assert.equal(result.stickers.length, 48);
  assert.equal(result.total, 48);
  assert.equal(result.matched, 48);
  assert.equal(result.truncated, false);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, 'http://127.0.0.1:3100/api/stickers?limit=1000&count=500');
  assert.deepEqual(f.requests[0].options.headers, { 'x-console-token': token });
  assert.equal(f.requests[0].options.redirect, 'error');
  assert.ok(result.stickers.every(item => item.source === 'bridge' && item.url === '/chat/api/stickers/image?md5=' + item.md5));
  assert.equal(JSON.stringify(result).includes(token), false);
  assert.equal(f.deliveries.length, 0);
});

test('remote thumbnails use the authenticated local bridge proxy, preserve GIF bytes and cache bounded successful images', async t => {
  let count = 0;
  const f = await fixture(t, { fetchImpl: async (url, options) => {
    if (url.includes('/api/stickers?')) return json(body());
    count++;
    assert.equal(url, 'http://127.0.0.1:3100/api/stickers/image?md5=' + remote(0).md5);
    assert.equal(options.headers['x-console-token'], token);
    assert.equal(options.redirect, 'error');
    return new Response(gif, { headers: { 'content-type': 'image/gif' } });
  } });
  const list = await f.collection.list();
  assert.equal(JSON.stringify(list).includes('p.qpic.cn'), false);
  const [first, same] = await Promise.all([f.collection.remoteImage(remote(0).md5), f.collection.remoteImage(remote(0).md5)]);
  assert.deepEqual(first.bytes, gif);
  assert.deepEqual(same, first);
  assert.equal(first.mime, 'image/gif');
  assert.equal(count, 1);
  await f.collection.remoteImage(remote(0).md5);
  assert.equal(count, 1);
  await assert.rejects(f.collection.remoteImage('../token'), { code: 'STICKER_INPUT_INVALID' });
  await assert.rejects(f.collection.remoteImage('f'.repeat(32)), { code: 'STICKER_NOT_FOUND' });
  assert.equal(count, 1);
  f.state.clock += 60001;
  await f.collection.remoteImage(remote(0).md5);
  assert.equal(count, 2);
});

test('remote thumbnail proxy refuses authentication failures, non-images and oversized or corrupt responses', async t => {
  for (const response of [
    () => new Response('denied ' + token, { status: 401 }),
    () => new Response('<svg onload="bad()"/>', { headers: { 'content-type': 'image/svg+xml' } }),
    () => new Response('bad', { headers: { 'content-type': 'image/gif' } }),
    () => new Response(gif, { headers: { 'content-type': 'image/png' } }),
    () => new Response(Buffer.alloc(1024 * 1024 + 1), { headers: { 'content-type': 'image/gif' } }),
  ]) {
    const f = await fixture(t, { fetchImpl: async url => url.includes('/api/stickers?') ? json(body()) : response() });
    await f.collection.list();
    await assert.rejects(f.collection.remoteImage(remote(0).md5), error => {
      assert.doesNotMatch(error.message, /synthetic-sticker-console-token/);
      return /^STICKER_/.test(error.code);
    });
  }
});

test('caches for 30 seconds, retains stale content on failure and respects upstream truncation', async t => {
  const f = await fixture(t);
  f.state.payload = { ...body(), total: 149, matched: 149, truncated: true };
  const first = await f.collection.list();
  await f.collection.list();
  assert.equal(f.requests.length, 1);
  assert.equal(first.truncated, true);
  assert.equal(first.total, 149);
  f.state.online = false;
  const stale = await f.collection.list({ refresh: true });
  assert.equal(stale.stale, true);
  assert.equal(stale.stickers.length, 48);
  assert.ok(stale.warning);
  assert.equal(JSON.stringify(stale).includes(token), false);
  await f.collection.close();
  const restarted = await f.create();
  f.state.clock += 31000;
  assert.equal((await restarted.list()).stickers.length, 48);
});

test('rejects unsafe remote URLs, credentials and fragments without exposing raw fields', async t => {
  const f = await fixture(t);
  f.state.payload.stickers.push(...[
    'http://p.qpic.cn/image.gif', 'https://p.qpic.cn.evil.test/a.gif', 'https://user:pass@p.qpic.cn/a.gif',
    'https://p.qpic.cn/a.gif#credential', pathToFileURL(path.join(f.local, 'private.gif')).href, 'http://127.0.0.1:3100/secret',
  ].map((url, index) => ({ ...remote(100 + index), url })));
  const result = await f.collection.list();
  assert.equal(result.stickers.length, 48);
  assert.ok(result.warning);
  assert.equal(JSON.stringify(result).includes('pass@'), false);
  const invalid = await f.create({ getAccess: async () => ({ origin: 'https://remote.test', consoleToken: token }) });
  const calls = f.requests.length;
  assert.equal((await invalid.list()).stickers.length, 0);
  assert.equal(f.requests.length, calls);
});

test('empty collection is valid and local imports remain available when bridge is offline', async t => {
  const f = await fixture(t);
  f.state.payload = body(0);
  assert.deepEqual((await f.collection.list()).stickers, []);
  const imported = await f.collection.importSticker({ name: '动画.gif', desc: '开心', base64: gif.toString('base64') });
  assert.equal(imported.ok, true);
  assert.equal(imported.sticker.desc, '开心');
  f.state.online = false;
  const list = await f.collection.list({ refresh: true, category: 'local', query: '开心' });
  assert.equal(list.stickers.length, 1);
  assert.equal(list.stickers[0].id, imported.sticker.id);
  assert.equal(list.stickers[0].url, '/chat/api/stickers/image/' + encodeURIComponent(imported.sticker.id));
  assert.deepEqual((await f.collection.localImage(imported.sticker.id)).bytes, gif);
  const index = JSON.parse(await readFile(path.join(f.local, 'stickers', 'index.json'), 'utf8'));
  assert.equal(index.items.length, 1);
  assert.equal(index.items[0].kind, 'sticker');
  await assert.rejects(f.collection.localImage('local:../../config.json'), { code: 'STICKER_NOT_FOUND' });
});

test('import validates real image format and exactly the 1 MiB sticker boundary', async t => {
  const f = await fixture(t);
  const imported = await f.collection.importSticker({ name: '边界.png', desc: '一兆', bytes: png(1024 * 1024) });
  assert.equal(imported.sticker.size, 1024 * 1024);
  await assert.rejects(f.collection.importSticker({ name: '超限.png', bytes: png(1024 * 1024 + 1) }), { code: 'STICKER_TOO_LARGE' });
  await assert.rejects(f.collection.importSticker({ name: '坏图.png', bytes: Buffer.from('89504e470d0a1a0a', 'hex') }));
  await assert.rejects(f.collection.importSticker({ name: '../位置.gif', bytes: gif }), { code: 'STICKER_IMPORT_INVALID' });
  await assert.rejects(f.collection.importSticker({ name: '照片.jpg', bytes: gif }), { code: 'STICKER_IMPORT_INVALID' });
  await assert.rejects(f.collection.importSticker({ name: '坏编码.gif', base64: '%%%123' }), { code: 'STICKER_IMPORT_INVALID' });
  assert.equal((await f.collection.list({ category: 'local' })).stickers.length, 1);
});

test('confirmed delivery remembers at most 24 recent stickers and persists scoped user-message history', async t => {
  const f = await fixture(t);
  const rows = (await f.collection.list()).stickers;
  for (let index = 0; index < 26; index++) {
    f.state.clock++;
    const result = await f.collection.send({ id: rows[index].id, requestId: 'confirmed-' + index });
    assert.equal(result.serverConfirmed, true);
    assert.equal(result.receiptId, 'dsh-fixture-receipt');
  }
  const recent = await f.collection.list({ category: 'recent' });
  assert.equal(recent.stickers.length, 24);
  assert.equal(recent.stickers[0].id, rows[25].id);
  assert.equal(recent.stickers.some(row => row.id === rows[0].id), false);
  await f.collection.close();
  const restarted = await f.create();
  assert.equal((await restarted.list({ category: 'recent' })).stickers.length, 24);
  const history = await restarted.history();
  assert.equal(history.length, 26);
  assert.equal(history[0].requestId, 'confirmed-0');
  assert.equal(history[0].status, 'confirmed');
  assert.equal(history[0].url, rows[0].url);
  assert.equal(JSON.stringify(history).includes(token), false);
  assert.equal(f.deliveries[0].deliveryContext.scope, f.state.scope);
  f.state.scope = 'user-to-dsh:different-conversation';
  assert.deepEqual(await restarted.history(), []);
  assert.deepEqual((await restarted.list({ category: 'recent' })).stickers, []);
  await assert.rejects(restarted.receipt('confirmed-0'), { code: 'STICKER_RECEIPT_NOT_FOUND' });
});

test('same request is delivered once and repeated requests survive service restart', async t => {
  const f = await fixture(t);
  const item = (await f.collection.list()).stickers[0];
  const input = { id: item.id, requestId: 'once-request-1' };
  const [first, concurrent] = await Promise.all([f.collection.send(input), f.collection.send(input)]);
  assert.deepEqual(first, concurrent);
  assert.equal(f.deliveries.length, 1);
  await f.collection.close();
  const restarted = await f.create();
  assert.deepEqual(await restarted.send(input), first);
  assert.deepEqual(await restarted.receipt(input.requestId), first);
  assert.equal(f.deliveries.length, 1);
});

test('unknown delivery is not recent, cannot be resent under a new request and persists after restart', async t => {
  let sends = 0;
  const f = await fixture(t, { deliver: async () => { sends++; throw Error('connection lost'); } });
  const id = (await f.collection.list()).stickers[0].id;
  const uncertain = await f.collection.send({ id, requestId: 'unknown-request-1' });
  assert.equal(uncertain.status, 'unknown');
  assert.equal(uncertain.serverConfirmed, false);
  assert.equal((await f.collection.list({ category: 'recent' })).stickers.length, 0);
  await f.collection.close();
  const restarted = await f.create();
  const repeated = await restarted.send({ id, requestId: 'unknown-new-id-2' });
  assert.equal(repeated.requestId, 'unknown-request-1');
  assert.equal(sends, 1);
  assert.equal((await restarted.history())[0].status, 'unknown');
});

test('a second collection cannot duplicate a pending sticker and changing scope cannot read its receipt', async t => {
  let resolve, entered;
  const started = new Promise(done => { entered = done; });
  const blocked = new Promise(done => { resolve = done; });
  let sends = 0;
  const f = await fixture(t, { deliver: async () => { sends++; entered(); await blocked;
    return { status: 'confirmed', serverConfirmed: true, receiptId: 'accepted-dsh' }; } });
  const second = await f.create();
  const id = (await f.collection.list()).stickers[0].id;
  const pending = f.collection.send({ id, requestId: 'pending-window-1' });
  await started;
  const duplicate = await second.send({ id, requestId: 'pending-window-2' });
  assert.equal(duplicate.status, 'unknown');
  assert.equal(duplicate.requestId, 'pending-window-1');
  assert.equal(sends, 1);
  resolve();
  assert.equal((await pending).status, 'confirmed');
  f.state.scope = 'changed-chat-key';
  assert.equal((await second.send({ id, requestId: 'pending-window-1' })).code, 'STICKER_REQUEST_CONFLICT');
});

test('local delivery passes original animation bytes and redacts credentials from returned messages', async t => {
  const delivered = [];
  const f = await fixture(t, { deliver: async packet => { delivered.push(packet);
    return { status: 'confirmed', serverConfirmed: true, receiptId: 'receipt-local-1',
      message: 'accepted ' + token, raw: { token }, token }; } });
  const imported = await f.collection.importSticker({ name: '原字节.gif', bytes: gif });
  const receipt = await f.collection.send({ id: imported.sticker.id, requestId: 'local-animation-1' });
  assert.deepEqual(delivered[0].bytes, gif);
  assert.equal(receipt.serverConfirmed, true);
  assert.equal(JSON.stringify(receipt).includes(token), false);
  assert.equal(JSON.stringify(await f.collection.history()).includes(token), false);
});
