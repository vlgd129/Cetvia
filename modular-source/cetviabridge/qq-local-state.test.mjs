import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { createQqLocalState } from './qq-local-state.mjs';

const account = '9000';
const peer = '9001';
const friend = '9002';
const group = '8001';
const privateScope = { kind: 'private', id: peer };
const groupScope = { kind: 'group', id: group };

function fixture(t) {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  let now = 10_000;
  const clock = () => ++now;
  const open = (id = account) => createQqLocalState(database, { accountId: id,
    groups: [group], peers: [peer, friend], clock });
  return { open, state: open() };
}

function packet(messageId, extra = {}) {
  return { post_type: 'message', message_type: 'private', self_id: account, user_id: peer, message_id: messageId,
    sender: { user_id: peer }, message: [{ type: 'text', data: { text: 'fixture-private-body' } }], ...extra };
}

function ids(state, scope) {
  const { messages, total, source } = state.getUnread(scope);
  assert.equal(source, 'cetvia-local');
  return { messages: messages.map(message => message.messageId), total };
}

test('unread tracks only authorized inbound private and group events and deduplicates by scope', t => {
  const { state, open } = fixture(t);
  state.observe(packet('11'));
  const firstSeen = state.getUnread(privateScope).messages[0].at;
  state.observe(packet('11'));
  assert.equal(state.getUnread(privateScope).messages[0].at, firstSeen);
  state.observe(packet('-12'));
  state.observe(packet('11', { message_type: 'group', group_id: group, user_id: '9020', sender: { user_id: '9020' } }));
  state.observe(packet('13', { post_type: 'message_sent' }));
  state.observe(packet('14', { self_id: '9099' }));
  state.observe(packet('15', { user_id: account, sender: { user_id: account } }));
  state.observe(packet('16', { user_id: '9098', sender: { user_id: '9098' } }));
  state.observe(packet('17', { message_type: 'group', group_id: '8999' }));
  state.observe(packet('18', { group_id: group }));
  state.observe(packet('19', { sub_type: 'group' }));
  state.observe(packet('20', { sender: { user_id: friend } }));
  state.observe(packet('21x'));
  assert.deepEqual(ids(open(), privateScope), { messages: ['-12', '11'], total: 2 });
  assert.deepEqual(ids(state, groupScope), { messages: ['11'], total: 1 });
  assert.deepEqual(ids(open('9010'), privateScope), { messages: [], total: 0 });
  assert.throws(() => state.getUnread({ kind: 'group', id: '8999' }), { code: 'CETVIA_QQ_SCOPE_DENIED' });
  assert.doesNotMatch(JSON.stringify(state.getUnread(privateScope)), /fixture-private-body/);
});

test('mark read advances monotonically per conversation and audit exposes only the request digest', t => {
  const { state, open } = fixture(t);
  for (const id of ['101', '102', '103']) state.observe(packet(id));
  state.observe(packet('102', { message_type: 'group', group_id: group }));
  const request = 'fixture-sensitive-request-key';
  assert.deepEqual(state.markRead({ ...privateScope, messageId: '102', key: request }),
    { source: 'cetvia-local', applied: true, messageId: '102' });
  assert.deepEqual(ids(state, privateScope), { messages: ['103'], total: 1 });
  assert.deepEqual(ids(state, groupScope), { messages: ['102'], total: 1 });
  state.markRead({ ...privateScope, messageId: '101' });
  assert.deepEqual(ids(open(), privateScope), { messages: ['103'], total: 1 });
  assert.throws(() => state.markRead({ ...groupScope, messageId: '103' }), { code: 'CETVIA_QQ_MESSAGE_NOT_TRACKED' });
  state.audit('send_private_msg', 'unknown', request);

  const hash = createHash('sha256').update(request).digest('hex');
  const logs = state.logs(2);
  assert.deepEqual(logs.map(row => ({ ...row })), [
    { at: logs[0].at, action: 'send_private_msg', outcome: 'unknown', requestHash: hash },
    { at: logs[1].at, action: 'markRead', outcome: 'applied', requestHash: null },
  ]);
  assert.doesNotMatch(JSON.stringify(logs), /fixture-sensitive-request-key|fixture-private-body|9000|9001/);
  assert.deepEqual(open('9010').logs(2), []);
});
