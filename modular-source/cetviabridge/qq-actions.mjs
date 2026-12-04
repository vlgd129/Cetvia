const qqPattern = /^[1-9]\d{0,15}$/;
const messagePattern = /^-?[1-9]\d{0,31}$/;
const assetPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const requestPattern = /^[a-zA-Z0-9_-]{8,128}$/;
const forwardPattern = /^[^\s\p{C}]{1,512}$/u;
const control = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u;
const imageTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const mediaTypes = new Map([
  ['image', imageTypes],
  ['sticker', imageTypes],
  ['voice', new Set(['audio/silk', 'audio/amr', 'audio/wav', 'audio/mpeg', 'audio/ogg'])],
]);
const upstreamReadLimit = 5000;
const mediaByteLimit = 10 * 1024 * 1024;
const wireLimit = 14 * 1024 * 1024 - 1024;
const assetLimits = new Map([['image', mediaByteLimit], ['sticker', 1024 * 1024], ['voice', 3 * 1024 * 1024 - 4096]]);

const string = maxLength => ({ type: 'string', maxLength });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const boolean = { type: 'boolean' };
const identifier = { type: 'string', pattern: '^[1-9][0-9]{0,15}$' };
const messageIdInput = { type: 'string', pattern: '^-?[1-9][0-9]{0,31}$' };
const requestIdInput = { type: 'string', pattern: '^[a-zA-Z0-9_-]{8,128}$' };
const assetIdInput = { type: 'string', pattern: '^[a-zA-Z0-9_-]{1,128}$' };
const faceIdInput = { type: 'string', pattern: '^(0|[1-9][0-9]{0,8})$' };
const emojiIdInput = { type: 'string', pattern: '^[1-9][0-9]{0,8}$' };
const scope = { kind: { type: 'string', enum: ['private', 'group'] }, id: identifier };
const scopedMessage = { ...scope, messageId: messageIdInput };
const scopedSegment = { ...scopedMessage, index: integer(0, 15) };
const group = { groupId: identifier };
const groupMember = { ...group, userId: identifier };
const shape = (properties, required = Object.keys(properties)) =>
  ({ type: 'object', properties, required, additionalProperties: false });
const list = (items, maxItems) => ({ type: 'array', items, minItems: 1, maxItems });
const segment = (type, properties) => shape({ type: { type: 'string', enum: [type] }, ...properties });
const segments = list({ anyOf: [segment('text', { text: string(2000) }), segment('reply', { messageId: messageIdInput }),
  segment('at', { userId: identifier }), segment('face', { id: faceIdInput }),
  ...Array.from(mediaTypes.keys(), type => segment(type, { id: assetIdInput })),
  segment('sticker', { note: { type: 'string', minLength: 1, maxLength: 80 } })] }, 16);
const read = (description, properties = {}, required) => ({ description, mutates: false, inputSchema: shape(properties, required) });
const write = (description, properties, required = Object.keys(properties)) =>
  ({ description, mutates: true, inputSchema: shape({ requestId: requestIdInput, ...properties }, ['requestId', ...required]) });

export const qqActionDefinitions = Object.freeze({
  getCapabilities: read('查看当前 QQ 连接及可用能力'),
  getFriends: read('查看获准访问的好友'),
  getGroups: read('查看获准访问的群聊'),
  getGroup: read('查看群资料', group),
  getMembers: read('查看群成员', group),
  getMember: read('查看单个群成员', groupMember),
  getGroupActivity: read('按最后发言时间查看群成员活动', group),
  getHistory: read('查看会话最近消息', { ...scope, limit: integer(1, 50) }, ['kind', 'id']),
  getUnread: read('查看 Cetvia 本机未读状态', scope),
  markRead: write('更新 Cetvia 本机已读位置', scopedMessage),
  getDetail: read('查看指定会话的消息', scopedMessage),
  getForward: read('查看指定消息中的合并转发', scopedSegment, Object.keys(scopedMessage)),
  getImageBytes: read('查看指定消息中随 OneBot 内联返回的图片', scopedSegment, Object.keys(scopedMessage)),
  collectSticker: write('收藏指定消息中随 OneBot 内联返回的图片', { ...scopedSegment, name: string(80) }, Object.keys(scopedMessage)),
  sendPrivate: write('发送私聊消息', { userId: identifier, segments }),
  sendGroup: write('发送群聊消息', { groupId: identifier, segments }),
  sendForward: write('合并转发已授权的消息', { ...scope, messages: list(shape(scopedMessage), 10) }),
  revoke: write('撤回指定会话中机器人自己发出的消息', scopedMessage),
  poke: write('拍一拍好友或群成员', groupMember, ['userId']),
  addReaction: write('添加群消息表情回应', { ...group, messageId: messageIdInput, emojiId: emojiIdInput }),
  removeReaction: write('移除群消息表情回应', { ...group, messageId: messageIdInput, emojiId: emojiIdInput }),
  setGroupBan: write('设置群成员禁言时长', { ...groupMember, duration: integer(0, 2592000) }),
  setGroupWholeBan: write('设置群聊全员禁言', { ...group, enabled: boolean }),
  setGroupCard: write('设置群成员名片', { ...groupMember, card: string(60) }),
  setGroupName: write('设置群名称', { ...group, name: string(60) }),
  setGroupAdmin: write('由群主设置或撤销群管理员', { ...groupMember, enabled: boolean }),
  kickMember: write('由获准的群管理员移除群成员', groupMember),
});

function fail(code = 'CETVIA_QQ_INVALID_ACTION_INPUT') {
  throw Object.assign(new Error(code), { code });
}

function shapeMatches(value, keys) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === null || Object.getPrototypeOf(value) === Object.prototype) &&
    Reflect.ownKeys(value).every(key => typeof key === 'string' && keys.includes(key) &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), 'value'));
}

function id(value, pattern = qqPattern) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== 'string' || !pattern.test(value) || (pattern === qqPattern && !Number.isSafeInteger(Number(value)))) return null;
  return value;
}

function wire(id) {
  const number = Number(id);
  return Number.isSafeInteger(number) ? number : id;
}

function checked(value, pattern, code) {
  return id(value, pattern) ?? fail(code);
}

function approved(values) {
  if (!Array.isArray(values) || values.length > 5000) fail('CETVIA_QQ_ACTIONS_INVALID_CONFIG');
  return new Set(values.map(value => checked(value, qqPattern, 'CETVIA_QQ_ACTIONS_INVALID_CONFIG')));
}

function text(value, max, blank = false) {
  if (typeof value !== 'string' || value.length > max * 2 || Array.from(value).length > max ||
      !value.isWellFormed() || control.test(value) || (!blank && !value.trim())) fail();
  return value;
}

function boundedNumber(value, min, max) {
  if (!Number.isSafeInteger(value) || value < min || value > max) fail();
  return value;
}

function checkBoolean(value) {
  if (typeof value !== 'boolean') fail();
  return value;
}

function rows(value, limit = upstreamReadLimit) {
  if (!Array.isArray(value) || value.length > limit) fail('CETVIA_QQ_RESPONSE_INVALID');
  return value;
}

function label(value) {
  return typeof value === 'string' ? value.slice(0, 256).replace(control, '') : '';
}

function sentAt(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function role(value) {
  return ['owner', 'admin', 'member'].includes(value) ? value : null;
}

function memberView(value, groupId, userId) {
  const user = checked(value?.user_id, qqPattern, 'CETVIA_QQ_RESPONSE_INVALID');
  if ((value.group_id != null && id(value.group_id) !== groupId) || (userId && (user !== userId || id(value.group_id) !== groupId))) {
    fail('CETVIA_QQ_SCOPE_MISMATCH');
  }
  return { groupId, userId: user, nickname: label(value.nickname), card: label(value.card), role: role(value.role),
    lastSentAt: sentAt(value.last_sent_time), joinedAt: sentAt(value.join_time) };
}

function groupView(value) {
  return { groupId: checked(value?.group_id, qqPattern, 'CETVIA_QQ_RESPONSE_INVALID'), name: label(value.group_name),
    memberCount: sentAt(value.member_count), maxMemberCount: sentAt(value.max_member_count) };
}

function publicSegments(value) {
  if (typeof value === 'string') return [{ type: 'text', text: value.slice(0, 4000).replace(/\[CQ:[^\]\r\n]*\]/gi, '[消息段]') }];
  return rows(value, 128).map(item => {
    const data = item?.data;
    if (item?.type === 'text' && typeof data?.text === 'string') return { type: 'text', text: data.text.slice(0, 4000) };
    if (item?.type === 'at' && (id(data?.qq) || data?.qq === 'all')) return { type: 'at', userId: String(data.qq) };
    if (item?.type === 'reply' && id(data?.id, messagePattern)) return { type: 'reply', messageId: String(data.id) };
    if (item?.type === 'face' && id(data?.id, /^\d{1,9}$/)) return { type: 'face', id: String(data.id) };
    if (['image', 'file', 'record', 'video', 'forward'].includes(item?.type)) return { type: item.type };
    return { type: 'unsupported' };
  });
}

function rawMessage(packet) {
  return packet?.message ?? packet?.raw_message;
}

function segmentText(items) {
  return items.filter(item => item?.type === 'text').map(item => item.data?.text ?? '').join('');
}

function imageMime(bytes) {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'image/png';
  if (bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return 'image/jpeg';
  const signature = bytes.toString('ascii', 0, 6);
  if (signature === 'GIF87a' || signature === 'GIF89a') return 'image/gif';
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function inlineImage(packet, index, maximum) {
  const segments = rawMessage(packet);
  if (!Array.isArray(segments)) fail('CETVIA_QQ_IMAGE_BYTES_UNAVAILABLE');
  const image = segments.filter(item => item?.type === 'image')[index];
  const file = image?.data?.file;
  if (typeof file !== 'string' || !file.startsWith('base64://')) fail('CETVIA_QQ_IMAGE_BYTES_UNAVAILABLE');
  if (file.length > 9 + Math.ceil(maximum / 3) * 4) fail('CETVIA_QQ_MEDIA_TOO_LARGE');
  const encoded = file.slice(9);
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) fail('CETVIA_QQ_MEDIA_INVALID');
  const bytes = Buffer.from(encoded, 'base64');
  const mime = imageMime(bytes);
  if (bytes.length > maximum) fail('CETVIA_QQ_MEDIA_TOO_LARGE');
  if (!mime) fail('CETVIA_QQ_MEDIA_INVALID');
  return { bytes, mime };
}

function messageView(packet, account, target, expectedId, fromHistory = false) {
  const messageId = checked(packet?.message_id, messagePattern, 'CETVIA_QQ_RESPONSE_INVALID');
  const sender = checked(packet.user_id ?? packet.sender?.user_id, qqPattern, 'CETVIA_QQ_RESPONSE_INVALID');
  const expectedFields = (packet.message_type === target.kind || (fromHistory && packet.message_type == null)) &&
    (!expectedId || messageId === expectedId) && (packet.self_id == null || id(packet.self_id) === account) &&
    (packet.sender?.user_id == null || id(packet.sender.user_id) === sender) &&
    (packet.post_type !== 'message_sent' || sender === account);
  const other = id(packet.target_id);
  const same = target.kind === 'group' ? id(packet.group_id) === target.id : packet.group_id == null && packet.sub_type !== 'group' &&
    (sender === account ? other === target.id || (fromHistory && packet.target_id == null)
      : sender === target.id && (packet.target_id == null || other === account || other === target.id));
  if (!expectedFields || !same) fail('CETVIA_QQ_SCOPE_MISMATCH');
  return { kind: target.kind, id: target.id, messageId, senderId: sender, sentAt: sentAt(packet.time),
    segments: publicSegments(rawMessage(packet)) };
}

const moderationActions = Object.freeze({
  setGroupBan: ['set_group_ban', true], setGroupWholeBan: ['set_group_whole_ban', false],
  setGroupCard: ['set_group_card', true], setGroupName: ['set_group_name', false],
  setGroupAdmin: ['set_group_admin', true], kickMember: ['set_group_kick', true],
});

export function createQqActions({ client, accountId, provider = 'onebot', privateTargets = [], groupTargets = [], groupAdminTargets = [],
  dispatchWrite, resolveMedia, importSticker, readState, timeoutMs = 5000 } = {}) {
  const account = checked(accountId, qqPattern, 'CETVIA_QQ_ACTIONS_INVALID_CONFIG');
  const privatePeers = approved(privateTargets);
  const groups = approved(groupTargets);
  const administered = approved(groupAdminTargets);
  if (typeof client?.request !== 'function' || !['onebot', 'napcat', 'llonebot', 'lagrange', 'snowluma', 'neronet'].includes(provider) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000 ||
      [dispatchWrite, resolveMedia, importSticker].some(value => value !== undefined && typeof value !== 'function') ||
      [...administered].some(groupId => !groups.has(groupId))) fail('CETVIA_QQ_ACTIONS_INVALID_CONFIG');
  privatePeers.delete(account);

  function conversation(kind, value) {
    if (kind !== 'group' && kind !== 'private') fail();
    const targetId = checked(value, qqPattern);
    if (!(kind === 'group' ? groups : privatePeers).has(targetId)) fail('CETVIA_QQ_SCOPE_DENIED');
    return { kind, id: targetId, wire: kind === 'group' ? { group_id: wire(targetId) } : { user_id: wire(targetId) } };
  }

  async function query(action, params, options) {
    let response;
    try { response = await client.request(action, params, options); }
    catch (error) {
      if (error?.code === 'ACCOUNT_MISMATCH') fail('CETVIA_QQ_ACCOUNT_MISMATCH');
      if (options.signal?.aborted) fail('CETVIA_QQ_CANCELLED');
      fail('CETVIA_QQ_UNAVAILABLE');
    }
    if (response?.status !== 'ok' || response?.retcode !== 0) fail('CETVIA_QQ_PROVIDER_REJECTED');
    return response.data;
  }

  async function verify(signal) {
    if (signal?.aborted) fail('CETVIA_QQ_CANCELLED');
    const connectionGeneration = client.connectionGeneration;
    if (!Number.isSafeInteger(connectionGeneration)) fail('CETVIA_QQ_UNAVAILABLE');
    const options = { connectionGeneration, timeoutMs, signal };
    const login = await query('get_login_info', {}, options);
    if (id(login?.user_id) !== account) fail('CETVIA_QQ_ACCOUNT_MISMATCH');
    return options;
  }

  async function detail(target, messageId, options) {
    const expected = checked(messageId, messagePattern);
    const packet = await query('get_msg', { message_id: wire(expected) }, options);
    return { packet, view: messageView(packet, account, target, expected) };
  }

  async function member(target, userId, options) {
    const user = checked(userId, qqPattern);
    const result = await query('get_group_member_info', { ...target.wire, user_id: wire(user), no_cache: true }, options);
    return memberView(result, target.id, user);
  }

  async function buildMessage(items, target, options) {
    if (!Array.isArray(items) || items.length < 1 || items.length > 16) fail();
    let mediaBytes = 0;
    const message = [];
    for (const item of items) {
      const type = item && Object.getOwnPropertyDescriptor(item, 'type')?.value;
      if (type === 'text' && shapeMatches(item, ['type', 'text'])) {
        message.push({ type, data: { text: text(item.text, 2000) } });
      } else if (type === 'reply' && shapeMatches(item, ['type', 'messageId'])) {
        const { view } = await detail(target, item.messageId, options);
        message.push({ type, data: { id: view.messageId } });
      } else if (type === 'at' && target.kind === 'group' && shapeMatches(item, ['type', 'userId'])) {
        const { userId } = await member(target, item.userId, options);
        message.push({ type, data: { qq: userId } });
      } else if (type === 'face' && shapeMatches(item, ['type', 'id'])) {
        message.push({ type, data: { id: checked(item.id, /^(0|[1-9]\d{0,8})$/) } });
      } else if (mediaTypes.has(type) && (shapeMatches(item, ['type', 'id']) || (type === 'sticker' && shapeMatches(item, ['type', 'note'])))) {
        if (!resolveMedia) fail('CETVIA_QQ_MEDIA_UNAVAILABLE');
        let selector;
        if (Object.hasOwn(item, 'id') && typeof item.id === 'string' && assetPattern.test(item.id)) selector = { id: item.id };
        else if (type === 'sticker' && Object.hasOwn(item, 'note')) selector = { note: text(item.note, 80).trim() };
        else fail();
        const asset = await resolveMedia({ kind: type, ...selector });
        if (!(asset?.bytes instanceof Uint8Array) || !asset.bytes.byteLength || !mediaTypes.get(type).has(asset.mime)) {
          fail('CETVIA_QQ_MEDIA_INVALID');
        }
        mediaBytes += asset.bytes.byteLength;
        if (asset.bytes.byteLength > assetLimits.get(type) || mediaBytes > mediaByteLimit) fail('CETVIA_QQ_MEDIA_TOO_LARGE');
        message.push({ type: type === 'voice' ? 'record' : 'image', data: { file: 'base64://' + Buffer.from(asset.bytes).toString('base64') } });
      } else fail();
    }
    if (Buffer.byteLength(JSON.stringify(message)) > wireLimit) fail('CETVIA_QQ_MEDIA_TOO_LARGE');
    return message;
  }

  async function admin(action, input, target, options) {
    const [wireAction, hasMember] = moderationActions[action];
    const botRole = (await member(target, account, options)).role;
    if (!['owner', 'admin'].includes(botRole) || (action === 'setGroupAdmin' && botRole !== 'owner')) fail('CETVIA_QQ_ROLE_DENIED');
    const params = { ...target.wire };
    if (hasMember) {
      const memberId = checked(input.userId, qqPattern);
      if (memberId === account) fail('CETVIA_QQ_ROLE_DENIED');
      const memberRole = (await member(target, memberId, options)).role;
      if (memberRole !== 'member' && !(memberRole === 'admin' && botRole === 'owner')) fail('CETVIA_QQ_ROLE_DENIED');
      params.user_id = wire(memberId);
    }
    if (action === 'setGroupBan') params.duration = boundedNumber(input.duration, 0, 2592000);
    if (action === 'setGroupWholeBan' || action === 'setGroupAdmin') params.enable = checkBoolean(input.enabled);
    if (action === 'setGroupCard') params.card = text(input.card, 60, true);
    if (action === 'setGroupName') params.group_name = text(input.name, 60).trim();
    return { action: wireAction, params };
  }

  function send(request, key, options) {
    if (!dispatchWrite) fail('CETVIA_QQ_WRITES_DISABLED');
    if (options.signal?.aborted) fail('CETVIA_QQ_CANCELLED');
    if (options.connectionGeneration !== client.connectionGeneration) fail('CETVIA_QQ_UNAVAILABLE');
    return dispatchWrite({ ...request, key, generation: options.connectionGeneration, signal: options.signal });
  }

  async function sendMessage(message, target, key, options) {
    const result = await send({ action: target.kind === 'group' ? 'send_group_msg' : 'send_private_msg',
      params: { ...target.wire, message } }, key, options);
    const expected = message.filter(item => item.type === 'image').length;
    if (!expected) return result;
    let serverConfirmed = false;
    if (result?.status === 'confirmed' && id(result.messageId, messagePattern) &&
        options.connectionGeneration === client.connectionGeneration && !options.signal?.aborted) {
      try {
        const { packet, view } = await detail(target, result.messageId, options);
        const returned = rawMessage(packet);
        serverConfirmed = view.senderId === account && Array.isArray(returned) && returned.filter(item =>
          item?.type === 'image' && ['file', 'file_id', 'url'].some(key => typeof item.data?.[key] === 'string' && item.data[key].trim())
        ).length === expected && segmentText(returned) === segmentText(message);
      } catch {}
    }
    return { ...result, serverConfirmed };
  }

  return Object.freeze({ async run(action, input = {}, { signal } = {}) {
    if (typeof action !== 'string' || !Object.hasOwn(qqActionDefinitions, action)) fail('CETVIA_QQ_ACTION_UNAVAILABLE');
    const definition = qqActionDefinitions[action];
    if (!shapeMatches(input, Object.keys(definition.inputSchema.properties)) ||
        definition.inputSchema.required.some(key => !Object.hasOwn(input, key)) ||
        (signal !== undefined && !(signal instanceof AbortSignal))) fail();
    if (signal?.aborted) fail('CETVIA_QQ_CANCELLED');
    const writeKey = definition.mutates ? 'cetvia-qq:' + (typeof input.requestId === 'string' && requestPattern.test(input.requestId) ? input.requestId : fail()) : null;
    if (action === 'getCapabilities') return {
      connected: Number.isSafeInteger(client.connectionGeneration), provider, writesEnabled: Boolean(dispatchWrite),
      mediaLibraryConfigured: Boolean(resolveMedia), localUnread: typeof readState?.getUnread === 'function',
      localMarkRead: typeof readState?.markRead === 'function', collectSticker: Boolean(importSticker),
      inlineImageRead: true, momentsPublish: false, profileStatus: false,
    };

    let target;
    if (Object.hasOwn(input, 'kind')) target = conversation(input.kind, input.id);
    else if (input.groupId !== undefined) target = conversation('group', input.groupId);
    else if (action === 'sendPrivate' || action === 'poke') target = conversation('private', input.userId);
    if (Object.hasOwn(moderationActions, action) && !administered.has(target.id)) fail('CETVIA_QQ_SCOPE_DENIED');

    if (action === 'getUnread' || action === 'markRead') {
      if (typeof readState?.[action] !== 'function') fail('CETVIA_QQ_LOCAL_READ_STATE_UNAVAILABLE');
      return readState[action]({ accountId: account, kind: target.kind, id: target.id, signal,
        ...(action === 'markRead' ? { key: writeKey, messageId: checked(input.messageId, messagePattern) } : {}) });
    }
    if (action === 'collectSticker' && !importSticker) fail('CETVIA_QQ_MEDIA_UNAVAILABLE');
    if (definition.mutates && action !== 'collectSticker' && !dispatchWrite) fail('CETVIA_QQ_WRITES_DISABLED');
    const options = await verify(signal);

    if (Object.hasOwn(moderationActions, action)) return send(await admin(action, input, target, options), writeKey, options);
    switch (action) {
      case 'getFriends': return rows(await query('get_friend_list', {}, options))
        .filter(row => privatePeers.has(id(row?.user_id)))
        .map(row => ({ userId: id(row.user_id), nickname: label(row.nickname), remark: label(row.remark) }));
      case 'getGroups': return rows(await query('get_group_list', {}, options))
        .filter(row => groups.has(id(row?.group_id))).map(groupView);
      case 'getGroup': {
        const result = groupView(await query('get_group_info', { ...target.wire, no_cache: true }, options));
        if (result.groupId !== target.id) fail('CETVIA_QQ_SCOPE_MISMATCH');
        return result;
      }
      case 'getMembers':
      case 'getGroupActivity': {
        const members = rows(await query('get_group_member_list', target.wire, options)).map(row => memberView(row, target.id));
        if (action === 'getMembers') return members;
        return { source: 'onebot-member-last-sent', members: members.filter(row => row.lastSentAt !== null && row.lastSentAt > 0)
          .sort((first, second) => second.lastSentAt - first.lastSentAt) };
      }
      case 'getMember': return member(target, input.userId, options);
      case 'getHistory': {
        const count = boundedNumber(input.limit ?? 20, 1, 50);
        const result = await query(target.kind === 'group' ? 'get_group_msg_history' : 'get_friend_msg_history', { ...target.wire, count }, options);
        return rows(result?.messages ?? result, count).map(row => messageView(row, account, target, undefined, true));
      }
      case 'getDetail': return (await detail(target, input.messageId, options)).view;
      case 'getImageBytes':
      case 'collectSticker': {
        const index = boundedNumber(input.index ?? 0, 0, 15);
        const { packet } = await detail(target, input.messageId, options);
        const { bytes, mime } = inlineImage(packet, index, action === 'collectSticker' ? assetLimits.get('sticker') : mediaByteLimit);
        if (action === 'getImageBytes') return { mime, base64: bytes.toString('base64') };
        const name = text(input.name ?? 'QQ 表情', 80).trim();
        if (/[<>:"/\\|?*]/.test(name)) fail();
        if (signal?.aborted) fail('CETVIA_QQ_CANCELLED');
        return importSticker({ bytes, mime, name, ...(input.name === undefined ? {} : { note: name }) });
      }
      case 'getForward': {
        const index = boundedNumber(input.index ?? 0, 0, 15);
        const { packet } = await detail(target, input.messageId, options);
        const message = rawMessage(packet);
        const source = Array.isArray(message) ? message.filter(item => item?.type === 'forward')[index] : null;
        const forwardId = source?.data?.id;
        if (typeof forwardId !== 'string' || !forwardPattern.test(forwardId) || forwardId.includes('://')) fail('CETVIA_QQ_FORWARD_UNAVAILABLE');
        const result = await query('get_forward_msg', { [provider === 'napcat' ? 'message_id' : 'id']: forwardId }, options);
        return rows(result?.messages ?? result, 100).map(row => ({ senderId: id(row?.user_id ?? row?.sender?.user_id),
          nickname: label(row?.sender?.nickname), sentAt: sentAt(row?.time), segments: publicSegments(rawMessage(row)) }));
      }
      case 'sendPrivate':
      case 'sendGroup': return sendMessage(await buildMessage(input.segments, target, options), target, writeKey, options);
      case 'sendForward': {
        if (!Array.isArray(input.messages) || !input.messages.length || input.messages.length > 10) fail();
        const messages = [];
        for (const item of input.messages) {
          if (!shapeMatches(item, Object.keys(scopedMessage))) fail();
          const source = conversation(item.kind, item.id);
          const { view } = await detail(source, item.messageId, options);
          messages.push({ type: 'node', data: { id: view.messageId } });
        }
        return send({ action: target.kind === 'group' ? 'send_group_forward_msg' : 'send_private_forward_msg',
          params: { ...target.wire, messages } }, writeKey, options);
      }
      case 'revoke': {
        const { view } = await detail(target, input.messageId, options);
        if (view.senderId !== account) fail('CETVIA_QQ_ROLE_DENIED');
        return send({ action: 'delete_msg', params: { ...target.wire, message_id: boundedNumber(Number(view.messageId), -2147483648, 2147483647) } }, writeKey, options);
      }
      case 'poke': {
        const user = target.kind === 'group' ? (await member(target, input.userId, options)).userId : target.id;
        if (user === account) fail('CETVIA_QQ_SCOPE_DENIED');
        return send({ action: target.kind === 'group' ? 'group_poke' : 'friend_poke',
          params: { ...target.wire, user_id: wire(user) } }, writeKey, options);
      }
      case 'addReaction':
      case 'removeReaction': {
        const emoji = checked(input.emojiId, /^[1-9]\d{0,8}$/);
        const { view } = await detail(target, input.messageId, options);
        return send({ action: 'set_msg_emoji_like', params: { ...target.wire,
          message_id: boundedNumber(Number(view.messageId), -2147483648, 2147483647),
          emoji_id: emoji, set: action === 'addReaction' } }, writeKey, options);
      }
      default: fail('CETVIA_QQ_ACTION_UNAVAILABLE');
    }
  } });
}
