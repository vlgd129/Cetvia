import test from 'node:test';
import assert from 'node:assert/strict';
import { OneBotClient, isReadOnlyOneBotAction } from '../src/channels/onebot-client.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(predicate) {
  const deadline = Date.now() + 1000;
  while (!predicate()) { if (Date.now() > deadline) throw Error('fixture did not reach expected state'); await new Promise(r => setTimeout(r, 2)); }
}
function fixture(t, overrides = {}) {
  const sockets = [];
  class Socket extends EventTarget {
    readyState = 0; sent = [];
    constructor(url) { super(); this.url = url; sockets.push(this); if (!overrides.manualOpen) queueMicrotask(() => this.open()); }
    open() { this.readyState = 1; this.dispatchEvent(new Event('open')); }
    send(text) { if (this.readyState !== 1) throw Error('closed'); this.sent.push(JSON.parse(text)); }
    packet(value) { this.dispatchEvent(new MessageEvent('message', { data: typeof value === 'string' || value instanceof Blob ? value : JSON.stringify(value) })); }
    reply(index, data, extra = {}) { this.packet({ echo: this.sent[index].echo, status: 'ok', retcode: 0, data, ...extra }); }
    close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
    fail() { this.dispatchEvent(new Event('error')); }
  }
  let config = { url: 'ws://fixture.invalid/onebot?access_token=stale', accessToken: 'fixture-only-secret' };
  const client = new OneBotClient({ connection: () => config, expectedSelfId: '9000', reconnect: false, WebSocketImpl: Socket,
    requestTimeoutMs: 100, ...overrides });
  t.after(() => client.stop());
  return { client, sockets, config, setConfig: value => { config = value; } };
}
const event = (id, extra = {}) => ({ post_type: 'message', message_type: 'private', message_id: id,
  self_id: 9000, user_id: 123, time: 1795600000, message: [{ type: 'text', data: { text: 'fixture' } }], ...extra });

test('default read-only capability blocks send, write and unknown get_* actions before socket traffic', async t => {
  const { client, sockets } = fixture(t); await client.start();
  assert.equal(client.readOnly, true); assert.equal(isReadOnlyOneBotAction('get_status'), true);
  for (const action of ['send_private_msg', 'set_qq_profile', 'get_dangerous_extension', '../get_status']) {
    await assert.rejects(client.call(action, {}), e => ['READ_ONLY', 'INVALID_ACTION'].includes(e.code));
  }
  assert.equal(sockets[0].sent.length, 0);
  await assert.rejects(client.request('get_status', []), e => e.code === 'INVALID_PARAMS');
});

test('SnowLuma read extensions require explicit opt-in and accept only validated wire parameters', async t => {
  const base = fixture(t); await base.client.start();
  for (const action of ['get_record', 'fetch_face_entity']) {
    assert.equal(isReadOnlyOneBotAction(action), true);
    assert.equal(isReadOnlyOneBotAction(action, { snowlumaReadExtensions: false }), false);
    await assert.rejects(base.client.call(action), { code: 'SNOWLUMA_READ_EXTENSION_DISABLED' });
  }
  assert.deepEqual(base.sockets[0].sent, []);

  const { client, sockets } = fixture(t, { snowlumaReadExtensions: true }); await client.start();
  for (const params of [{ file: 'D:\\private\\voice.silk' }, { file_id: 'voice.silk', out_format: 'mp3' },
    { file_id: 'voice.silk', file: null }]) {
    await assert.rejects(client.call('get_record', params), { code: 'INVALID_PARAMS' });
  }
  for (const params of [{ face_id: 14, refresh: true }, { face_id: 14, refresh: 'true' }, { face_id: 14.1 }]) {
    await assert.rejects(client.call('fetch_face_entity', params), { code: 'INVALID_PARAMS' });
  }
  assert.deepEqual(sockets[0].sent, []);

  const safe = { file_id: 'voice.silk' };
  Object.defineProperty(safe, 'toJSON', { value: () => ({ file: 'voice.silk', out_format: 'mp3' }) });
  const record = client.call('get_record', safe);
  const face = client.call('fetch_face_entity', { face_id: 14, refresh: false });
  assert.deepEqual(sockets[0].sent.map(packet => [packet.action, packet.params]), [
    ['get_record', { file_id: 'voice.silk' }], ['fetch_face_entity', { face_id: 14, refresh: false }]
  ]);
  sockets[0].reply(0, {}); sockets[0].reply(1, null);
  assert.deepEqual(await record, {}); assert.equal(await face, null);

  const raw = fixture(t, { readOnly: false }); await raw.client.start();
  const conversion = raw.client.call('get_record', { file: 'voice.silk', out_format: 'mp3' });
  raw.sockets[0].reply(0, null, { status: 'async', retcode: 1 });
  await assert.rejects(conversion, { code: 'ASYNC_RESULT', outcome: 'unknown' });
});

test('concurrent request echoes route out-of-order responses without cross-talk or duplicate completion', async t => {
  const { client, sockets } = fixture(t); await client.start();
  const a = client.call('get_status'), b = client.call('get_version_info');
  const socket = sockets[0]; assert.notEqual(socket.sent[0].echo, socket.sent[1].echo);
  socket.reply(1, { version: 'fixture' }); socket.reply(0, { online: true, good: true });
  assert.deepEqual(await a, { online: true, good: true }); assert.deepEqual(await b, { version: 'fixture' });
  socket.reply(0, { duplicate: true }); await tick();
  assert.equal(client.health().pendingRequests, 0); assert.equal(client.health().ignoredResponses, 1);
  assert.equal(client.health().good, true);
});

test('events, notices and heartbeat fields retain original data; unsubscribe and listener failure are isolated', async t => {
  const { client, sockets } = fixture(t); const received = [];
  const unsubscribe = client.on('event', packet => received.push(packet));
  client.on('event', async () => { throw Error('listener-private-text'); });
  await client.start();
  const packet = event(-9, { extra: { future: true }, message: [{ type: 'image', data: { file: 'cache', emoji_id: 'fixture', sub_type: 1 } }] });
  sockets[0].packet(packet);
  sockets[0].packet({ post_type: 'meta_event', meta_event_type: 'heartbeat', self_id: '9000', status: { online: true, good: false } });
  await tick(); assert.deepEqual(received[0], packet); assert.equal(received.length, 2);
  assert.equal(client.health().online, true); assert.equal(client.health().good, false);
  assert.ok(client.health().lastHeartbeatAt); assert.equal(client.health().lastError, 'LISTENER_FAILED');
  unsubscribe(); sockets[0].packet(event(10)); await tick(); assert.equal(received.length, 2);
});

test('late replies after a timeout are ignored and pending request capacity is released', async t => {
  const { client, sockets } = fixture(t, { maxPending: 1 }); await client.start();
  const pending = client.call('get_status', {}, { timeoutMs: 10 });
  await assert.rejects(client.call('get_version_info'), e => e.code === 'TOO_MANY_PENDING');
  await assert.rejects(pending, e => e.code === 'REQUEST_TIMEOUT' && e.outcome === 'rejected');
  sockets[0].reply(0, { online: true }); await tick();
  assert.equal(client.health().ignoredResponses, 1); assert.equal(client.health().pendingRequests, 0);
  const next = client.call('get_status'); sockets[0].reply(1, { good: true }); assert.deepEqual(await next, { good: true });
});

test('abort before send emits nothing; abort after send cleans up and does not replay', async t => {
  const { client, sockets } = fixture(t); await client.start();
  const already = AbortSignal.abort();
  await assert.rejects(client.call('get_status', {}, { signal: already }), e => e.code === 'ABORTED');
  assert.equal(sockets[0].sent.length, 0);
  const controller = new AbortController();
  const pending = client.call('get_status', {}, { signal: controller.signal });
  controller.abort(); await assert.rejects(pending, e => e.code === 'ABORTED');
  sockets[0].reply(0, { late: true }); await tick();
  assert.equal(sockets[0].sent.length, 1); assert.equal(client.health().pendingRequests, 0);
});

test('write timeouts, disconnects and async responses remain unknown and never trigger a resend', async t => {
  const { client, sockets } = fixture(t, { readOnly: false }); await client.start();
  await assert.rejects(client.call('send_private_msg', { user_id: 123 }, { timeoutMs: 8 }), e => e.code === 'REQUEST_TIMEOUT' && e.outcome === 'unknown');
  const pending = client.call('send_private_msg', { user_id: 123 }); sockets[0].close();
  await assert.rejects(pending, e => e.code === 'DISCONNECTED' && e.outcome === 'unknown');
  await client.start(); assert.equal(sockets[1].sent.length, 0);
  const asyncResult = client.call('send_private_msg', {}); sockets[1].reply(0, {}, { status: 'async', retcode: 1 });
  await assert.rejects(asyncResult, e => e.code === 'ASYNC_RESULT' && e.outcome === 'unknown');
  assert.equal(sockets[0].sent.length, 2); assert.equal(sockets[1].sent.length, 1);
});

test('reconnect reads fresh connection settings, rejects old pending work and ignores stale socket callbacks', async t => {
  const { client, sockets, setConfig } = fixture(t, { reconnect: true, retryMinMs: 2, retryMaxMs: 4, random: () => 0 });
  await client.start(); const old = sockets[0];
  const request = client.call('get_status');
  setConfig({ url: 'ws://new-fixture.invalid/onebot', accessToken: 'new-fixture-secret' });
  old.close(); await assert.rejects(request, e => e.code === 'DISCONNECTED');
  await until(() => sockets.length === 2 && client.isConnected);
  assert.equal(new URL(sockets[1].url).host, 'new-fixture.invalid');
  assert.equal(new URL(sockets[1].url).searchParams.get('access_token'), 'new-fixture-secret');
  assert.equal(sockets[1].sent.length, 0);
  old.close(); old.open(); old.packet(event(1)); await tick();
  assert.equal(client.isConnected, true); assert.equal(client.health().eventCount, 0);
});

test('an authorization check on a previous connection cannot authorize a send after reconnect', async t => {
  const { client, sockets } = fixture(t, { readOnly: false });
  await client.start();
  const authorizedConnection = client.connectionGeneration;
  const identity = client.call('get_login_info', {}, { connectionGeneration: authorizedConnection });
  sockets[0].reply(0, { user_id: 9000 });
  await identity;
  sockets[0].close();
  await client.start();
  await assert.rejects(client.request('send_private_msg', { user_id: 123, message: 'fixture' },
    { connectionGeneration: authorizedConnection }), e => e.code === 'CONNECTION_CHANGED' && e.outcome === 'rejected');
  assert.equal(sockets[1].sent.length, 0);
});

test('manual stop cancels a scheduled reconnect and all requests', async t => {
  const { client, sockets } = fixture(t, { reconnect: true, retryMinMs: 15, retryMaxMs: 20 });
  await client.start(); const pending = client.call('get_status');
  client.stop(); await assert.rejects(pending, e => e.code === 'STOPPED');
  await new Promise(r => setTimeout(r, 25)); assert.equal(sockets.length, 1);
  await assert.rejects(client.call('get_status'), e => e.code === 'NOT_CONNECTED');
});

test('account drift stops observation, closes pending work and suppresses foreign events and reconnection', async t => {
  const { client, sockets } = fixture(t, { reconnect: true, retryMinMs: 2, retryMaxMs: 4 });
  const received = []; client.on('event', packet => received.push(packet)); await client.start();
  const pending = client.call('get_status'); sockets[0].packet(event(1, { self_id: 9999 }));
  await assert.rejects(pending, e => e.code === 'ACCOUNT_MISMATCH');
  await new Promise(r => setTimeout(r, 10));
  assert.equal(client.health().stopped, true); assert.equal(client.health().lastError, 'ACCOUNT_MISMATCH');
  assert.equal(received.length, 0); assert.equal(sockets.length, 1);
});

test('login response must match the pinned account', async t => {
  const { client, sockets } = fixture(t); await client.start();
  const pending = client.call('get_login_info'); sockets[0].reply(0, { user_id: 9999 });
  await assert.rejects(pending, e => e.code === 'ACCOUNT_MISMATCH');
  assert.equal(client.isConnected, false);
});

test('a successful-looking login response without a valid account fails immediately', async t => {
  const { client, sockets } = fixture(t); await client.start();
  const pending = client.call('get_login_info'); sockets[0].reply(0, {});
  await assert.rejects(pending, e => e.code === 'INVALID_RESPONSE');
  assert.equal(client.health().pendingRequests, 0);
});

test('malformed JSON and invalid response shapes are contained; private error text is never surfaced', async t => {
  const { client, sockets } = fixture(t); const diagnostics = []; client.on('diagnostic', e => diagnostics.push(e)); await client.start();
  sockets[0].packet('{"secret":"fixture-private-value"'); await tick();
  const invalid = client.call('get_status'); sockets[0].reply(0, {}, { retcode: '0' });
  await assert.rejects(invalid, e => e.code === 'INVALID_RESPONSE');
  const rejected = client.call('get_status'); sockets[0].reply(1, {}, { status: 'failed', retcode: 1401, wording: 'fixture-private-secret' });
  await assert.rejects(rejected, e => e.code === 'API_REJECTED' && e.retcode === 1401 && !e.message.includes('private'));
  assert.equal(client.health().invalidFrames, 2); assert.ok(!JSON.stringify(diagnostics).includes('secret'));
});

test('frame limits and bounded decode queue fail visibly without accumulating work', async t => {
  const { client, sockets } = fixture(t, { maxFrameBytes: 100 }); await client.start();
  sockets[0].packet('x'.repeat(101)); await tick();
  assert.equal(client.isConnected, false); assert.equal(client.health().lastError, 'FRAME_TOO_LARGE');
  const another = fixture(t, { maxQueuedFrames: 1 }); await another.client.start();
  another.sockets[0].packet(event(1)); another.sockets[0].packet(event(2)); await tick();
  assert.equal(another.client.health().lastError, 'FRAME_QUEUE_OVERFLOW'); assert.equal(another.client.isConnected, false);
});

test('asynchronous binary decoding preserves event order', async t => {
  const { client, sockets } = fixture(t); const received = []; client.on('event', e => received.push(e.message_id)); await client.start();
  let release;
  class DelayedBlob extends Blob { text() { return new Promise(resolve => { release = () => resolve(JSON.stringify(event(1))); }); } }
  sockets[0].packet(new DelayedBlob(['placeholder'])); sockets[0].packet(event(2));
  await until(() => Boolean(release)); assert.deepEqual(received, []);
  release(); await tick(); assert.deepEqual(received, [1, 2]);
});

test('opening timeout and socket errors reject cleanly without exposing authenticated URLs', async t => {
  const { client, sockets } = fixture(t, { manualOpen: true, connectTimeoutMs: 8 });
  await assert.rejects(client.start(), e => e.code === 'CONNECT_TIMEOUT' && !e.message.includes('fixture-only-secret'));
  assert.equal(client.isConnected, false); assert.equal(sockets[0].readyState, 3);
  const other = fixture(t, { manualOpen: true }); const opening = other.client.start(); other.sockets[0].fail();
  await assert.rejects(opening, e => e.code === 'SOCKET_ERROR');
});
