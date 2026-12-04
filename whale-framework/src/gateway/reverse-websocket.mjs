import { WebSocket } from 'ws';

const QQ_ID = /^[1-9]\d{0,31}$/;
const TOKEN = /^[A-Za-z0-9._~-]{16,256}$/;
const LOOPBACK_URL = /^wss?:\/\/(?:127\.0\.0\.1|\[::1\])(?=[:/]|$)/;
const EVENT_TYPES = new Set(['message', 'message_sent', 'meta_event', 'notice', 'request']);
const REPLY_STATUSES = new Set(['ok', 'failed', 'async']);
const MAX_FRAME_BYTES = 4 * 1024 * 1024;
const MAX_BUFFERED_BYTES = 2 * MAX_FRAME_BYTES;
const HANDSHAKE_MS = 5000;
const GENERATION_CHECK_MS = 250;

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function localEndpoint(value, gateway) {
  if (typeof value !== 'string' || !LOOPBACK_URL.test(value) || /[?#\s\\]/u.test(value)) {
    throw new TypeError('Invalid reverse WebSocket endpoint');
  }
  const url = new URL(value);
  if (!['ws:', 'wss:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash ||
      (gateway && (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1' || url.pathname !== '/'))) {
    throw new TypeError('Invalid reverse WebSocket endpoint');
  }
  return url;
}

function parse(raw, binary) {
  if (binary) return null;
  try {
    const packet = JSON.parse(raw.toString('utf8'));
    return object(packet) ? packet : null;
  } catch { return null; }
}

function serialize(packet, maxBytes = MAX_FRAME_BYTES) {
  try {
    const frame = JSON.stringify(packet);
    const bytes = Buffer.byteLength(frame);
    return bytes <= maxBytes ? { frame, bytes } : null;
  } catch { return null; }
}

function terminate(connection) {
  if (!connection || connection.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise(resolve => { connection.once('close', resolve); connection.terminate(); });
}

// This hops through the existing local gateway rather than dispatching actions
// directly. Each recipient connection owns a dedicated gateway connection, so
// action responses cannot move to the next recipient after reconnecting.
export function startQqReverseWebSocket({ targetUrl, targetAccessToken, gatewayUrl, gatewayAccessToken, accountId,
  getVerifiedGeneration, role = 'Universal', maxActionBytes = 16 * 1024,
  reconnectMinMs = 500, reconnectMaxMs = 10_000 } = {}) {
  const target = localEndpoint(targetUrl, false);
  const gateway = localEndpoint(gatewayUrl, true);
  if (target.origin === gateway.origin || typeof accountId !== 'string' || !QQ_ID.test(accountId) ||
      typeof targetAccessToken !== 'string' || !TOKEN.test(targetAccessToken) ||
      typeof gatewayAccessToken !== 'string' || !TOKEN.test(gatewayAccessToken) || targetAccessToken === gatewayAccessToken ||
      role !== 'Universal' || typeof getVerifiedGeneration !== 'function' || !Number.isSafeInteger(maxActionBytes) ||
      maxActionBytes < 1 || maxActionBytes > MAX_FRAME_BYTES || !Number.isSafeInteger(reconnectMinMs) ||
      !Number.isSafeInteger(reconnectMaxMs) || reconnectMinMs < 25 || reconnectMaxMs < reconnectMinMs || reconnectMaxMs > 60_000) {
    throw new TypeError('Invalid reverse WebSocket configuration');
  }

  const numericAccount = Number(accountId);
  const selfId = Number.isSafeInteger(numericAccount) ? numericAccount : accountId;
  const common = { handshakeTimeout: HANDSHAKE_MS, perMessageDeflate: false, followRedirects: false };
  const localOptions = { ...common, maxPayload: MAX_FRAME_BYTES, headers: { authorization: `Bearer ${gatewayAccessToken}` } };
  const targetOptions = { ...common, maxPayload: maxActionBytes, headers: { authorization: `Bearer ${targetAccessToken}`,
    'X-Self-ID': accountId, 'X-Client-Role': role } };
  const retiring = new Set();
  let active, retryTimer, closing, stopped = false;
  let failures = 0, attempts = 0, opened = 0, lastCode = null;

  function verified() {
    try {
      const generation = getVerifiedGeneration();
      return Number.isSafeInteger(generation) && generation > 0 ? generation : null;
    } catch { return null; }
  }

  function isCurrent(pair) {
    return !stopped && active === pair && pair.generation === verified();
  }

  function closePair(pair) {
    if (!pair) return Promise.resolve();
    clearTimeout(pair.localDeadline);
    const completion = Promise.all([terminate(pair.local), terminate(pair.target)]);
    retiring.add(completion);
    void completion.finally(() => retiring.delete(completion));
    return completion;
  }

  function retry() {
    if (stopped || retryTimer !== undefined) return;
    const delay = Math.min(reconnectMaxMs, reconnectMinMs * 2 ** Math.min(failures++, 16));
    retryTimer = setTimeout(() => { retryTimer = undefined; start(); }, delay);
    retryTimer.unref();
  }

  function end(pair, code) {
    if (active !== pair) return;
    active = undefined;
    lastCode = code;
    void closePair(pair).then(retry);
  }

  function send(pair, connection, encoded) {
    if (!isCurrent(pair)) { end(pair, 'UPSTREAM_CHANGED'); return; }
    if (!encoded || connection?.readyState !== WebSocket.OPEN) return;
    if (connection.bufferedAmount + encoded.bytes > MAX_BUFFERED_BYTES) { end(pair, 'BACKPRESSURE'); return; }
    try {
      connection.send(encoded.frame, error => { if (error) end(pair, 'TRANSPORT_FAILED'); });
    } catch { end(pair, 'TRANSPORT_FAILED'); }
  }

  function fromTarget(pair, raw, binary) {
    if (!isCurrent(pair)) { end(pair, 'UPSTREAM_CHANGED'); return; }
    const request = parse(raw, binary);
    const encoded = request && typeof request.action === 'string' && serialize(request, maxActionBytes);
    if (!encoded) {
      const echo = request && Object.hasOwn(request, 'echo') ? { echo: request.echo } : {};
      const error = { status: 'failed', retcode: 1400, data: null, message: 'INVALID_REQUEST' };
      send(pair, pair.target, serialize({ ...error, ...echo }) ?? serialize(error));
      return;
    }
    send(pair, pair.local, encoded);
  }

  function connectTarget(pair) {
    clearTimeout(pair.localDeadline);
    try { pair.target = new WebSocket(target.href, targetOptions); }
    catch { end(pair, 'TARGET_UNAVAILABLE'); return; }
    pair.target.on('error', () => end(pair, 'TARGET_UNAVAILABLE'));
    pair.target.once('close', () => end(pair, 'TARGET_DISCONNECTED'));
    pair.target.on('message', (raw, binary) => fromTarget(pair, raw, binary));
    pair.target.once('open', () => {
      if (!isCurrent(pair)) { end(pair, 'UPSTREAM_CHANGED'); return; }
      opened++;
      failures = 0;
      lastCode = null;
      send(pair, pair.target, serialize({ time: Math.floor(Date.now() / 1000), self_id: selfId,
        post_type: 'meta_event', meta_event_type: 'lifecycle', sub_type: 'connect' }));
    });
  }

  function fromGateway(pair, raw, binary) {
    if (!isCurrent(pair)) { end(pair, 'UPSTREAM_CHANGED'); return; }
    const packet = parse(raw, binary);
    if (!packet) return;
    const event = EVENT_TYPES.has(packet.post_type) && (packet.self_id === selfId || packet.self_id === accountId) &&
      !['action', 'echo', 'retcode'].some(key => Object.hasOwn(packet, key));
    const lifecycle = event && packet.post_type === 'meta_event' && packet.meta_event_type === 'lifecycle';
    if (!pair.target) {
      if (lifecycle && packet.sub_type === 'connect') connectTarget(pair);
      return;
    }
    if (lifecycle) return;
    const response = !Object.hasOwn(packet, 'post_type') && REPLY_STATUSES.has(packet.status) && Number.isSafeInteger(packet.retcode);
    if (event || response) send(pair, pair.target, serialize(packet));
  }

  function start() {
    if (stopped) return;
    const generation = verified();
    if (generation === null) { lastCode = 'UPSTREAM_UNAVAILABLE'; retry(); return; }
    attempts++;
    const pair = { generation };
    active = pair;
    try {
      pair.local = new WebSocket(gateway.href, { ...localOptions,
        headers: { ...localOptions.headers, 'X-Whale-Upstream-Generation': String(generation) } });
    }
    catch { end(pair, 'GATEWAY_UNAVAILABLE'); return; }
    pair.local.on('error', () => end(pair, 'GATEWAY_UNAVAILABLE'));
    pair.local.once('close', () => end(pair, 'GATEWAY_DISCONNECTED'));
    pair.local.on('message', (raw, binary) => fromGateway(pair, raw, binary));
    pair.localDeadline = setTimeout(() => end(pair, 'GATEWAY_NOT_VERIFIED'), HANDSHAKE_MS);
    pair.localDeadline.unref();
  }

  const guard = setInterval(() => {
    if (active && !isCurrent(active)) end(active, 'UPSTREAM_CHANGED');
  }, GENERATION_CHECK_MS);
  guard.unref();
  start();
  return Object.freeze({
    state() {
      return { connected: !stopped && active?.target?.readyState === WebSocket.OPEN && isCurrent(active),
        stopped, attempts, opened, lastCode };
    },
    close() {
      if (closing) return closing;
      stopped = true;
      clearTimeout(retryTimer);
      clearInterval(guard);
      const pair = active;
      active = undefined;
      closePair(pair);
      closing = Promise.all([...retiring]).then(() => {});
      return closing;
    }
  });
}
