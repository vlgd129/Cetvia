import { OneBotClientError } from './onebot-client.mjs';
import { acceptsOneBotInteractionReceipt, isOneBotInteraction, normalizeOneBotInteraction, prepareOneBotInteraction } from './onebot-interactions.mjs';

const SEND_ACTIONS = new Map([
  ['send_private_msg', { target: 'user_id', forward: false }],
  ['send_group_msg', { target: 'group_id', forward: false }],
  ['send_private_forward_msg', { target: 'user_id', forward: true }],
  ['send_group_forward_msg', { target: 'group_id', forward: true }]
]);
const MAX_REQUEST_BYTES = 4 * 1024 * 1024;
export const CETVIA_MEDIA_WIRE_BYTES = 14 * 1024 * 1024;
const QQ_ID = /^[1-9][0-9]{0,31}$/;
const MESSAGE_ID = /^-?[1-9][0-9]{0,31}$/;
const FACE_ID = /^(0|[1-9][0-9]{0,8})$/;
const INLINE_MEDIA = /^base64:\/\/[A-Za-z0-9+/]+={0,2}$/;
const MEDIA_SEGMENTS = new Set(['image', 'record', 'video', 'file']);

export function isOneBotSendAction(action) {
  return action === 'send_msg' || action === 'send_custom_face' || SEND_ACTIONS.has(action) || isOneBotInteraction(action);
}

function invalid(code = 'INVALID_SEND_PARAMS') {
  throw new OneBotClientError(code);
}

function isId(value, pattern) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && pattern.test(String(value));
  return typeof value === 'string' && pattern.test(value);
}

function objectWithKeys(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(key => keys.includes(key));
}

function mediaSource(file, maxBytes) {
  // Only inline bytes reach the provider. File paths and remote URLs are
  // deliberately excluded from this send boundary.
  return typeof file === 'string' && file.length <= maxBytes && (file.length - 9) % 4 === 0 &&
    INLINE_MEDIA.test(file);
}

function mediaName(name) {
  return typeof name === 'string' && name.length > 0 && name.length <= 255 && name.trim() === name &&
    !/[<>:"/\\|?*\u0000-\u001f\u007f]/u.test(name) && !name.endsWith('.');
}

function messageSegment(segment, allowMention, maxBytes) {
  if (!objectWithKeys(segment, ['type', 'data'])) invalid();
  const { type, data } = segment;
  if (type === 'text' && objectWithKeys(data, ['text']) && typeof data.text === 'string') {
    return { type, data: { text: data.text } };
  }
  if (type === 'reply' && objectWithKeys(data, ['id']) && isId(data.id, MESSAGE_ID)) {
    return { type, data: { id: data.id } };
  }
  if (type === 'at' && allowMention && objectWithKeys(data, ['qq']) && isId(data.qq, QQ_ID) &&
      Number.isSafeInteger(Number(data.qq))) {
    return { type, data: { qq: data.qq } };
  }
  if (type === 'face' && objectWithKeys(data, ['id']) && isId(data.id, FACE_ID)) {
    return { type, data: { id: data.id } };
  }
  if (MEDIA_SEGMENTS.has(type) && objectWithKeys(data, type === 'file' ? ['file', 'name'] : ['file']) &&
      mediaSource(data.file, maxBytes)) {
    if (data.name !== undefined && !mediaName(data.name)) invalid();
    return { type, data: { file: data.file, ...(data.name === undefined ? {} : { name: data.name }) } };
  }
  invalid();
}

function messageBody(message, { autoEscape = false, allowMention = false, maxBytes = MAX_REQUEST_BYTES } = {}) {
  if (typeof message === 'string' && message.length) {
    if (!/\[CQ:/i.test(message)) return message;
    if (autoEscape) return [{ type: 'text', data: { text: message } }];
  }
  if (Array.isArray(message) && message.length) {
    return Array.from(message, segment => messageSegment(segment, allowMention, maxBytes));
  }
  invalid();
}

function forwardNode(node) {
  if (!objectWithKeys(node, ['type', 'data']) || node.type !== 'node') invalid();
  const { data } = node;
  if (objectWithKeys(data, ['id']) && isId(data.id, MESSAGE_ID)) {
    return { type: 'node', data: { id: data.id } };
  }
  if (objectWithKeys(data, ['uin', 'name', 'content']) && isId(data.uin, QQ_ID) &&
      typeof data.name === 'string' && data.name.trim()) {
    return { type: 'node', data: { uin: data.uin, name: data.name, content: messageBody(data.content) } };
  }
  if (objectWithKeys(data, ['user_id', 'nickname', 'content']) && isId(data.user_id, QQ_ID) &&
      typeof data.nickname === 'string' && data.nickname.trim()) {
    return { type: 'node', data: { user_id: data.user_id, nickname: data.nickname, content: messageBody(data.content) } };
  }
  invalid();
}

// Returns the canonical action and provider-ready parameters. Callers keep the
// original number/string representation of IDs, including signed message IDs.
export function normalizeOneBotSend(action, params, { maxBytes = MAX_REQUEST_BYTES } = {}) {
  if (![MAX_REQUEST_BYTES, CETVIA_MEDIA_WIRE_BYTES].includes(maxBytes)) invalid('INVALID_SEND_LIMIT');
  if (!isOneBotSendAction(action)) invalid('INVALID_SEND_ACTION');
  if (isOneBotInteraction(action) || action === 'send_custom_face') return normalizeOneBotInteraction(action, params) ?? invalid();
  if (action === 'send_msg') {
    if (!objectWithKeys(params, ['message_type', 'user_id', 'group_id', 'message', 'auto_escape'])) invalid();
    const { message_type: type, user_id: user, group_id: group, message, auto_escape: autoEscape } = params;
    if (group !== undefined && user === undefined && (type === undefined || type === 'group')) {
      action = 'send_group_msg';
      params = { group_id: group, message, auto_escape: autoEscape };
    } else if (user !== undefined && group === undefined && (type === undefined || type === 'private')) {
      action = 'send_private_msg';
      params = { user_id: user, message, auto_escape: autoEscape };
    } else invalid();
  }

  const { target, forward } = SEND_ACTIONS.get(action);
  const keys = forward ? [target, 'messages', 'message'] : [target, 'message', 'auto_escape'];
  if (!objectWithKeys(params, keys) || !isId(params[target], QQ_ID)) invalid();
  let wire;
  if (forward) {
    if (params.messages !== undefined && params.message !== undefined) invalid();
    const messages = params.messages ?? params.message;
    if (!Array.isArray(messages) || !messages.length) invalid();
    wire = { [target]: params[target], messages: Array.from(messages, forwardNode) };
  } else {
    const autoEscape = params.auto_escape;
    if (autoEscape !== undefined && typeof autoEscape !== 'boolean') invalid();
    wire = { [target]: params[target], message: messageBody(params.message, { autoEscape, allowMention: target === 'group_id', maxBytes }),
      ...(autoEscape === undefined ? {} : { auto_escape: autoEscape }) };
  }
  if (Buffer.byteLength(JSON.stringify(wire), 'utf8') > maxBytes) invalid('REQUEST_TOO_LARGE');
  return { action, params: wire };
}

// Submit only through Outbox.dispatch, which commits the dispatch record first.
// The caller controls who may enqueue messages and when this transport is used.
export function oneBotDelivery(client, { timeoutMs, maxBytes } = {}) {
  if (client?.readOnly !== false) throw new TypeError('OneBot delivery requires a writable client');
  return async ({ action, params, accountId, provider }, { isCurrent, resolveRequest } = {}) => {
    let send;
    try { send = normalizeOneBotSend(action, params, { maxBytes }); }
    catch (error) {
      return { status: 'rejected', code: error instanceof OneBotClientError ? error.code : 'INVALID_SEND_PARAMS' };
    }
    const connectionGeneration = client.connectionGeneration;
    if (connectionGeneration == null) return { status: 'rejected', code: 'NOT_CONNECTED' };
    let identity;
    try { identity = await client.call('get_login_info', {}, { timeoutMs, connectionGeneration }); }
    catch (error) {
      return { status: 'rejected', code: error.code === 'ACCOUNT_MISMATCH' ? 'ACCOUNT_MISMATCH' : 'ACCOUNT_CHECK_FAILED' };
    }
    if (String(identity?.user_id) !== accountId) return { status: 'rejected', code: 'ACCOUNT_MISMATCH' };

    const options = { timeoutMs, connectionGeneration };
    const interaction = isOneBotInteraction(send.action);
    let wireParams = send.params;
    if (interaction || send.action === 'send_custom_face') {
      try { wireParams = await prepareOneBotInteraction(client, send, accountId, options, resolveRequest, provider); }
      catch { return { status: 'rejected', code: 'INTERACTION_TARGET_UNVERIFIED' }; }
      if (wireParams === null) return { status: 'rejected', code: 'INTERACTION_TARGET_UNVERIFIED' };
    }
    if (isCurrent && !isCurrent()) return { status: 'rejected', code: 'SEND_CANCELLED' };
    let reply;
    try { reply = await client.request(send.action, wireParams, options); }
    catch (error) {
      if (!(error instanceof OneBotClientError)) return { status: 'unknown', code: 'TRANSPORT_FAILED' };
      return { status: error.outcome === 'unknown' ? 'unknown' : 'rejected', code: error.code };
    }
    if (reply.status === 'ok' && reply.retcode === 0) {
      if (interaction) return acceptsOneBotInteractionReceipt(send.action, provider, reply.data) ? { status: 'confirmed', applied: true }
        : { status: 'unknown', code: 'INVALID_CONFIRMATION' };
      const messageId = reply.data?.message_id;
      return isId(messageId, MESSAGE_ID)
        ? { status: 'confirmed', messageId }
        : { status: 'unknown', code: 'INVALID_CONFIRMATION' };
    }
    // A gateway can accept the message and fail while finalizing its receipt.
    if (reply.status === 'failed' && reply.retcode !== 0) return { status: 'unknown', code: 'GATEWAY_REJECTION_UNVERIFIED' };
    return { status: 'unknown', code: 'GATEWAY_OUTCOME_UNKNOWN' };
  };
}
