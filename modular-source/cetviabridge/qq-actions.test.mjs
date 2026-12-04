import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizeOneBotSend } from '../../whale-framework/src/channels/onebot-delivery.mjs';
import { createQqActions, qqActionDefinitions } from './qq-actions.mjs';

const owner = 9001;
const bot = 9002;
const other = 9003;
const group = 8001;
const otherGroup = 8002;
const privateScope = { kind: 'private', id: String(owner) };
const groupScope = { kind: 'group', id: String(group) };
const requestId = 'fixture-request';

function message(message_id, extra = {}) {
  return { message_id, message_type: 'private', self_id: bot, user_id: owner, target_id: bot,
    message: [{ type: 'text', data: { text: 'fixture' } }], ...extra };
}

function fixture({ provider, reply, getAsset, readState, importSticker, botRole = 'owner', dispatch = true, receipt } = {}) {
  const queries = [];
  const writes = [];
  const client = {
    connectionGeneration: 1,
    async request(action, params, options) {
      queries.push({ action, params, options });
      assert.equal(options.connectionGeneration, this.connectionGeneration);
      const response = reply?.(action, params, this);
      const data = response === undefined ? {
        get_login_info: { user_id: bot },
        get_friend_list: [{ user_id: owner, nickname: 'owner' }, { user_id: other, nickname: 'other', email: 'hidden' }],
        get_group_list: [{ group_id: group, group_name: 'fixture group' }, { group_id: otherGroup, group_name: 'restricted group' }],
        get_group_info: { group_id: group, group_name: 'fixture group' },
        get_group_member_list: [{ user_id: bot, group_id: group, role: botRole, last_sent_time: 1 },
          { user_id: other, group_id: group, role: 'member', last_sent_time: 5 }],
        get_group_member_info: { user_id: params.user_id, group_id: params.group_id, role: params.user_id === bot ? botRole : 'member' },
        get_friend_msg_history: { messages: [message(101)] },
        get_group_msg_history: { messages: [message(103, { message_type: 'group', group_id: group })] },
        get_msg: params.message_id === 101 ? message(101, { message: [{ type: 'forward', data: { id: 'forward-fixture' } }] })
          : params.message_id === 102 ? message(102, { user_id: bot, target_id: owner })
            : message(103, { message_type: 'group', group_id: group }),
        get_forward_msg: { messages: [{ user_id: owner, sender: { nickname: 'owner' }, message: [
          { type: 'record', data: { file: 'private-path', url: 'https://private.invalid/5678' } },
        ] }] },
      }[action] : await response;
      if (data === undefined) assert.fail(`Unexpected ${action}`);
      return { status: 'ok', retcode: 0, data };
    },
  };
  const actions = createQqActions({ client, accountId: bot, provider, privateTargets: [owner, bot], groupTargets: [group, otherGroup],
    groupAdminTargets: [group], readState, resolveMedia: getAsset, importSticker, dispatchWrite: dispatch ? async request => {
      assert.equal(request.generation, client.connectionGeneration);
      const normalized = normalizeOneBotSend(request.action, request.params);
      writes.push({ ...request, ...normalized });
      return receipt ?? { status: 'confirmed' };
    } : undefined });
  return { actions, client, queries, writes };
}

test('declarative actions are explicit and unauthorized scopes never reach a provider', async () => {
  const f = fixture();
  assert.equal(qqActionDefinitions.sendGroup.mutates, true);
  assert.deepEqual(qqActionDefinitions.getHistory.inputSchema.required, ['kind', 'id']);
  assert.equal(qqActionDefinitions.getHistory.inputSchema.additionalProperties, false);
  await assert.rejects(f.actions.run('get_cookies'), { code: 'CETVIA_QQ_ACTION_UNAVAILABLE' });
  await assert.rejects(f.actions.run('toString'), { code: 'CETVIA_QQ_ACTION_UNAVAILABLE' });
  await assert.rejects(f.actions.run('sendPrivate', { requestId, userId: bot, segments: [] }), { code: 'CETVIA_QQ_SCOPE_DENIED' });
  await assert.rejects(f.actions.run('getHistory', { kind: 'private', id: other }), { code: 'CETVIA_QQ_SCOPE_DENIED' });
  await assert.rejects(f.actions.run('getMember', { groupId: 9998, userId: owner }), { code: 'CETVIA_QQ_SCOPE_DENIED' });
  await assert.rejects(f.actions.run('kickMember', { requestId, groupId: otherGroup, userId: owner }), { code: 'CETVIA_QQ_SCOPE_DENIED' });
  await assert.rejects(f.actions.run('sendGroup', { groupId: group, segments: [] }), { code: 'CETVIA_QQ_INVALID_ACTION_INPUT' });
  assert.deepEqual(f.queries, []);
  assert.deepEqual(f.writes, []);
});

test('scoped friends, groups, activity, records and details return explicit fields', async () => {
  const f = fixture();
  assert.deepEqual(await f.actions.run('getFriends'), [{ userId: String(owner), nickname: 'owner', remark: '' }]);
  assert.deepEqual((await f.actions.run('getGroups')).map(row => row.groupId), [String(group), String(otherGroup)]);
  assert.equal((await f.actions.run('getGroup', { groupId: group })).name, 'fixture group');
  assert.equal((await f.actions.run('getMember', { groupId: group, userId: other })).role, 'member');
  assert.equal((await f.actions.run('getMembers', { groupId: group })).length, 2);
  const activity = await f.actions.run('getGroupActivity', { groupId: group });
  assert.equal(activity.source, 'onebot-member-last-sent');
  assert.deepEqual(activity.members.map(row => row.userId), [String(other), String(bot)]);
  assert.equal((await f.actions.run('getHistory', privateScope))[0].messageId, '101');
  assert.equal((await f.actions.run('getHistory', groupScope))[0].kind, 'group');
  assert.deepEqual((await f.actions.run('getDetail', { ...privateScope, messageId: '101' })).segments, [{ type: 'forward' }]);
  await assert.rejects(f.actions.run('getDetail', { ...groupScope, messageId: '101' }), { code: 'CETVIA_QQ_SCOPE_MISMATCH' });
  assert.equal(f.queries.filter(row => row.action === 'get_login_info').length, 10);
});

test('send accepts only bounded segments, verified quotes, verified member mentions and library media', async () => {
  const media = [];
  const f = fixture({ getAsset: async input => { media.push(input); return {
    bytes: Buffer.from([1, 2, 3]), mime: input.kind === 'voice' ? 'audio/ogg' : 'image/png',
  }; } });
  await f.actions.run('sendGroup', { requestId, groupId: group, segments: [
    { type: 'text', text: 'hi [CQ:unsafe]' }, { type: 'reply', messageId: '103' }, { type: 'at', userId: other },
    { type: 'face', id: '42' }, { type: 'image', id: 'library-picture' }, { type: 'sticker', id: 'library-sticker' },
    { type: 'voice', id: 'library-voice' },
  ] });
  assert.deepEqual(media, [{ kind: 'image', id: 'library-picture' }, { kind: 'sticker', id: 'library-sticker' },
    { kind: 'voice', id: 'library-voice' }]);
  assert.deepEqual(f.writes[0], { action: 'send_group_msg', key: 'cetvia-qq:' + requestId, generation: 1, signal: undefined,
    params: { group_id: group, message: [{ type: 'text', data: { text: 'hi [CQ:unsafe]' } }, { type: 'reply', data: { id: '103' } },
      { type: 'at', data: { qq: String(other) } }, { type: 'face', data: { id: '42' } },
      { type: 'image', data: { file: 'base64://AQID' } }, { type: 'image', data: { file: 'base64://AQID' } },
      { type: 'record', data: { file: 'base64://AQID' } }] } });
  const inputs = [
    { type: 'image', id: 'D:\\secrets\\file.png' }, { type: 'image', id: 'https://invalid/path' },
    { type: 'sticker', id: 'valid', url: 'https://invalid' }, { type: 'file', id: 'valid' },
    { type: 'at', userId: 'all' }, { type: 'text', text: 'x'.repeat(2001) },
  ];
  for (const item of inputs) {
    await assert.rejects(f.actions.run('sendGroup', { requestId, groupId: group, segments: [item] }), { code: 'CETVIA_QQ_INVALID_ACTION_INPUT' });
  }
  await assert.rejects(f.actions.run('sendGroup', { requestId, groupId: group, segments: [{ type: 'reply', messageId: '101' }] }),
    { code: 'CETVIA_QQ_SCOPE_MISMATCH' });
  await assert.rejects(f.actions.run('sendPrivate', { requestId, userId: owner, segments: [{ type: 'at', userId: other }] }),
    { code: 'CETVIA_QQ_INVALID_ACTION_INPUT' });
  assert.equal(media.length, 3);
  assert.equal(f.writes.length, 1);
});

test('large images and stickers enforce the aggregate and per-kind media limits', async () => {
  const f = fixture({ getAsset: async () => ({ bytes: Buffer.alloc(2 * 1024 * 1024), mime: 'image/png' }) });
  const send = items => f.actions.run('sendPrivate', { requestId, userId: owner, segments: items });
  const image = { type: 'image', id: 'fixture-image' };
  await send([image]);
  assert.equal(f.writes.length, 1);
  await assert.rejects(send(Array(6).fill(image)), { code: 'CETVIA_QQ_MEDIA_TOO_LARGE' });
  await assert.rejects(send([{ type: 'sticker', id: 'fixture-sticker' }]), { code: 'CETVIA_QQ_MEDIA_TOO_LARGE' });
  assert.equal(f.writes.length, 1);
});

test('a sticker can be selected using only a library note or only a library id', async () => {
  const selections = [];
  const f = fixture({ getAsset: async input => {
    selections.push(input);
    return { bytes: Buffer.from([1, 2, 3]), mime: 'image/gif' };
  } });
  const send = item => f.actions.run('sendPrivate', { requestId, userId: owner, segments: [item] });
  await send({ type: 'sticker', note: ' 动图测试 ' });
  await assert.rejects(send({ type: 'sticker', id: 'one', note: 'two' }), { code: 'CETVIA_QQ_INVALID_ACTION_INPUT' });
  await assert.rejects(send({ type: 'image', note: 'only stickers' }), { code: 'CETVIA_QQ_INVALID_ACTION_INPUT' });
  assert.deepEqual(selections, [{ kind: 'sticker', note: '动图测试' }]);
});

test('reads inline images from scoped messages and collects only verified image bytes', async () => {
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 42]);
  const file = 'base64://' + png.toString('base64');
  const imported = [];
  const f = fixture({ importSticker: input => { imported.push(input); return { id: 'local-sticker' }; },
    reply: action => action === 'get_msg' ? message(101, { message: [{ type: 'image', data: { file } },
      { type: 'image', data: { file: 'https://example.invalid/unsafe' } }] }) : undefined });
  const input = { ...privateScope, messageId: '101' };
  assert.deepEqual(await f.actions.run('getImageBytes', input), { mime: 'image/png', base64: png.toString('base64') });
  assert.deepEqual(await f.actions.run('collectSticker', { ...input, requestId, name: 'Test sticker' }), { id: 'local-sticker' });
  assert.deepEqual(imported, [{ name: 'Test sticker', note: 'Test sticker', bytes: png, mime: 'image/png' }]);
  await assert.rejects(f.actions.run('getImageBytes', { ...input, index: 1 }), { code: 'CETVIA_QQ_IMAGE_BYTES_UNAVAILABLE' });
  await assert.rejects(f.actions.run('collectSticker', { ...input, requestId, name: 'D:\\file.png' }),
    { code: 'CETVIA_QQ_INVALID_ACTION_INPUT' });
  await assert.rejects(f.actions.run('getImageBytes', { ...groupScope, messageId: '101' }), { code: 'CETVIA_QQ_SCOPE_MISMATCH' });
  assert.equal(f.writes.length, 0);
});

test('an image receipt proves only matching readback and never causes a follow-up write', async () => {
  const input = { requestId, userId: owner, segments: [{ type: 'image', id: 'fixture-image' }] };
  const getAsset = async () => ({ bytes: Buffer.from([1, 2, 3]), mime: 'image/png' });
  const received = message(102, { user_id: bot, target_id: owner, message: [{ type: 'image', data: { file_id: 'opaque' } }] });
  const receipt = { status: 'confirmed', messageId: '102' };
  const confirmed = fixture({ getAsset, receipt, reply: action => action === 'get_msg' ? received : undefined });
  assert.deepEqual(await confirmed.actions.run('sendPrivate', input), { ...receipt, serverConfirmed: true });
  assert.equal(confirmed.writes.length, 1);
  const noMatchingScope = fixture({ getAsset, receipt, reply: action => action === 'get_msg' ? { ...received, target_id: other } : undefined });
  assert.deepEqual(await noMatchingScope.actions.run('sendPrivate', input), { ...receipt, serverConfirmed: false });
  assert.equal(noMatchingScope.writes.length, 1);
  const unknown = fixture({ getAsset, receipt: { status: 'unknown' } });
  assert.deepEqual(await unknown.actions.run('sendPrivate', input), { status: 'unknown', serverConfirmed: false });
  assert.equal(unknown.queries.some(row => row.action === 'get_msg'), false);
  assert.equal(unknown.writes.length, 1);
});

test('mixed image receipt requires matching text and accepts split text segments and reply metadata', async () => {
  const input = { requestId, userId: owner, segments: [{ type: 'text', text: '测试文字' }, { type: 'image', id: 'fixture-image' }] };
  const getAsset = async () => ({ bytes: Buffer.from([1, 2, 3]), mime: 'image/png' });
  const receipt = { status: 'confirmed', messageId: '102' };
  const getFixture = suffix => fixture({ getAsset, receipt, reply: action => action === 'get_msg' ? message(102, {
    user_id: bot, target_id: owner, message: [{ type: 'reply', data: { id: '101' } }, { type: 'text', data: { text: '测试' } },
      { type: 'text', data: { text: suffix } }, { type: 'image', data: { file_id: 'opaque' } }],
  }) : undefined });
  const confirmed = getFixture('文字');
  assert.deepEqual(await confirmed.actions.run('sendPrivate', input), { ...receipt, serverConfirmed: true });
  const changed = getFixture('不同');
  assert.deepEqual(await changed.actions.run('sendPrivate', input), { ...receipt, serverConfirmed: false });
  assert.equal(confirmed.writes.length, 1);
  assert.equal(changed.writes.length, 1);
});

test('merged forwards require a scoped source message and hide remote media references', async () => {
  const f = fixture({ provider: 'napcat' });
  const content = await f.actions.run('getForward', { ...privateScope, messageId: '101' });
  assert.deepEqual(f.queries.at(-1).params, { message_id: 'forward-fixture' });
  assert.deepEqual(content[0].segments, [{ type: 'record' }]);
  await assert.rejects(f.actions.run('getForward', { ...privateScope, messageId: '102' }), { code: 'CETVIA_QQ_FORWARD_UNAVAILABLE' });
  await f.actions.run('sendForward', { requestId, ...groupScope, messages: [{ ...privateScope, messageId: '101' }] });
  assert.deepEqual(f.writes[0].params.messages, [{ type: 'node', data: { id: '101' } }]);
  await assert.rejects(f.actions.run('sendForward', { requestId, ...groupScope, messages: [{ ...groupScope, messageId: '101' }] }),
    { code: 'CETVIA_QQ_SCOPE_MISMATCH' });
  assert.equal(f.writes.length, 1);
});

test('revoke, pokes, reactions and moderation bind identity, message and live group roles', async () => {
  const f = fixture();
  await assert.rejects(f.actions.run('revoke', { requestId, ...privateScope, messageId: '101' }), { code: 'CETVIA_QQ_ROLE_DENIED' });
  await f.actions.run('revoke', { requestId, ...privateScope, messageId: '102' });
  await f.actions.run('poke', { requestId, userId: owner });
  await f.actions.run('poke', { requestId, groupId: group, userId: other });
  await f.actions.run('addReaction', { requestId, groupId: group, messageId: '103', emojiId: '66' });
  await f.actions.run('removeReaction', { requestId, groupId: group, messageId: '103', emojiId: '66' });
  await f.actions.run('setGroupBan', { requestId, groupId: group, userId: other, duration: 30 });
  await f.actions.run('setGroupAdmin', { requestId, groupId: group, userId: other, enabled: true });
  assert.deepEqual(f.writes.map(row => row.action), ['delete_msg', 'friend_poke', 'group_poke', 'set_msg_emoji_like',
    'set_msg_emoji_like', 'set_group_ban', 'set_group_admin']);
  assert.deepEqual(f.writes.slice(3, 5).map(row => row.params.set), [true, false]);
  await assert.rejects(f.actions.run('setGroupBan', { requestId, groupId: group, userId: bot, duration: 30 }), { code: 'CETVIA_QQ_ROLE_DENIED' });
  const admin = fixture({ botRole: 'admin' });
  await assert.rejects(admin.actions.run('setGroupAdmin', { requestId, groupId: group, userId: other, enabled: true }),
    { code: 'CETVIA_QQ_ROLE_DENIED' });
  assert.deepEqual(admin.writes, []);
});

test('generation change, account mismatch and disabled writes never fall back to a different connection', async () => {
  const send = { requestId, userId: owner, segments: [{ type: 'text', text: 'hello' }] };
  const unverified = fixture({ reply: action => action === 'get_login_info' ? { user_id: other } : undefined });
  await assert.rejects(unverified.actions.run('sendPrivate', send), { code: 'CETVIA_QQ_ACCOUNT_MISMATCH' });
  assert.deepEqual(unverified.writes, []);
  const changed = fixture({ getAsset: async () => {
    changed.client.connectionGeneration += 1;
    return { bytes: new Uint8Array([123]), mime: 'image/png' };
  } });
  await assert.rejects(changed.actions.run('sendPrivate', { ...send, segments: [{ type: 'image', id: 'fixture' }] }), { code: 'CETVIA_QQ_UNAVAILABLE' });
  assert.deepEqual(changed.writes, []);
  const disabled = fixture({ dispatch: false });
  await assert.rejects(disabled.actions.run('sendPrivate', send), { code: 'CETVIA_QQ_WRITES_DISABLED' });
  assert.deepEqual(disabled.queries, []);
});

test('local unread is separate from provider delivery and unavailable platform features are reported', async () => {
  const seen = [];
  const f = fixture({ readState: {
    async getUnread(scope) { seen.push(scope); return { count: 1 }; },
    async markRead(input) { seen.push(input); return { local: true }; },
  } });
  assert.deepEqual(await f.actions.run('getUnread', privateScope), { count: 1 });
  assert.deepEqual(await f.actions.run('markRead', { ...privateScope, requestId, messageId: '101' }), { local: true });
  assert.deepEqual(seen, [{ accountId: String(bot), ...privateScope, signal: undefined },
    { accountId: String(bot), ...privateScope, signal: undefined, key: 'cetvia-qq:' + requestId, messageId: '101' }]);
  assert.deepEqual(f.writes, []);
  const capabilities = await f.actions.run('getCapabilities');
  assert.equal(capabilities.localUnread, true);
  assert.equal(capabilities.momentsPublish, false);
  assert.equal(capabilities.profileStatus, false);
  const noUnread = fixture();
  await assert.rejects(noUnread.actions.run('getUnread', privateScope), { code: 'CETVIA_QQ_LOCAL_READ_STATE_UNAVAILABLE' });
});
