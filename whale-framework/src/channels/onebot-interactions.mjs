import { createHash } from 'node:crypto';

const POKE_ACTIONS = new Set(['send_poke', 'friend_poke', 'group_poke']);
const REQUEST_ACTIONS = new Set(['set_friend_add_request', 'set_group_add_request']);
const GROUP_MEMBER_ACTIONS = new Set(['set_group_kick', 'set_group_ban', 'set_group_admin', 'set_group_card']);
const GROUP_ACTIONS = new Set(['set_group_whole_ban', 'set_group_name']);
const GROUP_NOTICE_ACTIONS = new Set(['_send_group_notice', '_del_group_notice']);
const FAVORITE_WRITES = new Set(['modify_custom_face', 'delete_custom_face']);
const OTHER_ACTIONS = new Set(['set_msg_emoji_like', 'set_qq_profile', 'delete_msg', ...REQUEST_ACTIONS,
  ...GROUP_MEMBER_ACTIONS, ...GROUP_ACTIONS, ...GROUP_NOTICE_ACTIONS, ...FAVORITE_WRITES]);
const QQ_ID = /^[1-9]\d{0,15}$/;
const MESSAGE_ID = /^-?[1-9]\d{0,9}$/;
const EMOJI_ID = /^[1-9]\d{0,8}$/;
const FAVORITE_ID = /^[A-Za-z0-9_+=-]{1,256}$/;
const HEX_MD5 = /^[A-Fa-f0-9]{32}$/;
const NOTICE_ID = /^[A-Za-z0-9_+=./-]{1,200}$/;
const NOTICE_CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;
const FLAG = /^[^\s\p{C}]{1,512}$/u;
const REQUEST_REF = /^[0-9a-f]{64}$/;
const CONTROL = /[\u0000-\u001f\u007f]/u;
const MAX_BAN_SECONDS = 30 * 24 * 60 * 60;
const REQUEST_TTL_SECONDS = 30 * 60;
const REQUEST_FUTURE_SECONDS = 30;
const MAX_REQUESTS = 128;

export function isOneBotInteraction(action) {
  return POKE_ACTIONS.has(action) || OTHER_ACTIONS.has(action);
}

function id(value, pattern) {
  if (typeof value !== 'string' && typeof value !== 'number') return false;
  const text = String(value);
  return text === text.trim() && Number.isSafeInteger(Number(text)) && pattern.test(text);
}

function matchingKeys(params, keys) {
  return params && typeof params === 'object' && !Array.isArray(params) &&
    Object.keys(params).every(key => keys.includes(key));
}

function text(value, maximum) {
  return typeof value === 'string' && !CONTROL.test(value) && Array.from(value).length <= maximum;
}

function requestRef(flag) {
  return createHash('sha256').update(flag).digest('hex');
}

function requestTime(time) {
  return Number.isSafeInteger(time) && time > 0 && time <= 9_999_999_999;
}

function recentRequest(time) {
  const now = Math.floor(Date.now() / 1000);
  return requestTime(time) && time >= now - REQUEST_TTL_SECONDS && time <= now + REQUEST_FUTURE_SECONDS;
}

export function oneBotMutationKind(action) {
  if (action === 'delete_msg') return 'revoke';
  if (REQUEST_ACTIONS.has(action)) return 'request';
  if (GROUP_MEMBER_ACTIONS.has(action) || GROUP_ACTIONS.has(action)) return 'group-admin';
  if (GROUP_NOTICE_ACTIONS.has(action)) return 'group-notices';
  if (FAVORITE_WRITES.has(action) || action === 'send_custom_face') return 'favorite-emoji';
  return null;
}

// The caller supplies the request event's flag over the gateway. Persist only
// its digest and the asserted scope. The event binding supplies the wire flag.
function requestParams(action, params) {
  const group = action === 'set_group_add_request';
  const targetKey = group ? 'group_id' : 'user_id';
  const keys = ['flag', 'request_ref', 'request_time', targetKey, 'approve', ...(group ? ['sub_type', 'reason'] : [])];
  if (!matchingKeys(params, keys) || !id(params[targetKey], QQ_ID) || !requestTime(params.request_time) ||
      typeof params.approve !== 'boolean') return null;
  const { flag, request_ref: ref } = params;
  if (flag === undefined ? typeof ref !== 'string' || !REQUEST_REF.test(ref)
    : ref !== undefined || typeof flag !== 'string' || !FLAG.test(flag)) return null;
  const result = { request_ref: ref ?? requestRef(flag), request_time: params.request_time,
    [targetKey]: Number(params[targetKey]), approve: params.approve };
  if (!group) return result;
  if (!['add', 'invite'].includes(params.sub_type) || (params.reason !== undefined && !text(params.reason, 200))) return null;
  return { ...result, sub_type: params.sub_type, reason: params.reason ?? '' };
}

function noticeParams(action, params) {
  if (action === '_del_group_notice') {
    if (!matchingKeys(params, ['group_id', 'notice_id']) || !id(params.group_id, QQ_ID) ||
        typeof params.notice_id !== 'string' || !NOTICE_ID.test(params.notice_id)) return null;
    return { group_id: Number(params.group_id), notice_id: params.notice_id };
  }
  const flags = ['pinned', 'is_show_edit_card', 'tip_window_type', 'confirm_required'];
  if (!matchingKeys(params, ['group_id', 'content', 'send_to_new_members', ...flags]) || !id(params.group_id, QQ_ID) ||
      typeof params.content !== 'string' || !params.content.trim() ||
      NOTICE_CONTROL.test(params.content) || Array.from(params.content).length > 4000 ||
      (params.send_to_new_members !== undefined && typeof params.send_to_new_members !== 'boolean') ||
      flags.some(key => params[key] !== undefined && params[key] !== 0 && params[key] !== 1)) return null;
  return { group_id: Number(params.group_id), content: params.content, pinned: params.pinned ?? 0,
    send_to_new_members: params.send_to_new_members ?? false, is_show_edit_card: params.is_show_edit_card ?? 1,
    tip_window_type: params.tip_window_type ?? 1, confirm_required: params.confirm_required ?? 1 };
}

function favoriteParams(action, params) {
  if (action === 'send_custom_face') {
    if (!matchingKeys(params, ['emoji_id', 'group_id', 'user_id']) ||
        typeof params.emoji_id !== 'string' || !FAVORITE_ID.test(params.emoji_id) || HEX_MD5.test(params.emoji_id)) return null;
    const target = params.group_id === undefined ? 'user_id' : 'group_id';
    if ((params.group_id !== undefined && params.user_id !== undefined) || !id(params[target], QQ_ID)) return null;
    return { emoji_id: params.emoji_id, [target]: Number(params[target]) };
  }
  const modify = action === 'modify_custom_face';
  if (!matchingKeys(params, modify ? ['emoji_id', 'desc'] : ['emoji_id']) ||
      typeof params.emoji_id !== 'string' || !FAVORITE_ID.test(params.emoji_id) ||
      (modify && !text(params.desc, 200))) return null;
  return { emoji_id: params.emoji_id, ...(modify ? { desc: params.desc } : {}) };
}

export function normalizeOneBotInteraction(action, params) {
  if (POKE_ACTIONS.has(action)) {
    const group = params?.group_id;
    if (!matchingKeys(params, ['user_id', 'group_id']) || !id(params.user_id, QQ_ID) ||
        (group !== undefined && (!id(group, QQ_ID) || action === 'friend_poke')) ||
        (group === undefined && action === 'group_poke')) return null;
    return group === undefined
      ? { action: 'friend_poke', params: { user_id: Number(params.user_id) } }
      : { action: 'group_poke', params: { user_id: Number(params.user_id), group_id: Number(group) } };
  }
  if (action === 'set_msg_emoji_like') {
    if (!matchingKeys(params, ['message_id', 'group_id', 'emoji_id', 'set']) ||
        !id(params.message_id, MESSAGE_ID) || Number(params.message_id) < -2147483648 ||
        Number(params.message_id) > 2147483647 || !id(params.group_id, QQ_ID) ||
        !id(params.emoji_id, EMOJI_ID) || (params.set !== undefined && typeof params.set !== 'boolean')) return null;
    return { action, params: { message_id: Number(params.message_id), group_id: Number(params.group_id),
      emoji_id: String(params.emoji_id), set: params.set ?? true } };
  }
  if (action === 'delete_msg' && matchingKeys(params, ['message_id', 'user_id', 'group_id']) &&
      id(params.message_id, MESSAGE_ID) && Number(params.message_id) >= -2147483648 && Number(params.message_id) <= 2147483647) {
    const targetKey = params.group_id === undefined ? 'user_id' : 'group_id';
    if ((params.group_id !== undefined && params.user_id !== undefined) || !id(params[targetKey], QQ_ID)) return null;
    return { action, params: { message_id: Number(params.message_id), [targetKey]: Number(params[targetKey]) } };
  }
  if (REQUEST_ACTIONS.has(action)) {
    const normalized = requestParams(action, params);
    if (normalized) return { action, params: normalized };
    return null;
  }
  if (GROUP_NOTICE_ACTIONS.has(action)) {
    const normalized = noticeParams(action, params);
    return normalized ? { action, params: normalized } : null;
  }
  if (FAVORITE_WRITES.has(action) || action === 'send_custom_face') {
    const normalized = favoriteParams(action, params);
    return normalized ? { action, params: normalized } : null;
  }
  if (action === 'set_group_kick' && matchingKeys(params, ['group_id', 'user_id', 'reject_add_request']) &&
      id(params.group_id, QQ_ID) && id(params.user_id, QQ_ID) &&
      (params.reject_add_request === undefined || typeof params.reject_add_request === 'boolean')) {
    return { action, params: { group_id: Number(params.group_id), user_id: Number(params.user_id),
      reject_add_request: params.reject_add_request ?? false } };
  }
  if (action === 'set_group_ban' && matchingKeys(params, ['group_id', 'user_id', 'duration']) &&
      id(params.group_id, QQ_ID) && id(params.user_id, QQ_ID) &&
      Number.isSafeInteger(params.duration) && params.duration >= 0 && params.duration <= MAX_BAN_SECONDS) {
    return { action, params: { group_id: Number(params.group_id), user_id: Number(params.user_id), duration: params.duration } };
  }
  if (action === 'set_group_admin' && matchingKeys(params, ['group_id', 'user_id', 'enable']) &&
      id(params.group_id, QQ_ID) && id(params.user_id, QQ_ID) && typeof params.enable === 'boolean') {
    return { action, params: { group_id: Number(params.group_id), user_id: Number(params.user_id), enable: params.enable } };
  }
  if (action === 'set_group_card' && matchingKeys(params, ['group_id', 'user_id', 'card']) && id(params.group_id, QQ_ID) &&
      id(params.user_id, QQ_ID) && text(params.card, 60)) {
    return { action, params: { group_id: Number(params.group_id), user_id: Number(params.user_id), card: params.card } };
  }
  if (action === 'set_group_whole_ban' && matchingKeys(params, ['group_id', 'enable']) && id(params.group_id, QQ_ID) &&
      typeof params.enable === 'boolean') {
    return { action, params: { group_id: Number(params.group_id), enable: params.enable } };
  }
  if (action === 'set_group_name' && matchingKeys(params, ['group_id', 'group_name']) && id(params.group_id, QQ_ID) &&
      text(params.group_name, 60) && params.group_name.length > 0 && params.group_name === params.group_name.trim()) {
    return { action, params: { group_id: Number(params.group_id), group_name: params.group_name } };
  }
  if (action === 'set_qq_profile' && matchingKeys(params, ['nickname'])) {
    const { nickname } = params;
    if (typeof nickname === 'string' && nickname.trim() === nickname &&
        Array.from(nickname).length >= 1 && Array.from(nickname).length <= 24 &&
        !/[\u0000-\u001f\u007f@]|https?:\/\/|www\.|\.com|\.cn|^\d+$/i.test(nickname)) {
      return { action, params: { nickname } };
    }
  }
  return null;
}

export function oneBotInteractionScope({ action, params }) {
  if (action === 'set_qq_profile') return 'profile';
  if (FAVORITE_WRITES.has(action)) return 'favorites';
  return params.group_id !== undefined ? 'group:' + params.group_id : 'private:' + params.user_id;
}

export function acceptsOneBotInteractionReceipt(action, provider, data) {
  if (action === '_send_group_notice' && provider === 'neronet') {
    return typeof data?.notice_id === 'string' && NOTICE_ID.test(data.notice_id);
  }
  return data === null;
}

export function createRequestBinding(events, accountId) {
  if (typeof events?.subscribeEvents !== 'function' || typeof events.getVerifiedGeneration !== 'function') {
    throw new TypeError('Request event binding requires verified events and account');
  }
  const requests = new Map();
  let previousGeneration;
  const off = events.subscribeEvents((packet, generation) => {
    if (generation == null || generation !== events.getVerifiedGeneration()) return;
    if (generation !== previousGeneration) {
      previousGeneration = generation;
      requests.clear();
    }
    if (packet?.post_type !== 'request' || !['friend', 'group'].includes(packet.request_type) ||
        String(packet.self_id) !== accountId || typeof packet.flag !== 'string' || !FLAG.test(packet.flag) ||
        !recentRequest(packet.time)) return;
    const group = packet.request_type === 'group';
    const target = group ? packet.group_id : packet.user_id;
    if (!id(target, QQ_ID) || (group && !['add', 'invite'].includes(packet.sub_type)) ||
        (group && packet.sub_type === 'invite' && packet.invited_id != null && String(packet.invited_id) !== accountId)) return;
    const subType = group ? packet.sub_type : null;
    const key = `${packet.request_type}:${requestRef(packet.flag)}`;
    const prior = requests.get(key);
    if (prior && packet.time <= prior.time) {
      if (packet.time !== prior.time) return;
      if (prior.target !== String(target) || prior.subType !== subType) {
        requests.set(key, { time: prior.time, target: null });
      }
      return;
    }
    requests.delete(key);
    requests.set(key, { flag: packet.flag, time: packet.time, target: String(target), subType });
    if (requests.size > MAX_REQUESTS) requests.delete(requests.keys().next().value);
  });
  return Object.freeze({
    generation: () => events.getVerifiedGeneration(),
    resolve(action, params, generation) {
      if (generation == null || generation !== previousGeneration || generation !== events.getVerifiedGeneration()) return null;
      const group = action === 'set_group_add_request';
      const entry = requests.get(`${group ? 'group' : 'friend'}:${params.request_ref}`);
      if (!entry?.flag || !recentRequest(entry.time) || entry.time !== params.request_time ||
          entry.target !== String(group ? params.group_id : params.user_id)) return null;
      if (!group) return { flag: entry.flag, approve: params.approve };
      if (entry.subType !== params.sub_type) return null;
      return { flag: entry.flag, sub_type: params.sub_type, approve: params.approve, reason: params.reason };
    },
    close() {
      off();
      requests.clear();
    }
  });
}

async function groupRole(client, group, user, options) {
  const member = await client.call('get_group_member_info', { group_id: group, user_id: user, no_cache: true }, options);
  if (String(member?.group_id) !== String(group) || String(member?.user_id) !== String(user)) return null;
  return ['owner', 'admin', 'member'].includes(member.role) ? member.role : null;
}

export async function prepareOneBotInteraction(client, { action, params }, accountId, options, resolveRequest, provider) {
  if (REQUEST_ACTIONS.has(action)) {
    const wire = resolveRequest?.(action, params);
    if (!wire) return null;
    if (action === 'set_group_add_request' && params.sub_type === 'add') {
      const role = await groupRole(client, params.group_id, Number(accountId), options);
      if (!['owner', 'admin'].includes(role)) return null;
    }
    return wire;
  }
  if (action === 'delete_msg') {
    const wire = { message_id: params.message_id };
    const message = await client.call('get_msg', wire, options);
    if (String(message?.message_id) !== String(wire.message_id) || String(message.user_id) !== accountId ||
        (message.sender?.user_id != null && String(message.sender.user_id) !== accountId) ||
        (message.self_id != null && String(message.self_id) !== accountId)) return null;
    if (params.group_id !== undefined) {
      return message.message_type === 'group' && String(message.group_id) === String(params.group_id) ? wire : null;
    }
    return message.message_type === 'private' && String(message.target_id) === String(params.user_id) ? wire : null;
  }
  if (FAVORITE_WRITES.has(action) || action === 'send_custom_face') {
    if (provider !== 'snowluma' && (provider !== 'neronet' || action !== 'modify_custom_face')) return null;
    const entries = await client.call('fetch_custom_face_detail', { count: 500 }, options);
    if (!Array.isArray(entries) || entries.length > 500) return null;
    const matches = entries.filter(entry => entry?.emoji_id === params.emoji_id || entry?.resId === params.emoji_id);
    const [match] = matches;
    return matches.length === 1 && match.emoji_id === params.emoji_id &&
      (match.resId === undefined || match.resId === params.emoji_id) ? params : null;
  }
  if (GROUP_NOTICE_ACTIONS.has(action)) {
    if (!['snowluma', 'neronet'].includes(provider)) return null;
    const role = await groupRole(client, params.group_id, Number(accountId), options);
    if (role !== 'owner' && role !== 'admin') return null;
    if (action === '_send_group_notice') return params;
    const notices = await client.call('_get_group_notice',
      { group_id: params.group_id, ...(provider === 'neronet' ? { count: 50 } : {}) }, options);
    if (!Array.isArray(notices)) return null;
    const matches = notices.filter(notice => notice?.notice_id === params.notice_id);
    const [match] = matches;
    return matches.length === 1 && (match.group_id === undefined || String(match.group_id) === String(params.group_id)) ? params : null;
  }
  const memberAction = GROUP_MEMBER_ACTIONS.has(action);
  if (memberAction || GROUP_ACTIONS.has(action)) {
    const role = await groupRole(client, params.group_id, Number(accountId), options);
    if (role !== 'owner' && (role !== 'admin' || action === 'set_group_admin')) return null;
    if (!memberAction) return params;
    if (String(params.user_id) === accountId) return null;
    const targetRole = await groupRole(client, params.group_id, params.user_id, options);
    if (targetRole !== 'member' && (targetRole !== 'admin' || role !== 'owner')) return null;
    return params;
  }
  if (action === 'group_poke') {
    const member = await client.call('get_group_member_info', { ...params, no_cache: true }, options);
    if (String(member?.user_id) !== String(params.user_id) || String(member?.group_id) !== String(params.group_id)) return null;
  }
  if (action === 'set_msg_emoji_like') {
    const { group_id, ...wire } = params;
    const message = await client.call('get_msg', { message_id: wire.message_id }, options);
    if (message?.message_type !== 'group' || String(message?.group_id) !== String(group_id) || String(message?.message_id) !== String(wire.message_id) ||
        (message.self_id != null && String(message.self_id) !== accountId)) return null;
    return wire;
  }
  return params;
}
