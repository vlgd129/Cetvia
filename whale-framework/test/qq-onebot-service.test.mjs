import assert from 'node:assert/strict';
import test from 'node:test';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { createQqOneBotService } from '../src/channels/qq-onebot-service.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const ACCOUNT = '9000';
const LARGE_QQ_ID = '9007199254740993';
const LARGE_MESSAGE_ID = '-9007199254740993';
const GROUP = { group_id: 456, group_name: 'fixture group', member_count: 2, max_member_count: 200 };
const MEMBER = { group_id: 456, user_id: 123, nickname: 'fixture member', card: 'fixture card', role: 'admin' };
const TEXT = { type: 'text', data: { text: 'fixture message' } };
const groupEvent = (extra = {}) => ({
  message_id: -24, message_type: 'group', group_id: 456, sender: { user_id: 123 },
  time: 100, message: [TEXT], ...extra
});
const privateEvent = (extra = {}) => ({ message_id: -27, user_id: 123, time: 110, message: 'fixture private', ...extra });

async function harness(t, responses, options = {}) {
  const { accountId = ACCOUNT, provider, Client = OneBotClient, expectedSelfId = ACCOUNT } = options;
  const gateway = await oneBotGateway(t, {
    onAction(packet, respond) {
      const response = responses[packet.action];
      if (typeof response === 'function') respond(response(packet.params));
      else if (response !== undefined) respond({ status: 'ok', retcode: 0, data: response });
      else return false;
      return true;
    }
  });
  const client = new Client({
    connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId, readOnly: true, reconnect: false
  });
  t.after(() => client.stop());
  await client.start();
  const service = createQqOneBotService({ client, accountId, provider, timeoutMs: 1000 });
  return { service, gateway, client };
}

test('queries account profile and rosters through explicit authenticated OneBot calls', async t => {
  const { service, gateway } = await harness(t, {
    get_friend_list: [{ user_id: LARGE_QQ_ID, nickname: 'fixture friend', private_note: 'discarded' }],
    get_group_list: [GROUP],
    get_group_info: { ...GROUP, extra: 'discarded' },
    get_group_member_list: [MEMBER, { user_id: LARGE_QQ_ID, nickname: 'fixture guest' }],
    get_group_member_info: MEMBER
  });
  assert.deepEqual(await service.profile(), { accountId: ACCOUNT, nickname: 'fixture' });
  assert.deepEqual(await service.friends(), [{ userId: LARGE_QQ_ID, nickname: 'fixture friend' }]);
  const view = { groupId: '456', name: GROUP.group_name, memberCount: 2, maxMemberCount: 200 };
  assert.deepEqual(await service.groups(), [view]);
  assert.deepEqual(await service.groupInfo({ groupId: '456', noCache: true }), view);
  const member = { groupId: '456', userId: '123', nickname: MEMBER.nickname, card: MEMBER.card, role: 'admin' };
  assert.deepEqual(await service.groupMembers({ groupId: 456 }), [
    member, { groupId: '456', userId: LARGE_QQ_ID, nickname: 'fixture guest' }
  ]);
  assert.deepEqual(await service.groupMember({ groupId: 456, userId: '123' }), member);

  assert.deepEqual(gateway.actions.map(({ action, params }) => [action, params]), [
    ['get_login_info', {}],
    ['get_login_info', {}], ['get_friend_list', {}],
    ['get_login_info', {}], ['get_group_list', {}],
    ['get_login_info', {}], ['get_group_info', { group_id: 456, no_cache: true }],
    ['get_login_info', {}], ['get_group_member_list', { group_id: 456 }],
    ['get_login_info', {}], ['get_group_member_info', { group_id: 456, user_id: 123, no_cache: false }]
  ]);
});

test('reads bounded scoped histories and messages while keeping exact signed IDs and forward resources', async t => {
  const resourceId = 'fixture+/=j1';
  const { service, gateway } = await harness(t, {
    get_group_msg_history: { messages: [groupEvent()] },
    get_friend_msg_history: { messages: [
      privateEvent({ user_id: LARGE_QQ_ID, target_id: LARGE_QQ_ID }),
      privateEvent({ message_id: -26, user_id: 9000, time: 111, message: 'fixture reply' })
    ] },
    get_msg: groupEvent({ message_id: LARGE_MESSAGE_ID }),
    get_forward_msg: { messages: [{ message_id: 17, sender: { user_id: 123, nickname: 'fixture author' }, message: [TEXT] }] }
  }, { provider: 'snowluma' });

  const group = { messageId: '-24', kind: 'group', senderId: '123', groupId: '456', sentAt: 100, message: [TEXT] };
  assert.deepEqual(await service.recentMessages({ kind: 'group', id: '456', limit: 1 }), [group]);
  assert.deepEqual(await service.recentMessages({ kind: 'private', id: LARGE_QQ_ID, limit: 2 }), [
    { messageId: '-27', kind: 'private', senderId: LARGE_QQ_ID, peerId: LARGE_QQ_ID, sentAt: 110, message: 'fixture private' },
    { messageId: '-26', kind: 'private', senderId: ACCOUNT, peerId: LARGE_QQ_ID, sentAt: 111, message: 'fixture reply' }
  ]);
  assert.deepEqual(await service.message({ messageId: LARGE_MESSAGE_ID }), { ...group, messageId: LARGE_MESSAGE_ID });
  assert.deepEqual(await service.forward({ forwardId: resourceId }), {
    forwardId: resourceId, messages: [{ senderId: '123', nickname: 'fixture author', message: [TEXT] }]
  });
  assert.deepEqual(gateway.actions.filter(x => x.action !== 'get_login_info').map(({ action, params }) => [action, params]), [
    ['get_group_msg_history', { group_id: 456, count: 1 }],
    ['get_friend_msg_history', { user_id: LARGE_QQ_ID, count: 2 }],
    ['get_msg', { message_id: LARGE_MESSAGE_ID }],
    ['get_forward_msg', { id: resourceId }]
  ]);
});

test('uses the configured NapCat forward parameter without retrying unsupported actions', async t => {
  const { service, gateway } = await harness(t, {
    get_forward_msg: () => ({ status: 'failed', retcode: 1404, message: 'fixture-private-error' })
  }, { provider: 'napcat' });
  await assert.rejects(service.forward({ forwardId: '00399' }), error =>
    error.code === 'API_REJECTED' && !error.message.includes('fixture-private-error'));
  assert.deepEqual(gateway.actions.map(({ action, params }) => [action, params]), [
    ['get_login_info', {}], ['get_forward_msg', { message_id: '00399' }]
  ]);
});

test('OpenQQ forwarded nodes with an unknown author keep the nickname and content', async t => {
  const data = { messages: [{ user_id: 0, sender: { user_id: '0', nickname: 'fixture author' }, message: [TEXT] }] };
  const { service, gateway } = await harness(t, { get_forward_msg: data }, { provider: 'openqq' });
  assert.deepEqual(await service.forward({ forwardId: '15' }), {
    forwardId: '15', messages: [{ nickname: 'fixture author', message: [TEXT] }]
  });
  assert.deepEqual(gateway.actions.at(-1).params, { id: '15' });
  const ordinary = await harness(t, { get_forward_msg: data });
  await assert.rejects(ordinary.service.forward({ forwardId: '15' }), { code: 'INVALID_QQ_GATEWAY_RESPONSE' });
  const inconsistent = await harness(t, { get_forward_msg: {
    messages: [{ ...data.messages[0], user_id: 123 }]
  } }, { provider: 'openqq' });
  await assert.rejects(inconsistent.service.forward({ forwardId: '15' }), { code: 'QQ_GATEWAY_SCOPE_MISMATCH' });
});

test('rejects lossy inputs before network calls and does not expose generic calls or writable clients', async t => {
  const { service, gateway } = await harness(t, {});
  assert.equal(service.request, undefined);
  assert.equal(service.call, undefined);
  assert.throws(() => createQqOneBotService({
    client: new OneBotClient({ connection: () => ({}), readOnly: false }), accountId: ACCOUNT
  }), { code: 'QQ_READ_ONLY_CLIENT_REQUIRED' });
  await assert.rejects(service.recentMessages({ kind: 'all', id: '456' }), { code: 'INVALID_QQ_CONVERSATION_KIND' });
  await assert.rejects(service.recentMessages({ kind: 'group', id: '456', limit: 101 }), { code: 'INVALID_QQ_HISTORY_LIMIT' });
  await assert.rejects(service.groupInfo({ groupId: '0456' }), { code: 'INVALID_QQ_GROUP_ID' });
  await assert.rejects(service.groupMember({ groupId: '456', userId: 9007199254740992 }), { code: 'INVALID_QQ_USER_ID' });
  await assert.rejects(service.message({ messageId: '-0' }), { code: 'INVALID_QQ_MESSAGE_ID' });
  await assert.rejects(service.forward({ forwardId: 'fixture token' }), { code: 'INVALID_QQ_FORWARD_ID' });
  await assert.rejects(service.profile({ signal: AbortSignal.abort('fixture-private-reason') }), { code: 'ABORTED' });
  assert.equal(gateway.actions.length, 0);
});

test('rejects account and conversation mismatches instead of returning other people’s records', async t => {
  const wrong = await harness(t, { get_friend_list: [] }, { accountId: '9001' });
  await assert.rejects(wrong.service.friends(), { code: 'ACCOUNT_MISMATCH' });
  assert.deepEqual(wrong.gateway.actions.map(({ action }) => action), ['get_login_info']);

  const { service } = await harness(t, {
    get_group_info: { ...GROUP, group_id: 457 },
    get_group_member_list: [{ ...MEMBER, group_id: 457 }],
    get_group_member_info: { ...MEMBER, user_id: 124 },
    get_group_msg_history: { messages: [groupEvent({ group_id: 457 })] },
    get_friend_msg_history: { messages: [privateEvent({ user_id: 124 })] },
    get_msg: groupEvent()
  });
  await assert.rejects(service.groupInfo({ groupId: '456' }), { code: 'QQ_GATEWAY_SCOPE_MISMATCH' });
  await assert.rejects(service.groupMembers({ groupId: '456' }), { code: 'QQ_GATEWAY_SCOPE_MISMATCH' });
  await assert.rejects(service.groupMember({ groupId: '456', userId: '123' }), { code: 'QQ_GATEWAY_SCOPE_MISMATCH' });
  await assert.rejects(service.recentMessages({ kind: 'group', id: '456' }), { code: 'QQ_GATEWAY_SCOPE_MISMATCH' });
  await assert.rejects(service.recentMessages({ kind: 'private', id: '123' }), { code: 'QQ_GATEWAY_SCOPE_MISMATCH' });
  await assert.rejects(service.message({ messageId: '-99' }), { code: 'QQ_GATEWAY_SCOPE_MISMATCH' });
});

test('a reconnect between login and lookup does not move authorized reads onto a different connection', async t => {
  class ReconnectingClient extends OneBotClient {
    async call(action, params, options) {
      const result = await super.call(action, params, options);
      if (action === 'get_login_info') {
        this.stop();
        await this.start();
      }
      return result;
    }
  }
  const { service, gateway } = await harness(t, { get_group_list: [GROUP] }, { Client: ReconnectingClient });
  await assert.rejects(service.groups(), { code: 'CONNECTION_CHANGED' });
  assert.equal(gateway.upgrades.length, 2);
  assert.deepEqual(gateway.actions.map(packet => packet.action), ['get_login_info']);
});


test('file link resolves a scoped OneBot message attachment and forwards only verified references', async t => {
  const file = { type: 'file', data: { file_id: '/fixture-group-id', file_hash: 'test-hash', url: 'file:///fake' } };
  const privateFile = { type: 'file', data: { id: 'fixture+private=', file_hash: 'private-hash' } };
  const { service, gateway } = await harness(t, {
    get_msg(params) {
      return { status: 'ok', retcode: 0, data: params.message_id === -24
        ? groupEvent({ message: [TEXT, file] })
        : privateEvent({ message_type: 'private', message: [privateFile] }) };
    },
    get_group_file_url: { url: 'https://files.example.invalid/test?token=fixture', path: 'D:\\file' },
    get_private_file_url: { url: 'http://files.example.invalid/test' }
  }, { provider: 'neronet' });

  assert.deepEqual(await service.fileLink({ kind: 'group', id: 456, messageId: -24 }),
    { url: 'https://files.example.invalid/test?token=fixture' });
  assert.deepEqual(await service.fileLink({ kind: 'private', id: 123, messageId: -27 }),
    { url: 'http://files.example.invalid/test' });
  await assert.rejects(service.fileLink({ kind: 'group', id: 457, messageId: -24 }), { code: 'QQ_GATEWAY_SCOPE_MISMATCH' });
  await assert.rejects(service.fileLink({ kind: 'group', id: 456, messageId: -24, index: 1 }), { code: 'QQ_FILE_NOT_FOUND' });
  assert.deepEqual(gateway.actions.filter(x => x.action.endsWith('_file_url')).map(({ action, params }) => [action, params]), [
    ['get_group_file_url', { group_id: 456, file_id: '/fixture-group-id' }],
    ['get_private_file_url', { user_id: 123, file_id: 'fixture+private=', file_hash: 'private-hash' }]
  ]);
});

test('file link refuses local file URLs, message paths and unverified providers', async t => {
  const { service, gateway } = await harness(t, {
    get_msg(params) {
      return { status: 'ok', retcode: 0, data: groupEvent({ message_id: params.message_id,
        message: [{ type: 'file', data: { file_id: params.message_id === -24 ? 'identifier' : 'D:\\outside.txt' } }] }) };
    },
    get_group_file_url: { url: 'file:///D:/outside.txt' }
  }, { provider: 'snowluma' });
  await assert.rejects(service.fileLink({ kind: 'group', id: 456, messageId: -24 }), { code: 'INVALID_QQ_GATEWAY_RESPONSE' });
  await assert.rejects(service.fileLink({ kind: 'group', id: 456, messageId: -25 }), { code: 'INVALID_QQ_GATEWAY_RESPONSE' });
  assert.equal(gateway.actions.filter(x => x.action === 'get_group_file_url').length, 1);
  const unsupported = createQqOneBotService({ provider: 'fixture', client: new OneBotClient({
    connection: () => ({ url: gateway.url }), readOnly: true
  }), accountId: ACCOUNT });
  await assert.rejects(unsupported.fileLink({ kind: 'group', id: 456, messageId: -24 }), { code: 'QQ_ACTION_NOT_AVAILABLE' });
});

