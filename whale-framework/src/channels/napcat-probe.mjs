import { OneBotClient, OneBotClientError } from './onebot-client.mjs';

const QQ_ID = /^[1-9]\d{0,31}$/;
const SHORT_ID = /^-?[1-9]\d{0,9}$/;
const MAX_FORWARD_LOOKUPS = 3;

function fail(code) {
  throw new OneBotClientError(code);
}

function qqId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && QQ_ID.test(value) ? value : null;
}

function isShortId(value) {
  if (typeof value === 'string' && SHORT_ID.test(value)) value = Number(value);
  return Number.isInteger(value) && value !== 0 && value >= -2147483648 && value <= 2147483647;
}

function checkedEndpoint(url, listenSeconds) {
  let endpoint;
  try { endpoint = new URL(url); } catch { fail('INVALID_NAPCAT_ENDPOINT'); }
  if (!['ws:', 'wss:'].includes(endpoint.protocol) || !['127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      (listenSeconds && /^\/api\/?$/.test(endpoint.pathname))) fail('INVALID_NAPCAT_ENDPOINT');
  return endpoint.href;
}

function messageSummary(status = 'checked') {
  return { status, messages: 0, usableMessageIds: 0, arrayMessages: 0, stringMessages: 0, invalidMessages: 0, inlineForwards: 0,
    segments: { reply: { seen: 0, usable: 0 }, image: { seen: 0, usable: 0 },
      record: { seen: 0, usable: 0 }, forward: { seen: 0, usable: 0 } } };
}

function hasForwardRows(rows) {
  return Array.isArray(rows) && rows.length > 0 && rows.every(row => Array.isArray(row?.message));
}

function countMessage(summary, packet, lookupIds) {
  summary.messages++;
  const { message, message_id: messageId } = packet;
  if (isShortId(messageId)) summary.usableMessageIds++;
  if (typeof message === 'string') { summary.stringMessages++; return; }
  if (!Array.isArray(message)) { summary.invalidMessages++; return; }
  summary.arrayMessages++;
  let invalid = false;
  for (const segment of message) {
    const { type, data } = segment ?? {};
    if (typeof type !== 'string' || !type || !data || typeof data !== 'object' || Array.isArray(data)) {
      invalid = true;
      continue;
    }
    if (!Object.hasOwn(summary.segments, type)) continue;
    const count = summary.segments[type];
    count.seen++;
    if (type === 'reply') {
      if (isShortId(data.id)) count.usable++;
    } else if (type === 'forward') {
      const validId = typeof data.id === 'string' && QQ_ID.test(data.id);
      const inline = hasForwardRows(data.content);
      if (validId || inline) count.usable++;
      if (inline) summary.inlineForwards++;
      else if (validId && lookupIds && lookupIds.size < MAX_FORWARD_LOOKUPS) lookupIds.add(data.id);
    } else if (typeof data.file === 'string' && data.file.trim()) {
      count.usable++;
    }
  }
  if (invalid) summary.invalidMessages++;
}

function matchesPrivate(packet, account, peer, history = false) {
  const sender = qqId(packet?.user_id ?? packet?.sender?.user_id);
  if (!packet || packet.message_type !== 'private' || packet.group_id != null || packet.sub_type === 'group' ||
      (sender !== peer && (!history || sender !== account))) return false;
  const expectedType = sender === account ? 'message_sent' : 'message';
  // NapCat puts the dialog peer in target_id on live private events. History
  // rows from the same conversation normally omit target_id entirely.
  return (packet.post_type === expectedType || (history && packet.post_type == null)) &&
    (qqId(packet.self_id) === account || (history && packet.self_id == null)) &&
    (packet.sender?.user_id == null || qqId(packet.sender.user_id) === sender) &&
    (packet.target_id == null || qqId(packet.target_id) === peer);
}

async function readHistory(client, account, peer, count, options, lookupIds) {
  let result;
  try {
    result = await client.call('get_friend_msg_history', {
      user_id: peer, count, disable_get_url: true, parse_mult_msg: true
    }, options);
  } catch (error) {
    if (error.code === 'API_REJECTED') return messageSummary('unavailable');
    throw error;
  }
  const rows = result?.messages;
  if (!Array.isArray(rows) || rows.length > count) fail('INVALID_HISTORY_PAGE');
  const summary = messageSummary();
  for (const row of rows) {
    if (!matchesPrivate(row, account, peer, true)) fail('HISTORY_SCOPE_MISMATCH');
    countMessage(summary, row, lookupIds);
  }
  return summary;
}

async function checkForwardReferences(client, lookupIds, options) {
  const counts = { requested: lookupIds.size, resolved: 0, unavailable: 0 };
  for (const id of lookupIds) {
    let result;
    try { result = await client.call('get_forward_msg', { message_id: id }, options); }
    catch (error) { if (error.code !== 'API_REJECTED') throw error; }
    if (hasForwardRows(result?.messages)) counts.resolved++;
    else counts.unavailable++;
  }
  return counts;
}

async function listenPrivate(client, account, peer, seconds) {
  if (!client.isConnected) fail('DISCONNECTED');
  const summary = messageSummary();
  let timer, removeClose, removeMessage;
  try {
    await new Promise((resolve, reject) => {
      removeClose = client.on('close', ({ code }) => reject(new OneBotClientError(code)));
      removeMessage = client.on('message', packet => {
        if (matchesPrivate(packet, account, peer)) countMessage(summary, packet);
      });
      timer = setTimeout(resolve, seconds * 1000);
    });
    return summary;
  } finally {
    clearTimeout(timer);
    removeClose?.();
    removeMessage?.();
  }
}

export async function probeNapCat({ url, accessToken, accountId, peerId, historyCount = 0, listenSeconds = 0,
  checkForwards = false } = {}) {
  if (!Number.isInteger(historyCount) || historyCount < 0 || historyCount > 20 ||
      !Number.isInteger(listenSeconds) || listenSeconds < 0 || listenSeconds > 30 ||
      typeof checkForwards !== 'boolean' || (checkForwards && !historyCount)) fail('INVALID_NAPCAT_OPTIONS');
  const endpoint = checkedEndpoint(url, listenSeconds);
  if (typeof accessToken !== 'string' || !accessToken.trim()) fail('NAPCAT_TOKEN_REQUIRED');
  const account = qqId(accountId), peer = qqId(peerId);
  if (!account) fail('NAPCAT_ACCOUNT_REQUIRED');
  if ((historyCount || listenSeconds) && (!peer || peer === account)) fail('NAPCAT_PEER_REQUIRED');

  const client = new OneBotClient({ connection: () => ({ url: endpoint, accessToken }), expectedSelfId: account,
    readOnly: true, reconnect: false, connectTimeoutMs: 5000, requestTimeoutMs: 5000 });
  try {
    await client.start();
    const options = { connectionGeneration: client.connectionGeneration };
    const info = await client.call('get_version_info', {}, options);
    const version = info?.app_version;
    if (info?.app_name !== 'NapCat.Onebot' || info.protocol_version !== 'v11' ||
        typeof version !== 'string' || !/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)) fail('UNEXPECTED_NAPCAT_GATEWAY');
    await client.call('get_login_info', {}, options);
    const status = await client.call('get_status', {}, options);
    if (typeof status?.online !== 'boolean' || typeof status?.good !== 'boolean') fail('INVALID_NAPCAT_STATUS');
    const lookupIds = checkForwards ? new Set() : null;
    const history = historyCount ? await readHistory(client, account, peer, historyCount, options, lookupIds) : null;
    const forwardLookup = lookupIds ? await checkForwardReferences(client, lookupIds, options) : null;
    const live = listenSeconds ? await listenPrivate(client, account, peer, listenSeconds) : null;
    return { status: 'checked', gateway: { version, online: status.online, good: status.good }, history, live, forwardLookup };
  } finally { client.stop(); }
}
