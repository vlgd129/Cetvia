import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { Inbox } from '../src/storage/inbox.mjs';
import { recoverAllHistory, recoverGroupHistory, recoverPrivateHistory } from '../src/channels/private-history.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const row = (message_id, time, extra = {}) => ({ message_id, user_id: 123, time, message: `fixture ${message_id}`, ...extra });

function harness(t, history, { seed = true, loginId = 9000 } = {}) {
  const inbox = new Inbox({ file: ':memory:', provider: 'fixture', accountId: '9000' });
  t.after(() => inbox.close());
  const live = (record) => ({ self_id: 9000, post_type: 'message', message_type: 'private', ...record });
  if (seed) inbox.record(live(row(-1, 100)));
  const gapId = inbox.markGap({ reason: 'transport-disconnect' });
  const actions = [];
  const client = { readOnly: true, connectionGeneration: 1, async call(action, params) {
    actions.push({ action, params });
    if (action === 'get_login_info') return { user_id: loginId };
    return history;
  } };
  const run = (options = {}) => recoverPrivateHistory({ client, inbox, accountId: '9000', scope: 'private:123', gapId, ...options });
  return { inbox, live, run, actions };
}

test('only imported history after the overlap anchor is stored, and live overlap enriches the same row', async t => {
  const { inbox, run, actions, live } = harness(t, { messages: [row(-3, 102, { user_id: 9000 }), row(-2, 101), row(-1, 100), row(-9, 90)] });
  assert.deepEqual(await run(), { status: 'overlap-imported', scanned: 4, inserted: 2, duplicate: 0 });
  assert.deepEqual(actions, [
    { action: 'get_login_info', params: {} },
    { action: 'get_friend_msg_history', params: { user_id: 123, count: 40 } }
  ]);
  const rows = inbox.read();
  assert.deepEqual(rows.map(entry => [entry.messageId, entry.direction, entry.source]), [
    ['-1', 'inbound', 'live'], ['-2', 'inbound', 'history'], ['-3', 'outbound', 'history']
  ]);
  assert.equal(rows[2].event.target_id, '123');
  assert.deepEqual(inbox.record(live(row(-2, 101, { raw_message: 'full live fixture' }))), { status: 'duplicate', sequence: rows[1].sequence });
  assert.equal(inbox.read()[1].source, 'live');
  assert.deepEqual(await run(), { status: 'overlap-imported', scanned: 4, inserted: 0, duplicate: 2 });
  assert.equal(inbox.stats().conflicts, 0);
  assert.equal(inbox.gaps().length, 1);
});

test('history without a local or provider anchor writes nothing and reports the limitation', async t => {
  const missing = harness(t, [row(-3, 102), row(-2, 101)]);
  assert.equal((await missing.run()).reason, 'ANCHOR_MISSING');
  assert.equal(missing.inbox.stats().messages, 1);
  const empty = harness(t, [], { seed: false });
  assert.equal((await empty.run()).reason, 'NO_LOCAL_ANCHOR');
  assert.equal(empty.actions.length, 0);
});

test('an invalid account, conversation or entry rejects the page without partially writing it', async t => {
  const wrongAccount = harness(t, [], { loginId: 9001 });
  await assert.rejects(wrongAccount.run(), { code: 'ACCOUNT_MISMATCH' });
  assert.deepEqual(wrongAccount.actions.map(a => a.action), ['get_login_info']);
  const wrongConversation = harness(t, [row(-1, 100), row(-2, 101), row(-3, 102, { user_id: 456 })]);
  await assert.rejects(wrongConversation.run(), { code: 'HISTORY_SCOPE_MISMATCH' });
  assert.equal(wrongConversation.inbox.stats().messages, 1);
  await assert.rejects(wrongConversation.run({ scope: 'group:123' }), { code: 'INVALID_HISTORY_SCOPE' });
  await assert.rejects(wrongConversation.run({ client: { readOnly: false } }), { code: 'INVALID_HISTORY_CLIENT' });
});

test('history with ambiguous timestamps or inconsistent ordering never advances the inbox', async t => {
  const tied = harness(t, [row(-1, 100), row(-2, 100)]);
  assert.equal((await tied.run()).reason, 'HISTORY_ORDER_AMBIGUOUS');
  const mixed = harness(t, [row(-1, 100), row(-2, 102), row(-3, 101)]);
  await assert.rejects(mixed.run(), { code: 'INVALID_HISTORY_ORDER' });
  assert.equal(mixed.inbox.stats().messages, 1);
});

test('group gap recovery keeps inbound and outbound messages within the requested group', async t => {
  const inbox = new Inbox({ file: ':memory:', provider: 'fixture', accountId: '9000' });
  t.after(() => inbox.close());
  const entry = (id, time, sender = 123, group = 456) => row(id, time, { user_id: sender, group_id: group });
  inbox.record({ ...entry(-1, 100), self_id: 9000, post_type: 'message', message_type: 'group' });
  const gapId = inbox.markGap({ reason: 'transport-disconnect' });
  const actions = [];
  let history = [entry(-3, 102, 9000), entry(-2, 101, 789), entry(-1, 100)];
  const client = { readOnly: true, connectionGeneration: 1, async call(action, params, options) {
    assert.equal(options.connectionGeneration, 1);
    actions.push({ action, params });
    return action === 'get_login_info' ? { user_id: 9000 } : { messages: history };
  } };
  const run = () => recoverGroupHistory({ client, inbox, accountId: '9000', scope: 'group:456', gapId });
  assert.deepEqual(await run(), { status: 'overlap-imported', scanned: 3, inserted: 2, duplicate: 0 });
  assert.deepEqual(actions, [
    { action: 'get_login_info', params: {} },
    { action: 'get_group_msg_history', params: { group_id: 456, count: 40 } }
  ]);
  assert.deepEqual(inbox.read().map(({ messageId, direction }) => [messageId, direction]), [
    ['-1', 'inbound'], ['-2', 'inbound'], ['-3', 'outbound']
  ]);
  history = [entry(-1, 100), entry(-4, 103), entry(-5, 104, 321, 654)];
  await assert.rejects(run(), { code: 'HISTORY_SCOPE_MISMATCH' });
  assert.equal(inbox.stats().messages, 3);
});

test('CLI inspects a saved gap offline and imports its authorized private history over loopback', async t => {
  const gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (packet.action !== 'get_friend_msg_history') return false;
    respond({ status: 'ok', retcode: 0, data: { messages: [row(-1, 100), row(-2, 101)] } });
    return true;
  } });
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'whale-history-'));
  t.after(() => {
    assert.match(path.relative(parent, fs.realpathSync.native(root)), /^whale-history-[^/\\]+$/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const config = { file: path.join(root, 'test.db'), accountId: '9000', provider: 'fixture' };
  let inbox = new Inbox(config);
  let gapId;
  try {
    inbox.record({ self_id: 9000, post_type: 'message', message_type: 'private', ...row(-1, 100) });
    gapId = inbox.markGap({ reason: 'transport-disconnect' });
  } finally { inbox.close(); }
  const cli = fileURLToPath(new URL('../scripts/capture-onebot-inbox.mjs', import.meta.url));
  const env = { ...process.env, WHALE_ONEBOT_SELF_ID: '9000', WHALE_ONEBOT_PROVIDER: 'fixture' };
  const stats = await promisify(execFile)(process.execPath, [cli, '--gaps', config.file], { env, timeout: 5000 });
  assert.equal(JSON.parse(stats.stdout).gaps[0].id, gapId);
  assert.equal(gateway.upgrades.length, 0);

  const result = await promisify(execFile)(process.execPath, [cli, '--recover-private', config.file, 'private:123', String(gapId)], {
    env: { ...env, WHALE_ONEBOT_WS_URL: gateway.url, WHALE_ONEBOT_WS_TOKEN: 'fixture-secret', WHALE_ONEBOT_CAPTURE_SCOPES: 'private:123' },
    timeout: 5000
  });
  const summary = JSON.parse(result.stdout);
  assert.equal(summary.status, 'overlap-imported');
  assert.equal(summary.inserted, 1);
  assert.doesNotMatch(result.stdout, /fixture-secret|fixture -2/);
  inbox = new Inbox(config);
  try { assert.equal(inbox.read()[1].source, 'history'); }
  finally { inbox.close(); }
  assert.deepEqual(gateway.actions.map(packet => packet.action), ['get_login_info', 'get_friend_msg_history']);
});

test('one batch recovers allowlisted conversations from one pinned connection and hides scope IDs', async t => {
  const inbox = new Inbox({ file: ':memory:', provider: 'fixture', accountId: '9000' });
  t.after(() => inbox.close());
  const privateAnchor = { ...row(-1, 100), self_id: 9000, post_type: 'message', message_type: 'private' };
  const groupAnchor = { ...row(-11, 100), self_id: 9000, post_type: 'message', message_type: 'group', group_id: 456 };
  inbox.record(privateAnchor);
  inbox.record(groupAnchor);
  const gapId = inbox.markGap({ reason: 'transport-disconnect' });
  const actions = [];
  let invalidGroup = true;
  const client = { readOnly: true, connectionGeneration: 7, async call(action, params, options) {
    assert.equal(options.connectionGeneration, 7);
    actions.push([action, params]);
    if (action === 'get_login_info') return { user_id: 9000 };
    if (action === 'get_friend_msg_history') return [privateAnchor, row(-2, 101)];
    return [groupAnchor, { ...groupAnchor, message_id: -12, time: 101, group_id: invalidGroup ? 789 : 456 }];
  } };
  const run = () => recoverAllHistory({ client, inbox, accountId: '9000', gapId,
    scopes: ['private:123', 'group:456', 'group:123456', 'private:123'] });
  const first = await run();
  assert.deepEqual(first, { status: 'unresolved', gapId, scopes: 3, covered: 1, unresolved: 2, skipped: 0, scanned: 2,
    inserted: 1, duplicate: 0, reasons: { HISTORY_SCOPE_MISMATCH: 1, NO_LOCAL_ANCHOR: 1 } });
  assert.deepEqual(actions, [
    ['get_login_info', {}], ['get_friend_msg_history', { user_id: 123, count: 40 }],
    ['get_group_msg_history', { group_id: 456, count: 40 }]
  ]);
  assert.doesNotMatch(JSON.stringify(first), /123456|private:|group:|fixture/);
  invalidGroup = false;
  const second = await run();
  assert.equal(second.inserted, 1);
  assert.equal(second.duplicate, 1);
  assert.equal(second.covered, 2);
  assert.equal(inbox.gaps().length, 1);
  client.connectionGeneration = null;
  await assert.rejects(run(), { code: 'NOT_CONNECTED' });
});

test('batch stops before importing a history response from a replaced connection', async t => {
  const inbox = new Inbox({ file: ':memory:', provider: 'fixture', accountId: '9000' });
  t.after(() => inbox.close());
  const anchor = { ...row(-1, 100), self_id: 9000, post_type: 'message', message_type: 'private' };
  inbox.record(anchor);
  const gapId = inbox.markGap({ reason: 'transport-disconnect' });
  const client = { readOnly: true, connectionGeneration: 1, async call(action) {
    if (action === 'get_login_info') return { user_id: 9000 };
    client.connectionGeneration = 2;
    return [anchor, row(-2, 101)];
  } };
  const result = await recoverAllHistory({ client, inbox, accountId: '9000', gapId, scopes: ['private:123', 'group:456'] });
  assert.equal(result.status, 'interrupted');
  assert.equal(result.interruption, 'CONNECTION_CHANGED');
  assert.equal(result.skipped, 2);
  assert.equal(inbox.stats().messages, 1);
});
