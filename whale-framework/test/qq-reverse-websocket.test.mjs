import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { attachQqForwardWebSocket } from '../src/gateway/forward-websocket.mjs';
import { startQqReverseWebSocket } from '../src/gateway/reverse-websocket.mjs';

const accountId = '9000';
const gatewayAccessToken = 'fixture-forward-gateway-token';
const targetAccessToken = 'fixture-reverse-target-token';

function queue() {
  const values = [];
  const waiting = [];
  return {
    push(value) { if (waiting.length) waiting.shift()(value); else values.push(value); },
    next() { return values.length ? Promise.resolve(values.shift()) : new Promise(resolve => waiting.push(resolve)); }
  };
}

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return `ws://127.0.0.1:${server.address().port}`;
}

function close(server) {
  return new Promise(resolve => server.close(resolve));
}

function message(messageId, extra = {}) {
  return { self_id: Number(accountId), user_id: 123, time: 1795600000, post_type: 'message',
    message_type: 'private', message_id: messageId, message: 'local fixture', ...extra };
}

async function fixture(t, { generation = 1, callAction } = {}) {
  const gatewayServer = createServer();
  const targetServer = createServer();
  const receiver = new WebSocketServer({ server: targetServer });
  const connections = queue();
  const localGenerations = [];
  const calls = [];
  const getVerifiedGeneration = () => generation;
  let publish, reverse;
  gatewayServer.on('upgrade', request => localGenerations.push(request.headers['x-whale-upstream-generation']));
  const attachment = attachQqForwardWebSocket(gatewayServer, {
    accountId, accessToken: gatewayAccessToken, getVerifiedGeneration,
    subscribeEvents(relay) { publish = relay; return () => { publish = undefined; }; },
    async callAction(action) { calls.push(action); return callAction ? callAction(action) : { online: true }; }
  });
  receiver.on('connection', (socket, request) => {
    const received = queue();
    socket.on('error', () => {});
    socket.on('message', raw => received.push(JSON.parse(raw.toString('utf8'))));
    connections.push({ socket, request, next: received.next, send(packet) { socket.send(JSON.stringify(packet)); } });
  });
  const [gatewayUrl, target] = await Promise.all([listen(gatewayServer), listen(targetServer)]);
  t.after(async () => {
    await reverse?.close();
    await attachment.close();
    for (const socket of receiver.clients) socket.terminate();
    await new Promise(resolve => receiver.close(resolve));
    await Promise.all([close(gatewayServer), close(targetServer)]);
  });
  return {
    next: connections.next, calls, localGenerations,
    setGeneration(value) { generation = value; },
    emit(packet, observed = generation) { publish?.(packet, observed); },
    start(options = {}) {
      reverse = startQqReverseWebSocket({ gatewayUrl: `${gatewayUrl}/`, targetUrl: `${target}/onebot/reverse`,
        accountId, gatewayAccessToken, targetAccessToken, getVerifiedGeneration, reconnectMinMs: 25, reconnectMaxMs: 100, ...options });
      return reverse;
    }
  };
}

test('reverse Universal WS authenticates and sends verified events through the existing local gateway', { timeout: 5000 }, async t => {
  const gateway = await fixture(t);
  const reverse = gateway.start();
  const target = await gateway.next();
  assert.equal(target.request.url, '/onebot/reverse');
  assert.equal(target.request.headers.authorization, `Bearer ${targetAccessToken}`);
  assert.equal(target.request.headers['x-self-id'], accountId);
  assert.equal(target.request.headers['x-client-role'], 'Universal');
  assert.equal((await target.next()).sub_type, 'connect');
  assert.equal(reverse.state().connected, true);
  assert.deepEqual(gateway.localGenerations, ['1']);

  gateway.emit(message(1), 2);
  gateway.emit(message(2, { self_id: 9001 }));
  const current = message(3);
  gateway.emit(current);
  assert.deepEqual(await target.next(), current);

  const echo = { request: [null, 7] };
  target.send({ action: 'get_status', echo, idempotency_key: 'msg:test-1' });
  assert.deepEqual(await target.next(), { status: 'ok', retcode: 0, data: { online: true }, echo });
  assert.equal(gateway.calls[0].generation, 1);
  assert.equal(gateway.calls[0].requestId, 'msg:test-1');
  target.send({ action: 'get_credentials', echo: 'probe' });
  assert.deepEqual(await target.next(), { status: 'failed', retcode: 1404, data: null, message: 'ACTION_NOT_AVAILABLE', echo: 'probe' });
  target.socket.send(Buffer.from('binary is not a JSON action frame'));
  assert.deepEqual(await target.next(), { status: 'failed', retcode: 1400, data: null, message: 'INVALID_REQUEST' });
  assert.equal(gateway.calls.length, 1);
});

test('reverse WS waits for a verified account and never carries an old connection response into a new recipient', { timeout: 5000 }, async t => {
  let finish, received;
  const started = new Promise(resolve => { received = resolve; });
  const gateway = await fixture(t, { generation: null, callAction({ action, signal }) {
    if (action !== 'get_msg') return { online: true };
    received(signal);
    return new Promise(resolve => { finish = resolve; });
  } });
  const reverse = gateway.start();
  assert.equal(reverse.state().attempts, 0);
  assert.equal(reverse.state().lastCode, 'UPSTREAM_UNAVAILABLE');
  gateway.setGeneration(1);
  const first = await gateway.next();
  assert.equal((await first.next()).sub_type, 'connect');
  first.send({ action: 'get_msg', params: { message_id: 4 }, echo: 'expired' });
  const oldSignal = await started;
  const firstClosed = once(first.socket, 'close');
  gateway.setGeneration(2);
  // Traffic at the old socket notices the new generation before reaching the
  // local gateway. The periodic guard also closes an idle connection.
  first.send({ action: 'get_status', echo: 'must-not-run' });
  await firstClosed;
  const resumed = await gateway.next();
  assert.equal((await resumed.next()).sub_type, 'connect');
  assert.equal(oldSignal.aborted, true);
  finish({ privateOldResult: true });
  gateway.emit(message(8), 1);
  const packet = message(9);
  gateway.emit(packet);
  assert.deepEqual(await resumed.next(), packet);
  resumed.send({ action: 'get_status', echo: 'fresh' });
  assert.deepEqual(await resumed.next(), { status: 'ok', retcode: 0, data: { online: true }, echo: 'fresh' });
  assert.deepEqual(gateway.calls.map(({ action, generation }) => [action, generation]), [['get_msg', 1], ['get_status', 2]]);
  assert.deepEqual(gateway.localGenerations, ['1', '2']);
  assert.equal(reverse.state().opened, 2);
});

test('reverse WS reconnects after target loss without replay and stops both sockets on close', { timeout: 5000 }, async t => {
  const gateway = await fixture(t);
  const reverse = gateway.start();
  const first = await gateway.next();
  await first.next();
  const firstClosed = once(first.socket, 'close');
  first.socket.terminate();
  await firstClosed;
  gateway.emit(message(1));
  const second = await gateway.next();
  assert.equal((await second.next()).sub_type, 'connect');
  const after = message(2);
  gateway.emit(after);
  assert.deepEqual(await second.next(), after);

  const secondClosed = once(second.socket, 'close');
  const shuttingDown = reverse.close();
  assert.equal(reverse.close(), shuttingDown);
  await Promise.all([shuttingDown, secondClosed]);
  assert.deepEqual(reverse.state(), { connected: false, stopped: true, attempts: 2, opened: 2, lastCode: null });
});

test('reverse WS rejects oversized actions and does not forward them to the shared dispatcher', { timeout: 5000 }, async t => {
  const gateway = await fixture(t);
  gateway.start();
  const target = await gateway.next();
  await target.next();
  const disconnected = once(target.socket, 'close');
  target.send({ action: 'get_status', params: { tooLarge: 'x'.repeat(17 * 1024) } });
  await disconnected;
  assert.equal(gateway.calls.length, 0);
});

test('reverse WS requires two distinct explicit loopback endpoints, isolated tokens and the Universal role', () => {
  const options = { accountId, gatewayAccessToken, targetAccessToken, getVerifiedGeneration: () => null,
    gatewayUrl: 'ws://127.0.0.1:41001/', targetUrl: 'ws://127.0.0.1:41002/onebot' };
  for (const invalid of [
    { targetUrl: 'ws://localhost:41002/onebot' }, { targetUrl: 'ws://127.0.0.1.example.invalid/onebot' },
    { targetUrl: 'ws://127.0.0.1:41002/?access_token=fixture' }, { targetUrl: 'ws://127.0.0.1:41001/event' },
    { gatewayUrl: 'ws://127.0.0.1:41001/api' }, { gatewayUrl: 'ws://[::1]:41001/' },
    { targetAccessToken: gatewayAccessToken }, { role: 'Event' }, { maxActionBytes: 4 * 1024 * 1024 + 1 }
  ]) assert.throws(() => startQqReverseWebSocket({ ...options, ...invalid }), TypeError);
});
