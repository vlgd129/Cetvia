import { OneBotClient, OneBotClientError } from './onebot-client.mjs';

const QQ_ID = /^[1-9][0-9]{0,31}$/;
const MESSAGE_ID = /^-?[1-9][0-9]{0,31}$/;
const FORWARD_ID = /^[^\s\u0000-\u001f\u007f]{1,1024}$/u;
const CONVERSATION_KINDS = new Set(['private', 'group']);
const FILE_LINK_PROVIDERS = new Set(['snowluma', 'neronet']);
const FILE_REFERENCE = /^[A-Za-z0-9_.+/=@-]{1,512}$/u;
const FILE_HASH = /^[A-Za-z0-9_.+/=@-]{0,512}$/u;

function fail(code) {
  throw new OneBotClientError(code);
}

function exactId(value, pattern = QQ_ID) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && pattern.test(value) ? value : undefined;
}

function wireId(id) {
  const numeric = Number(id);
  return Number.isSafeInteger(numeric) ? numeric : id;
}

function checkedId(value, code, pattern) {
  const id = exactId(value, pattern);
  if (id === undefined) fail(code);
  return id;
}

function string(value) {
  return typeof value === 'string' ? value : undefined;
}

function count(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function fields(values) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function rows(value, normalize) {
  if (!Array.isArray(value)) fail('INVALID_QQ_GATEWAY_RESPONSE');
  return value.map(normalize);
}

function friendView(row) {
  const userId = checkedId(row?.user_id, 'INVALID_QQ_GATEWAY_RESPONSE');
  return fields({ userId, nickname: string(row.nickname), remark: string(row.remark) });
}

function groupView(row) {
  const groupId = checkedId(row?.group_id, 'INVALID_QQ_GATEWAY_RESPONSE');
  return fields({
    groupId, name: string(row.group_name), memberCount: count(row.member_count), maxMemberCount: count(row.max_member_count)
  });
}

function memberView(row, groupId) {
  const userId = checkedId(row?.user_id, 'INVALID_QQ_GATEWAY_RESPONSE');
  if (row.group_id != null && exactId(row.group_id) !== groupId) fail('QQ_GATEWAY_SCOPE_MISMATCH');
  return fields({
    groupId, userId, nickname: string(row.nickname), card: string(row.card),
    role: ['owner', 'admin', 'member'].includes(row.role) ? row.role : undefined
  });
}

function messageBody(row) {
  if (Array.isArray(row?.message)) {
    return row.message.map(segment => {
      if (!object(segment) || typeof segment.type !== 'string' || !segment.type || !object(segment.data)) {
        fail('INVALID_QQ_GATEWAY_RESPONSE');
      }
      return { type: segment.type, data: segment.data };
    });
  }
  const text = string(row?.message) ?? string(row?.raw_message);
  if (text !== undefined) return text;
  fail('INVALID_QQ_GATEWAY_RESPONSE');
}

function messageView(row, { account, kind, conversationId, requestedMessageId } = {}) {
  const messageId = checkedId(row?.message_id, 'INVALID_QQ_GATEWAY_RESPONSE', MESSAGE_ID);
  const senderId = checkedId(row.user_id ?? row.sender?.user_id, 'INVALID_QQ_GATEWAY_RESPONSE');
  const messageKind = row.message_type ?? kind;
  if (!CONVERSATION_KINDS.has(messageKind)) fail('INVALID_QQ_GATEWAY_RESPONSE');
  if ((kind !== undefined && messageKind !== kind) ||
      (requestedMessageId !== undefined && messageId !== requestedMessageId) ||
      (row.self_id != null && exactId(row.self_id) !== account) ||
      (row.sender?.user_id != null && exactId(row.sender.user_id) !== senderId) ||
      (row.post_type === 'message_sent' && senderId !== account)) fail('QQ_GATEWAY_SCOPE_MISMATCH');

  let groupId;
  let peerId;
  if (messageKind === 'group') {
    groupId = checkedId(row.group_id, 'INVALID_QQ_GATEWAY_RESPONSE');
    if (conversationId !== undefined && groupId !== conversationId) fail('QQ_GATEWAY_SCOPE_MISMATCH');
  } else {
    if (row.group_id != null || row.sub_type === 'group') fail('QQ_GATEWAY_SCOPE_MISMATCH');
    const target = row.target_id == null ? undefined : checkedId(row.target_id, 'INVALID_QQ_GATEWAY_RESPONSE');
    peerId = senderId === account ? target ?? conversationId : senderId;
    // OneBot gateways use either the receiver or the conversation peer in the
    // optional target_id field of an inbound private message.
    if ((conversationId !== undefined && peerId !== conversationId) ||
        (senderId !== account && target !== undefined && target !== account && target !== peerId)) {
      fail('QQ_GATEWAY_SCOPE_MISMATCH');
    }
  }

  return fields({
    messageId, kind: messageKind, senderId, groupId, peerId,
    sentAt: count(row.time), message: messageBody(row)
  });
}

function downloadLink(result) {
  const raw = result?.url;
  if (typeof raw !== 'string' || raw.length > 4096 || /[\s\\\u0000-\u001f\u007f]/u.test(raw)) {
    fail('INVALID_QQ_GATEWAY_RESPONSE');
  }
  let url;
  try { url = new URL(raw); } catch { fail('INVALID_QQ_GATEWAY_RESPONSE'); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.hash) {
    fail('INVALID_QQ_GATEWAY_RESPONSE');
  }
  return url.href;
}

function forwardView(row, allowUnknownSender) {
  const unknownSender = value => allowUnknownSender && (value === 0 || value === '0');
  const sourceId = row?.user_id ?? row?.sender?.user_id;
  const senderId = sourceId == null || unknownSender(sourceId) ? undefined
    : checkedId(sourceId, 'INVALID_QQ_GATEWAY_RESPONSE');
  const nestedId = row?.sender?.user_id;
  if (nestedId != null && (unknownSender(nestedId) ? undefined : exactId(nestedId)) !== senderId) {
    fail('QQ_GATEWAY_SCOPE_MISMATCH');
  }
  return fields({
    senderId, nickname: string(row?.sender?.nickname), sentAt: count(row?.time), message: messageBody(row)
  });
}

// The caller owns the client lifecycle and the authorization of the local
// interface using this service. This layer issues only named read operations.
export function createQqOneBotService({ client, accountId, provider = 'onebot', timeoutMs,
  forwardIdParam = provider === 'napcat' ? 'message_id' : 'id' } = {}) {
  if (!(client instanceof OneBotClient) || client.readOnly !== true) fail('QQ_READ_ONLY_CLIENT_REQUIRED');
  const account = checkedId(accountId, 'INVALID_QQ_ACCOUNT_ID');
  if (typeof provider !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(provider)
      || !['id', 'message_id'].includes(forwardIdParam)
      || (timeoutMs !== undefined && (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000))) {
    fail('INVALID_QQ_GATEWAY_OPTIONS');
  }

  async function verifiedOptions(signal) {
    if (signal !== undefined && !(signal instanceof AbortSignal)) fail('INVALID_QQ_QUERY_SIGNAL');
    const connectionGeneration = client.connectionGeneration;
    if (connectionGeneration === null) fail('NOT_CONNECTED');
    const options = { connectionGeneration, signal, timeoutMs };
    const login = await client.call('get_login_info', {}, options);
    if (exactId(login?.user_id) !== account) fail('ACCOUNT_MISMATCH');
    return { login, options };
  }

  async function query(signal, action, params = {}) {
    const { login, options } = await verifiedOptions(signal);
    return action === undefined ? login : client.call(action, params, options);
  }

  return Object.freeze({
    async profile({ signal } = {}) {
      const login = await query(signal);
      return fields({ accountId: account, nickname: string(login.nickname) });
    },
    async friends({ signal } = {}) {
      return rows(await query(signal, 'get_friend_list'), friendView);
    },
    async groups({ signal } = {}) {
      return rows(await query(signal, 'get_group_list'), groupView);
    },
    async groupInfo({ groupId, noCache = false, signal } = {}) {
      const id = checkedId(groupId, 'INVALID_QQ_GROUP_ID');
      if (typeof noCache !== 'boolean') fail('INVALID_QQ_QUERY_OPTIONS');
      const result = groupView(await query(signal, 'get_group_info', { group_id: wireId(id), no_cache: noCache }));
      if (result.groupId !== id) fail('QQ_GATEWAY_SCOPE_MISMATCH');
      return result;
    },
    async groupMembers({ groupId, signal } = {}) {
      const id = checkedId(groupId, 'INVALID_QQ_GROUP_ID');
      return rows(await query(signal, 'get_group_member_list', { group_id: wireId(id) }), row => memberView(row, id));
    },
    async groupMember({ groupId, userId, noCache = false, signal } = {}) {
      const group = checkedId(groupId, 'INVALID_QQ_GROUP_ID');
      const user = checkedId(userId, 'INVALID_QQ_USER_ID');
      if (typeof noCache !== 'boolean') fail('INVALID_QQ_QUERY_OPTIONS');
      const result = await query(signal, 'get_group_member_info', {
        group_id: wireId(group), user_id: wireId(user), no_cache: noCache
      });
      if (exactId(result?.group_id) !== group || exactId(result?.user_id) !== user) fail('QQ_GATEWAY_SCOPE_MISMATCH');
      return memberView(result, group);
    },
    async recentMessages({ kind, id, limit = 20, signal } = {}) {
      if (!CONVERSATION_KINDS.has(kind)) fail('INVALID_QQ_CONVERSATION_KIND');
      const conversationId = checkedId(id, kind === 'group' ? 'INVALID_QQ_GROUP_ID' : 'INVALID_QQ_USER_ID');
      if (kind === 'private' && conversationId === account) fail('INVALID_QQ_USER_ID');
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('INVALID_QQ_HISTORY_LIMIT');
      const result = kind === 'group'
        ? await query(signal, 'get_group_msg_history', { group_id: wireId(conversationId), count: limit })
        : await query(signal, 'get_friend_msg_history', { user_id: wireId(conversationId), count: limit });
      const items = Array.isArray(result) ? result : result?.messages;
      if (!Array.isArray(items) || items.length > limit) fail('INVALID_QQ_GATEWAY_RESPONSE');
      return items.map(row => messageView(row, { account, kind, conversationId }));
    },
    async message({ messageId, signal } = {}) {
      const id = checkedId(messageId, 'INVALID_QQ_MESSAGE_ID', MESSAGE_ID);
      const result = await query(signal, 'get_msg', { message_id: wireId(id) });
      return messageView(result, { account, requestedMessageId: id });
    },
    async fileLink({ kind, id, messageId, index = 0, signal } = {}) {
      if (!FILE_LINK_PROVIDERS.has(provider)) fail('QQ_ACTION_NOT_AVAILABLE');
      if (!CONVERSATION_KINDS.has(kind)) fail('INVALID_QQ_CONVERSATION_KIND');
      const group = kind === 'group';
      const scope = checkedId(id, group ? 'INVALID_QQ_GROUP_ID' : 'INVALID_QQ_USER_ID');
      const message = checkedId(messageId, 'INVALID_QQ_MESSAGE_ID', MESSAGE_ID);
      if (!group && scope === account) fail('INVALID_QQ_USER_ID');
      if (!Number.isSafeInteger(index) || index < 0 || index > 99) fail('INVALID_QQ_FILE_INDEX');

      const { options } = await verifiedOptions(signal);
      const row = await client.call('get_msg', { message_id: wireId(message) }, options);
      const view = messageView(row, { account, kind, requestedMessageId: message });
      if ((group ? view.groupId : view.peerId) !== scope) fail('QQ_GATEWAY_SCOPE_MISMATCH');
      const files = Array.isArray(view.message) ? view.message.filter(segment => segment.type === 'file') : [];
      const data = files[index]?.data;
      if (!data) fail('QQ_FILE_NOT_FOUND');
      const fileId = data.file_id ?? data.id;
      const fileHash = data.file_hash ?? '';
      if (typeof fileId !== 'string' || !FILE_REFERENCE.test(fileId) || fileId.startsWith('//') || fileId.includes('..') ||
          (!group && (typeof fileHash !== 'string' || !FILE_HASH.test(fileHash)))) fail('INVALID_QQ_GATEWAY_RESPONSE');

      const action = group ? 'get_group_file_url' : 'get_private_file_url';
      const params = group ? { group_id: wireId(scope), file_id: fileId }
        : { user_id: wireId(scope), file_id: fileId, file_hash: fileHash };
      const result = await client.call(action, params, options);
      return { url: downloadLink(result) };
    },
    async forward({ forwardId, signal } = {}) {
      if (typeof forwardId !== 'string' || !FORWARD_ID.test(forwardId)) fail('INVALID_QQ_FORWARD_ID');
      const result = await query(signal, 'get_forward_msg', { [forwardIdParam]: forwardId });
      return { forwardId, messages: rows(Array.isArray(result) ? result : result?.messages,
        row => forwardView(row, provider === 'openqq')) };
    }
  });
}
