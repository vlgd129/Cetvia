import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { captureOneBotInbox } from '../src/channels/inbox-capture.mjs';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { Inbox } from '../src/storage/inbox.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const message = (id, overrides = {}) => ({
  post_type: 'message', message_type: 'private', message_id: id, self_id: 9000,
  user_id: 123, message: 'fixture message', time: 1795600000, ...overrides,
});

function clientFixture(emitDuringStart = () => {}, { readOnly = true, stopped = true } = {}) {
  const listeners = new Map();
  let stopCalls = 0;
  let startCalls = 0;
  function publish(type, event) {
    for (const callback of listeners.get(type) ?? []) callback(event);
  }
  return {
    readOnly,
    health: () => ({ stopped }),
    on(type, callback) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(callback);
      return () => listeners.get(type).delete(callback);
    },
    async start() {
      startCalls++;
      publish('open');
      await emitDuringStart(publish);
    },
    stop() { stopCalls++; },
    state: () => ({
      stopCalls, startCalls,
      subscriptionCount: [...listeners.values()].reduce((count, callbacks) => count + callbacks.size, 0),
    }),
  };
}

function inboxFixture() {
  const messages = [];
  const gaps = [];
  return {
    messages, gaps,
    latestSequence: () => messages.length,
    markGap(gap) { gaps.push(gap); return gaps.length; },
    record(event) {
      const sequence = messages.findIndex(item => item.message_id === event.message_id) + 1;
      if (sequence) return { status: 'duplicate', sequence };
      messages.push(event);
      return { status: 'inserted', sequence: messages.length };
    },
  };
}

const options = { accountId: '9000', scopes: ['private:123', 'group:456'], durationMs: 60 };

test('capture requires explicit scopes and an idle read-only client', async () => {
  const inbox = inboxFixture();
  const client = clientFixture();
  await assert.rejects(captureOneBotInbox({ ...options, client, inbox, scopes: [] }), { code: 'INVALID_CAPTURE_SCOPES' });
  await assert.rejects(captureOneBotInbox({ ...options, client, inbox, scopes: ['private:*'] }), { code: 'INVALID_CAPTURE_SCOPES' });
  for (const settings of [{ readOnly: false }, { stopped: false }]) {
    const invalidClient = clientFixture(undefined, settings);
    await assert.rejects(captureOneBotInbox({ ...options, client: invalidClient, inbox }), {
      code: 'CAPTURE_REQUIRES_IDLE_READ_ONLY_CLIENT',
    });
    assert.equal(invalidClient.state().startCalls, 0);
  }
  assert.deepEqual(inbox.gaps, []);
});

test('subscribes before connection and stores only identified allowlisted conversations', async () => {
  const inbox = inboxFixture();
  const events = [
    message(-1),
    message(-1),
    message(-2, { user_id: 555 }),
    message(-3, { message_type: 'group', group_id: 456, user_id: 555 }),
    message(-4, { post_type: 'message_sent', user_id: 9000, target_id: 123 }),
    message(-5, { post_type: 'message_sent', user_id: 9000 }),
    message(-6, { post_type: 'message_sent', user_id: 9000, target_id: 999 }),
  ];
  const client = clientFixture(publish => {
    for (const event of events) publish('message', event);
  });
  const result = await captureOneBotInbox({ ...options, client, inbox });
  assert.equal(result.status, 'completed');
  assert.deepEqual(inbox.messages, [events[0], events[3], events[4]]);
  assert.deepEqual(result.counts, {
    inserted: 3, duplicate: 1, conflict: 0, excluded: 2, invalid: 1, gaps: 3, connections: 1, disconnects: 0,
  });
  assert.deepEqual(inbox.gaps, [
    { reason: 'capture-start', afterSequence: 0 },
    { reason: 'invalid-message', afterSequence: 3 },
    { reason: 'capture-stop', afterSequence: 3 },
  ]);
  assert.deepEqual(client.state(), { stopCalls: 1, startCalls: 1, subscriptionCount: 0 });
  assert.ok(!JSON.stringify(result).includes(events[0].message));
});

test('records a loss marker at the last committed message and resumes receiving after reconnect', async () => {
  const inbox = inboxFixture();
  const client = clientFixture(publish => {
    publish('message', message(1));
    publish('close', { code: 'DISCONNECTED' });
    publish('close', { code: 'SOCKET_ERROR' });
    publish('open');
    publish('message', message(2));
    publish('diagnostic', { code: 'INVALID_FRAME' });
    publish('diagnostic', { code: 'INVALID_FRAME' });
  });
  const result = await captureOneBotInbox({ ...options, client, inbox });
  assert.equal(result.counts.connections, 2);
  assert.equal(result.counts.disconnects, 1);
  assert.equal(result.counts.invalid, 2);
  assert.deepEqual(inbox.gaps, [
    { reason: 'capture-start', afterSequence: 0 },
    { reason: 'transport-disconnect', afterSequence: 1 },
    { reason: 'invalid-frame', afterSequence: 2 },
    { reason: 'capture-stop', afterSequence: 2 },
  ]);
});

test('a write failure stops capture and excludes the provider and SQLite details from the result', async () => {
  const inbox = inboxFixture();
  inbox.record = () => { throw Error('fixture unprintable private provider data'); };
  const client = clientFixture(publish => {
    publish('message', message(1));
    publish('message', message(2));
  });
  const result = await captureOneBotInbox({ ...options, client, inbox });
  assert.equal(result.status, 'failed');
  assert.equal(result.code, 'INBOX_WRITE_FAILED');
  assert.equal(result.counts.inserted, 0);
  assert.deepEqual(inbox.gaps, [{ reason: 'capture-start', afterSequence: 0 }]);
  assert.deepEqual(client.state(), { stopCalls: 1, startCalls: 1, subscriptionCount: 0 });
});

test('an unpersistable packet marks a data gap without stopping capture of subsequent packets', async () => {
  const inbox = inboxFixture();
  const record = inbox.record.bind(inbox);
  inbox.record = event => {
    if (event.message_id === 1) throw Object.assign(Error('oversized message'), { code: 'PAYLOAD_TOO_LARGE' });
    return record(event);
  };
  const client = clientFixture(publish => {
    publish('message', message(1));
    publish('message', message(2));
  });
  const result = await captureOneBotInbox({ ...options, client, inbox });
  assert.equal(result.status, 'completed');
  assert.equal(result.counts.invalid, 1);
  assert.equal(result.counts.inserted, 1);
  assert.deepEqual(inbox.gaps[1], { reason: 'invalid-message', afterSequence: 0 });
});

test('account mismatch stops the capture before any foreign or later message can be committed', async () => {
  const inbox = inboxFixture();
  const client = clientFixture(publish => {
    publish('message', message(1));
    publish('message', message(2, { self_id: 9999 }));
    publish('message', message(3));
  });
  const result = await captureOneBotInbox({ ...options, client, inbox });
  assert.equal(result.code, 'ACCOUNT_MISMATCH');
  assert.equal(result.counts.inserted, 1);
  assert.deepEqual(inbox.messages.map(event => event.message_id), [1]);
  assert.deepEqual(inbox.gaps, [
    { reason: 'capture-start', afterSequence: 0 },
    { reason: 'account-mismatch', afterSequence: 1 },
    { reason: 'capture-stop', afterSequence: 1 },
  ]);
});

test('an interrupted capture detaches listeners and stops without losing the last committed message', async () => {
  const controller = new AbortController();
  const inbox = inboxFixture();
  const client = clientFixture(publish => {
    publish('message', message(1));
    controller.abort();
    publish('message', message(2));
  });
  const result = await captureOneBotInbox({ ...options, client, inbox, signal: controller.signal });
  assert.equal(result.status, 'interrupted');
  assert.equal(result.counts.inserted, 1);
  assert.deepEqual(inbox.gaps.at(-1), { reason: 'capture-stop', afterSequence: 1 });
  assert.equal(client.state().subscriptionCount, 0);
});

test('loopback gateway capture persists allowed packets across reopen without sending any action', { timeout: 4000 }, async t => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-inbox-capture-'));
  const dbOptions = { file: path.join(temp, 'inbox.db'), provider: 'fixture', accountId: '9000' };
  t.after(() => {
    for (const suffix of ['', '-shm', '-wal', '-journal']) fs.rmSync(dbOptions.file + suffix, { force: true });
    fs.rmdirSync(temp);
  });
  const inbox = new Inbox(dbOptions);
  const gateway = await oneBotGateway(t);
  const client = new OneBotClient({
    connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId: dbOptions.accountId,
  });
  const controller = new AbortController();
  const abortConnectionWait = AbortSignal.timeout(1500);
  const connected = new Promise(resolve => client.on('open', resolve));
  const capture = captureOneBotInbox({
    ...options, client, inbox, durationMs: 2000, signal: controller.signal,
  });
  const allowed = message('-9007199254740993', { message: [{ type: 'text', data: { text: 'fixture' } }] });
  const lastAllowed = message('-42');
  let result;
  try {
    const opened = await Promise.race([
      connected.then(() => true),
      capture.then(() => false),
      new Promise(resolve => abortConnectionWait.addEventListener('abort', () => resolve(false), { once: true })),
    ]);
    assert.equal(opened, true);
    client.on('message', event => { if (event.message_id === lastAllowed.message_id) controller.abort(); });
    gateway.broadcast(allowed);
    gateway.broadcast(message(-1, { user_id: 555 }));
    gateway.broadcast(allowed);
    gateway.broadcast(lastAllowed);
    result = await capture;
  } finally {
    controller.abort();
    await capture;
    inbox.close();
  }
  assert.equal(result.status, 'interrupted');
  assert.equal(result.counts.duplicate, 1);
  assert.equal(result.counts.excluded, 1);
  assert.deepEqual(gateway.actions, []);
  const reopened = new Inbox(dbOptions);
  try {
    assert.deepEqual(reopened.read().map(row => row.event), [allowed, lastAllowed]);
    assert.deepEqual(reopened.gaps().map(row => row.reason), ['capture-start', 'capture-stop']);
  } finally {
    reopened.close();
  }
});
