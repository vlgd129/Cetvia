import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { attachQqInboxJournal } from '../src/gateway/inbox-journal.mjs';
import { createVerifiedQqEvents } from '../src/gateway/upstream-events.mjs';
import { Inbox } from '../src/storage/inbox.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const accountId = '9000';
const provider = 'fixture';
const scopes = ['private:123', 'group:456'];
const privateText = 'fixture private payload';

function message(messageId, fields = {}) {
  return { self_id: Number(accountId), user_id: 123, message_id: messageId, message_type: 'private', post_type: 'message',
    message: [{ type: 'text', data: { text: privateText } }], ...fields };
}

function database(t) {
  const parent = realpathSync.native(tmpdir());
  const dir = mkdtempSync(path.join(parent, 'whale-qq-journal-'));
  const options = { file: path.join(dir, 'inbox.db'), provider, accountId };
  let journal;
  t.after(() => {
    journal?.close();
    for (const suffix of ['', '-shm', '-wal', '-journal']) rmSync(options.file + suffix, { force: true });
    rmdirSync(dir);
  });
  return {
    options,
    attach(extra) { journal = attachQqInboxJournal({ ...options, scopes, ...extra }); return journal; },
    read() {
      const inbox = new Inbox({ ...options, readOnly: true });
      try { return { messages: inbox.read(), gaps: inbox.gaps() }; }
      finally { inbox.close(); }
    }
  };
}

function source(generation = 1) {
  const callbacks = new Map();
  const verifiedCallbacks = new Set();
  const client = { connectionGeneration: generation, readOnly: true,
    on(kind, callback) {
      if (!callbacks.has(kind)) callbacks.set(kind, new Set());
      callbacks.get(kind).add(callback);
      return () => callbacks.get(kind).delete(callback);
    }
  };
  function emit(kind, value) { for (const callback of callbacks.get(kind) ?? []) callback(value); }
  const events = {
    getVerifiedGeneration: () => generation,
    subscribeEvents(callback) { verifiedCallbacks.add(callback); return () => verifiedCallbacks.delete(callback); }
  };
  return {
    client, events,
    publish(packet, observed = generation) { for (const callback of verifiedCallbacks) callback(packet, observed); },
    open(next) { generation = next; client.connectionGeneration = next; emit('open'); },
    unverify() { generation = null; },
    disconnect(code) { generation = null; client.connectionGeneration = null; emit('close', { code }); },
    diagnostic(code) { emit('diagnostic', { code }); },
    get listeners() { return verifiedCallbacks.size + [...callbacks.values()].reduce((sum, group) => sum + group.size, 0); }
  };
}

test('durable journal preserves only messages from the current verified account and opted-in scopes', t => {
  const store = database(t);
  const upstream = source(2);
  const journal = store.attach(upstream);
  const foreignGeneration = message(-101);
  const first = message('-9007199254740993', { raw_message: privateText, temporaryMedia: ['fixture'] });
  const group = message('-6', { message_type: 'group', group_id: 456 });
  const outbound = message('-7', { post_type: 'message_sent', user_id: 9000, target_id: 123 });

  upstream.publish({ self_id: 9000, post_type: 'notice', payload: privateText });
  upstream.publish(foreignGeneration, 1);
  upstream.unverify();
  upstream.publish(message(-102), 2);
  upstream.open(2);
  upstream.publish(first);
  upstream.publish({ ...first, self_id: accountId });
  upstream.publish({ ...first, raw_message: 'changed fixture text' });
  upstream.publish(message(-8, { user_id: 124 }));
  upstream.publish(group);
  upstream.publish(outbound);

  assert.deepEqual(journal.state(), { status: 'active', code: null,
    counts: { inserted: 3, duplicate: 1, conflict: 1, excluded: 1, stale: 2, invalid: 0, gaps: 1, disconnects: 0 } });
  assert.doesNotMatch(JSON.stringify(journal.state()), /9000|456|123|private|inbox\.db/);
  const saved = store.read();
  assert.deepEqual(saved.messages.map(({ event }) => event), [first, group, outbound]);
  assert.equal(saved.messages[0].conflicted, true);
  assert.deepEqual(saved.messages.map(({ direction }) => direction), ['inbound', 'inbound', 'outbound']);

  journal.close();
  journal.close();
  assert.equal(upstream.listeners, 0);
  upstream.publish(message(-9));
  assert.deepEqual(store.read().gaps.map(({ reason }) => reason), ['journal-start', 'message-conflict', 'journal-stop']);
  assert.equal(store.read().messages.length, 3);
  assert.equal(journal.state().status, 'closed');
});

test('journal marks coverage gaps and stops on an account mismatch without recording a foreign message', t => {
  const store = database(t);
  const upstream = source(null);
  const journal = store.attach(upstream);
  upstream.disconnect('CONNECT_TIMEOUT');
  upstream.open(1);
  upstream.publish(message(undefined));
  upstream.publish(message(undefined));
  upstream.diagnostic('INVALID_FRAME');
  upstream.diagnostic('FRAME_TOO_LARGE');
  upstream.publish(message(-7));
  upstream.disconnect('DISCONNECTED');
  upstream.disconnect('CONNECT_TIMEOUT');
  upstream.open(2);
  upstream.publish(message(-8, { self_id: 9001 }));
  upstream.diagnostic('ACCOUNT_MISMATCH');
  upstream.publish(message(-9));
  journal.close();

  assert.deepEqual(journal.state(), { status: 'failed', code: 'ACCOUNT_MISMATCH',
    counts: { inserted: 1, duplicate: 0, conflict: 0, excluded: 0, stale: 0, invalid: 4, gaps: 5, disconnects: 1 } });
  assert.equal(upstream.listeners, 0);
  const { messages, gaps } = store.read();
  assert.deepEqual(messages.map(({ messageId }) => messageId), ['-7']);
  assert.deepEqual(gaps.map(({ reason, afterSequence }) => [reason, afterSequence]), [
    ['journal-start', 0], ['invalid-message', 0], ['invalid-frame', 0],
    ['transport-disconnect', messages[0].sequence], ['account-mismatch', messages[0].sequence]
  ]);
});

test('journal rejects unsafe configuration and reports storage failures using a fixed redacted code', t => {
  const store = database(t);
  const upstream = source();
  assert.throws(() => store.attach({ ...upstream, scopes: ['private:*'] }), { code: 'INVALID_CAPTURE_SCOPES' });
  assert.throws(() => store.attach({ ...upstream, file: ':memory:' }), { code: 'INVALID_INBOX_JOURNAL_OPTIONS' });
  assert.throws(() => store.attach({ ...upstream, client: { ...upstream.client, readOnly: false } }), {
    code: 'INVALID_INBOX_JOURNAL_OPTIONS'
  });
  const journal = store.attach(upstream);
  const sqlite = new DatabaseSync(store.options.file);
  try { sqlite.exec('DROP TABLE whale_inbox_gaps'); } finally { sqlite.close(); }
  upstream.disconnect('SOCKET_ERROR');
  assert.equal(journal.state().status, 'failed');
  assert.equal(journal.state().code, 'INBOX_WRITE_FAILED');
  assert.doesNotMatch(JSON.stringify(journal.state()), /SQLITE|whale_inbox_gaps|inbox\.db/);
  assert.equal(upstream.listeners, 0);
});

test('journal consumes verified initial loopback events and detects account errors without requesting history', { timeout: 5000 }, async t => {
  const store = database(t);
  const allowed = message(-7);
  let gateway;
  gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (packet.action !== 'get_login_info') return false;
    gateway.broadcast(allowed);
    respond({ status: 'ok', retcode: 0, data: { user_id: 9000 } });
    return true;
  } });
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId: accountId, readOnly: true, reconnect: false });
  const events = createVerifiedQqEvents(client, accountId);
  const journal = store.attach({ client, events });
  t.after(() => { events.close(); client.stop(); });
  await client.start();
  assert.equal(await events.verifyCurrentConnection(), client.connectionGeneration);
  assert.equal(journal.state().counts.inserted, 1);

  const closed = new Promise(resolve => client.on('close', resolve));
  gateway.broadcast(message(-8, { self_id: 9001 }));
  assert.equal((await closed).code, 'ACCOUNT_MISMATCH');
  assert.equal(journal.state().code, 'ACCOUNT_MISMATCH');
  assert.deepEqual(store.read().messages.map(({ event }) => event), [allowed]);
  assert.deepEqual(gateway.actions.map(({ action }) => action), ['get_login_info']);
});

test('journal records a verification overflow before accepting the restored live feed', { timeout: 5000 }, async t => {
  const store = database(t);
  let gateway;
  gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (packet.action !== 'get_login_info') return false;
    for (let id = 1; id <= 40; id++) gateway.broadcast(message(-id));
    respond({ status: 'ok', retcode: 0, data: { user_id: 9000 } });
    return true;
  } });
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId: accountId, readOnly: true, reconnect: false });
  const events = createVerifiedQqEvents(client, accountId);
  store.attach({ client, events });
  t.after(() => { events.close(); client.stop(); });
  await client.start();
  assert.equal(await events.verifyCurrentConnection(), client.connectionGeneration);
  const live = new Promise(resolve => events.subscribeEvents(event => { if (event.message_id === -41) resolve(); }));
  gateway.broadcast(message(-41));
  await live;
  const { messages, gaps } = store.read();
  assert.deepEqual(messages.map(({ messageId }) => messageId), ['-41']);
  assert.deepEqual(gaps.map(({ reason, afterSequence }) => [reason, afterSequence]), [
    ['journal-start', 0], ['upstream-verification-overflow', 0]
  ]);
  assert.deepEqual(gateway.actions.map(({ action }) => action), ['get_login_info']);
});

test('journal resumes after a real socket reconnect and transient account-query failure', { timeout: 5000 }, async t => {
  const store = database(t);
  let gateway;
  let loginChecks = 0;
  gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (packet.action !== 'get_login_info') return false;
    loginChecks++;
    gateway.broadcast(message(-loginChecks));
    respond(loginChecks === 2 ? { status: 'failed', retcode: 100, data: null }
      : { status: 'ok', retcode: 0, data: { user_id: 9000 } });
    return true;
  } });
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId: accountId, readOnly: true, retryMinMs: 5, retryMaxMs: 10 });
  const events = createVerifiedQqEvents(client, accountId);
  const journal = store.attach({ client, events });
  t.after(() => { events.close(); client.stop(); });
  await client.start();
  const before = await events.verifyCurrentConnection();
  const reconnected = new Promise(resolve => {
    const unsubscribe = client.on('open', () => { unsubscribe(); resolve(); });
  });
  gateway.disconnect();
  await reconnected;
  const restored = await events.waitForVerification({ signal: AbortSignal.timeout(2000) });
  assert.ok(restored > before);
  assert.equal(journal.state().counts.disconnects, 1);
  assert.equal(events.state().counts.retries, 1);
  const { messages, gaps } = store.read();
  assert.deepEqual(messages.map(({ messageId }) => messageId), ['-1', '-2', '-3']);
  assert.deepEqual(gaps.map(({ reason, afterSequence }) => [reason, afterSequence]), [
    ['journal-start', 0], ['transport-disconnect', messages[0].sequence]
  ]);
  assert.deepEqual(gateway.actions.map(({ action }) => action), Array(3).fill('get_login_info'));
});
