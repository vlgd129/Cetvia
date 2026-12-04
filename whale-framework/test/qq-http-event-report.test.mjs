import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { createOneBotHttpEventReporter } from '../src/gateway/http-event-report.mjs';
import { createVerifiedQqEvents } from '../src/gateway/upstream-events.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const ACCOUNT = '9000';
const SECRET = 'fixture-webhook-密钥';
const packet = (id, fields = {}) => ({
  self_id: 9000, time: 1515204254, post_type: 'message', message_type: 'private', user_id: 123,
  message_id: id, message: '小鲸 fixture', ...fields
});

async function receiver(t, respond) {
  const requests = [];
  const server = http.createServer((request, response) => {
    const chunks = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const body = Buffer.concat(chunks);
      const entry = { method: request.method, path: request.url, headers: request.headers, body, event: JSON.parse(body) };
      requests.push(entry);
      respond(entry, response, request);
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  return { requests, url: 'http://127.0.0.1:' + server.address().port + '/report' };
}

function eventSource() {
  let generation = 1;
  const listeners = new Set();
  return {
    getVerifiedGeneration: () => generation,
    subscribeEvents(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setGeneration(value) { generation = value; },
    emit(event, sourceGeneration = generation) {
      for (const listener of listeners) listener(event, sourceGeneration);
    },
    get size() { return listeners.size; }
  };
}

async function until(condition) {
  const end = Date.now() + 2500;
  while (!condition() && Date.now() < end) await delay(5);
  assert.ok(condition(), 'condition did not complete');
}

test('reports verified WebSocket events as signed OneBot JSON and ignores reply bodies', async t => {
  const upstream = await oneBotGateway(t);
  const client = new OneBotClient({
    connection: () => ({ url: upstream.url, accessToken: 'fixture-secret' }),
    expectedSelfId: ACCOUNT, readOnly: true, reconnect: false
  });
  const events = createVerifiedQqEvents(client, ACCOUNT);
  const target = await receiver(t, (_entry, response) => {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end('{"reply":"fixture: this response must not send a QQ message"}');
  });
  const reporter = createOneBotHttpEventReporter({ events, accountId: ACCOUNT, url: target.url, secret: SECRET });
  t.after(async () => { await reporter.close(); events.close(); client.stop(); });
  await client.start();
  await events.verifyCurrentConnection();
  const event = packet(-7, { message: [{ type: 'text', data: { text: '小鲸的测试' } }] });
  upstream.broadcast(event);
  await until(() => target.requests.some(({ event }) => event.message_id === -7));
  await reporter.close();
  const request = target.requests.find(({ event }) => event.message_id === -7);
  assert.equal(request.method, 'POST');
  assert.equal(request.path, '/report');
  assert.deepEqual(request.event, event);
  assert.equal(request.headers['content-type'], 'application/json');
  assert.equal(request.headers['x-self-id'], ACCOUNT);
  assert.equal(request.headers['content-length'], String(request.body.length));
  assert.equal(request.headers['x-signature'], 'sha1=' + createHmac('sha1', SECRET).update(request.body).digest('hex'));
  assert.deepEqual(upstream.actions.map(request => request.action), ['get_login_info']);
  assert.equal(reporter.health().reported, target.requests.length);
  assert.equal(reporter.health().unknown, 0);
});

test('bounds queued bytes, rejects malformed data, and drops a queued event after reconnect', async t => {
  const events = eventSource();
  const first = Promise.withResolvers();
  let complete;
  const target = await receiver(t, (_entry, response) => {
    complete = () => response.writeHead(204).end();
    first.resolve();
  });
  const reporter = createOneBotHttpEventReporter({
    events, accountId: ACCOUNT, url: target.url, maxEventBytes: 256, maxQueuedEvents: 4, maxQueuedBytes: 256
  });
  t.after(() => reporter.close());
  events.emit(packet(-9));
  await first.promise;
  try {
    events.emit(packet(-10, { message: 'a'.repeat(80) }));
    events.emit(packet(-11, { message: 'b'.repeat(80) }));
    events.emit(packet(-12, { message: 'c'.repeat(500) }));
    events.emit(packet(-13, { self_id: 9001 }));
    events.emit(packet(-14, { time: 'bad' }));
    events.emit(packet(-15), 2);
    assert.equal(reporter.health().queued, 1);
    assert.equal(reporter.health().droppedBackpressure, 1);
    assert.equal(reporter.health().droppedOversize, 1);
    assert.equal(reporter.health().droppedInvalid, 2);
    assert.equal(reporter.health().droppedStale, 1);
    events.setGeneration(2);
  } finally { complete(); }
  await until(() => reporter.health().reported === 1 && reporter.health().droppedStale === 2);
  assert.equal(reporter.health().queued, 0);
  assert.deepEqual(target.requests.map(({ event }) => event.message_id), [-9]);
  assert.equal(target.requests[0].headers['x-signature'], undefined);
});

test('records ambiguous HTTP, network and timeout outcomes without retrying or following redirects', async t => {
  const events = eventSource();
  const target = await receiver(t, ({ path, event }, response, request) => {
    if (path !== '/report') return response.writeHead(204).end();
    if (event.message_id === -20) return response.writeHead(307, { location: '/unexpected' }).end();
    if (event.message_id === -21) request.socket.destroy();
    // -22 receives no response and must be cancelled by the deadline.
  });
  const reporter = createOneBotHttpEventReporter({ events, accountId: ACCOUNT, url: target.url, timeoutMs: 250 });
  t.after(() => reporter.close());
  for (const id of [-20, -21, -22]) events.emit(packet(id));
  await until(() => reporter.health().unknown === 3);
  const health = reporter.health();
  assert.equal(health.attempted, 3);
  assert.equal(health.httpErrors, 1);
  assert.equal(health.transportErrors, 1);
  assert.equal(health.timeouts, 1);
  assert.deepEqual(target.requests.map(({ path, event }) => [path, event.message_id]), [
    ['/report', -20], ['/report', -21], ['/report', -22]
  ]);
});

test('close unsubscribes, drops unsent work and awaits only the in-flight acknowledgement', async t => {
  const events = eventSource();
  const first = Promise.withResolvers();
  let complete;
  const target = await receiver(t, (_entry, response) => {
    complete = () => response.writeHead(204).end();
    first.resolve();
  });
  const reporter = createOneBotHttpEventReporter({
    events, accountId: ACCOUNT, url: target.url, maxQueuedEvents: 1
  });
  t.after(() => reporter.close());
  events.emit(packet(-30));
  await first.promise;
  let closing;
  try {
    events.emit(packet(-31));
    events.emit(packet(-32));
    assert.equal(reporter.health().droppedBackpressure, 1);
    closing = reporter.close();
    assert.equal(events.size, 0);
    assert.equal(reporter.health().droppedClosing, 1);
    assert.equal(reporter.health().inFlight, true);
    events.emit(packet(-33));
  } finally { complete(); }
  await closing;
  await reporter.close();
  assert.equal(reporter.health().inFlight, false);
  assert.deepEqual(target.requests.map(({ event }) => event.message_id), [-30]);
});

test('rejects nonnumeric or external destinations and malformed reporting configuration', () => {
  const events = eventSource();
  const config = { events, accountId: ACCOUNT, url: 'http://127.0.0.1:8080/report' };
  for (const url of ['http://localhost/report', 'http://192.0.2.1/report', 'http://127.1/report',
    'http://user@127.0.0.1/report', 'http://127.0.0.1/report?token=fixture', 'http://127.0.0.1/report#fixture']) {
    assert.throws(() => createOneBotHttpEventReporter({ ...config, url, secret: SECRET }),
      { code: 'INVALID_QQ_EVENT_REPORT_URL' });
  }
  assert.throws(() => createOneBotHttpEventReporter({ ...config, secret: '' }), { code: 'INVALID_QQ_EVENT_REPORT_SECRET' });
  assert.throws(() => createOneBotHttpEventReporter({ ...config, timeoutMs: 0 }), { code: 'INVALID_QQ_EVENT_REPORT_LIMITS' });
  assert.throws(() => createOneBotHttpEventReporter({ ...config, accountId: '09000' }), { code: 'INVALID_QQ_EVENT_REPORT_SOURCE' });
  assert.equal(events.size, 0);
});
