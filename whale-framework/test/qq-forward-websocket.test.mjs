import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import WebSocket from 'ws';
import { attachQqForwardWebSocket } from '../src/gateway/forward-websocket.mjs';

const accountId = '9000';
const token = 'fixture-ws-client-token';
const credentials = { authorization: `Bearer ${token}` };

function privateEvent(messageId, extra = {}) {
  return { post_type: 'message', message_type: 'private', sub_type: 'friend', self_id: Number(accountId),
    user_id: 123, time: 1795600000, message_id: messageId, message: 'local fixture', ...extra };
}

async function fixture(t, { callAction, generation = 1, isActionAllowed, maxPayloadBytes } = {}) {
  const server = createServer((_request, response) => response.end('regular HTTP'));
  const calls = [];
  let relay;
  const attachment = attachQqForwardWebSocket(server, {
    accountId, accessToken: token, isActionAllowed, maxPayloadBytes,
    getVerifiedGeneration: () => generation,
    subscribeEvents(listener) { relay = listener; return () => { relay = undefined; }; },
    async callAction(request) { calls.push(request); return callAction ? callAction(request) : { online: true }; }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(async () => {
    await attachment.close();
    await new Promise(resolve => server.close(resolve));
  });
  const { port } = server.address();
  return {
    url: `ws://127.0.0.1:${port}`, httpUrl: `http://127.0.0.1:${port}`, calls,
    close: attachment.close, setGeneration(value) { generation = value; },
    publish(packet, observed = generation) { relay?.(packet, observed); },
    get subscribed() { return typeof relay === 'function'; }
  };
}

async function connect(url, options = {}) {
  const connection = new WebSocket(url, { ...options, handshakeTimeout: 3000 });
  const packets = [];
  let listening;
  const enqueue = raw => {
    const packet = JSON.parse(raw.toString('utf8'));
    if (listening) { const ready = listening; listening = undefined; ready(packet); }
    else packets.push(packet);
  };
  connection.on('message', enqueue);
  connection.on('error', () => {});
  await once(connection, 'open');
  return {
    connection,
    send(packet) { connection.send(JSON.stringify(packet)); },
    next() { return packets.length ? Promise.resolve(packets.shift()) : new Promise(resolve => { listening = resolve; }); },
    ignorePackets() { connection.off('message', enqueue); }
  };
}

async function refusal(url, headers = {}) {
  return new Promise((resolve, reject) => {
    const connection = new WebSocket(url, { headers, handshakeTimeout: 3000 });
    connection.on('error', reject);
    connection.once('open', () => { connection.terminate(); reject(Error('connection unexpectedly succeeded')); });
    connection.once('unexpected-response', (_request, response) => {
      response.resume();
      resolve(response.statusCode);
      connection.terminate();
    });
  });
}

test('forward WebSocket shares the HTTP listener and implements action-only, event-only and combined paths', { timeout: 5000 }, async t => {
  const gateway = await fixture(t);
  const all = await connect(`${gateway.url}/?access_token=${token}`);
  const api = await connect(`${gateway.url}/api/`, { headers: credentials });
  const events = await connect(`${gateway.url}/event/`, { headers: credentials });
  const [allMeta, eventsMeta] = await Promise.all([all.next(), events.next()]);
  for (const packet of [allMeta, eventsMeta]) {
    assert.equal(packet.self_id, Number(accountId));
    assert.equal(packet.meta_event_type, 'lifecycle');
    assert.equal(packet.sub_type, 'connect');
  }

  events.send({ action: 'get_status', echo: 'ignored' });
  const packet = privateEvent(71);
  gateway.publish(packet);
  assert.deepEqual(await all.next(), packet);
  assert.deepEqual(await events.next(), packet);
  const echo = { fixture: [null, 'request'] };
  api.send({ action: 'get_status', echo });
  assert.deepEqual(await api.next(), { status: 'ok', retcode: 0, data: { online: true }, echo });
  all.send({ action: 'get_status' });
  assert.deepEqual(await all.next(), { status: 'ok', retcode: 0, data: { online: true } });
  assert.deepEqual(gateway.calls.map(({ action, generation }) => [action, generation]), [['get_status', 1], ['get_status', 1]]);
  assert.equal(await (await fetch(gateway.httpUrl)).text(), 'regular HTTP');
});

test('forward WebSocket rejects alternate host, origin, path and ambiguous credentials before upstream access', { timeout: 5000 }, async t => {
  const gateway = await fixture(t);
  assert.equal(await refusal(`${gateway.url}/api`), 401);
  assert.equal(await refusal(`${gateway.url}/api?access_token=${token}&access_token=${token}`), 401);
  assert.equal(await refusal(`${gateway.url}/api?access_token=${token}`, credentials), 401);
  assert.equal(await refusal(`${gateway.url}/api`, { ...credentials, host: 'untrusted.invalid' }), 403);
  assert.equal(await refusal(`${gateway.url}/api`, { ...credentials, origin: 'http://untrusted.invalid' }), 403);
  assert.equal(await refusal(`${gateway.url}/not-a-route`, credentials), 404);
  assert.equal(gateway.calls.length, 0);
});

test('forward WebSocket drops foreign and stale events, discards stale responses and sanitizes action errors', { timeout: 5000 }, async t => {
  let finish, started;
  const inFlight = new Promise(resolve => { started = resolve; });
  const gateway = await fixture(t, { generation: null, callAction({ action }) {
    if (action === 'get_status') return new Promise(resolve => { finish = resolve; started(); });
    throw Object.assign(Error('private gateway wording'), { code: 'API_REJECTED' });
  } });
  const all = await connect(`${gateway.url}/`, { headers: credentials });
  all.send({ action: 'get_status', echo: 'not-ready' });
  assert.deepEqual(await all.next(), { status: 'failed', retcode: 1503, data: null, message: 'UPSTREAM_UNAVAILABLE', echo: 'not-ready' });
  gateway.setGeneration(2);
  gateway.publish(privateEvent(1), 1);
  gateway.publish(privateEvent(2, { self_id: 9001 }));
  gateway.publish(privateEvent(3, { post_type: 'not-an-event' }));
  gateway.publish(privateEvent(4, { echo: 'injected', retcode: 0 }));
  const current = privateEvent(5);
  gateway.publish(current);
  assert.equal((await all.next()).meta_event_type, 'lifecycle');
  assert.deepEqual(await all.next(), current);

  all.send({ action: 'send_private_msg', params: { user_id: 123 }, echo: null });
  assert.deepEqual(await all.next(), { status: 'failed', retcode: 1404, data: null, message: 'ACTION_NOT_AVAILABLE', echo: null });
  all.connection.send('{');
  assert.equal((await all.next()).retcode, 1400);
  all.connection.send('{"action":"get_msg","params":{"__proto__":{"message_id":99}},"echo":"bad"}');
  assert.equal((await all.next()).message, 'INVALID_PARAMETERS');
  all.send({ action: 'get_msg', params: { message_id: 99 }, echo: 17 });
  assert.deepEqual(await all.next(), { status: 'failed', retcode: 1502, data: null, message: 'UPSTREAM_READ_FAILED', echo: 17 });

  all.send({ action: 'get_status', echo: 'stale' });
  await inFlight;
  gateway.setGeneration(3);
  finish({ generationTwoPrivateValue: 'discard' });
  assert.deepEqual(await all.next(), { status: 'failed', retcode: 1503, data: null, message: 'UPSTREAM_UNAVAILABLE', echo: 'stale' });
  assert.deepEqual(gateway.calls.map(({ action, generation }) => [action, generation]), [['get_msg', 2], ['get_status', 2]]);
});

test('forward WebSocket limits active actions per connection and aborts them on close', { timeout: 5000 }, async t => {
  let aborted = 0;
  const gateway = await fixture(t, { callAction({ signal }) {
    return new Promise((resolve, reject) => signal.addEventListener('abort', () => { aborted++; reject(signal.reason); }, { once: true }));
  } });
  const api = await connect(`${gateway.url}/api`, { headers: credentials });
  for (let echo = 1; echo <= 9; echo++) api.send({ action: 'get_status', echo });
  assert.deepEqual(await api.next(), { status: 'failed', retcode: 1503, data: null, message: 'REQUEST_LIMIT', echo: 9 });
  assert.equal(gateway.calls.length, 8);
  const disconnected = once(api.connection, 'close');
  const shutdown = gateway.close();
  assert.equal(gateway.close(), shutdown);
  await Promise.all([shutdown, disconnected]);
  assert.equal(aborted, 8);
  assert.equal(gateway.subscribed, false);
  assert.equal(await (await fetch(gateway.httpUrl)).text(), 'regular HTTP');
});

test('forward WebSocket accepts explicitly permitted actions with independent idempotency and correlation fields', { timeout: 5000 }, async t => {
  const gateway = await fixture(t, {
    isActionAllowed: action => action === 'send_private_msg', maxPayloadBytes: 32 * 1024,
    callAction({ requestId }) {
      if (requestId === 'fixture:unknown') throw Object.assign(Error('private send result'), { code: 'SEND_OUTCOME_UNKNOWN' });
      return { message_id: -10 };
    }
  });
  const api = await connect(`${gateway.url}/api`, { headers: credentials });
  const request = { action: 'send_private_msg', params: { user_id: 123, message: 'x'.repeat(17 * 1024) },
    echo: { id: 'wire-echo' }, idempotency_key: 'fixture:request' };
  api.send({ ...request, idempotency_key: null });
  assert.equal((await api.next()).message, 'INVALID_IDEMPOTENCY_KEY');
  api.send({ ...request, idempotency_key: 'x'.repeat(161) });
  assert.equal((await api.next()).message, 'INVALID_IDEMPOTENCY_KEY');
  api.send({ action: 'get_status' });
  assert.equal((await api.next()).message, 'ACTION_NOT_AVAILABLE');
  api.send(request);
  assert.deepEqual(await api.next(), { status: 'ok', retcode: 0, data: { message_id: -10 }, echo: request.echo });
  const [call] = gateway.calls;
  assert.equal(gateway.calls.length, 1);
  assert.equal(call.requestId, request.idempotency_key);
  assert.equal(call.params.message.length, request.params.message.length);
  assert.equal(Object.hasOwn(call, 'echo'), false);
  api.send({ ...request, idempotency_key: 'fixture:unknown' });
  assert.deepEqual(await api.next(), { status: 'failed', retcode: 1502, data: null, message: 'SEND_OUTCOME_UNKNOWN', echo: request.echo });
});

test('forward WebSocket closes oversized inbound frames and disconnects a slow event consumer', { timeout: 10000 }, async t => {
  const gateway = await fixture(t);
  const oversized = await connect(`${gateway.url}/api`, { headers: credentials });
  const inboundClosed = once(oversized.connection, 'close');
  oversized.connection.send('x'.repeat(17 * 1024));
  assert.equal((await inboundClosed)[0], 1009);
  assert.equal(gateway.calls.length, 0);

  const events = await connect(`${gateway.url}/event`, { headers: credentials });
  await events.next();
  events.ignorePackets();
  const slowConsumerClosed = once(events.connection, 'close');
  events.connection.pause();
  const message = 'x'.repeat(3 * 1024 * 1024);
  for (let id = 1; id <= 12; id++) gateway.publish(privateEvent(id, { message }));
  events.connection.resume();
  assert.equal((await slowConsumerClosed)[0], 1006);
});
