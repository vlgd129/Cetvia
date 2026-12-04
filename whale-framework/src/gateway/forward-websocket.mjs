import { createHash, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { isReadOnlyOneBotAction } from '../channels/onebot-client.mjs';

const LOOPBACK = '127.0.0.1';
const TOKEN = /^[A-Za-z0-9._~-]{16,256}$/;
const ACCOUNT = /^[1-9]\d{0,31}$/;
const ACTION = /^(?:[a-z][a-z0-9_]{0,63}|_(?:get|send|del)_group_notice)$/;
const REQUEST_ID = /^[A-Za-z0-9_.:/-]{1,160}$/;
const POST_TYPES = new Set(['message', 'message_sent', 'notice', 'request', 'meta_event']);
const ROUTES = new Map([['/', 'all'], ['/api', 'api'], ['/api/', 'api'], ['/event', 'event'], ['/event/', 'event']]);
const MAX_CONNECTIONS = 16;
const MAX_PENDING = 8;
const MAX_REQUEST_BYTES = 16 * 1024;
const MAX_REPLY_BYTES = 4 * 1024 * 1024;
const MAX_BUFFERED_BYTES = 2 * MAX_REPLY_BYTES;
const CALL_TIMEOUT_MS = 30_000;
const PUBLIC_ACTION_ERRORS = new Map([
  ['BODY_TOO_LARGE', 1413], ['INVALID_SEND_PARAMETERS', 1400], ['INVALID_REQUEST_ID', 1400],
  ['SEND_SCOPE_DENIED', 1403], ['INTERACTION_TARGET_UNVERIFIED', 1403],
  ['SEND_QUEUE_FULL', 1503], ['SEND_CANCELLED', 1409],
  ['SEND_OUTCOME_UNKNOWN', 1502], ['SEND_REJECTED', 1502], ['SEND_NOT_SETTLED', 1409],
  ['RUNNER_INACTIVE', 1409], ['RUNNER_CHANGED', 1409], ['SENDER_ALREADY_CLAIMED', 1409],
  ['STALE_SENDER', 1409], ['SEND_IN_PROGRESS', 1409], ['REQUEST_KEY_CONFLICT', 1409],
  ['SEND_CONTROL_UNAVAILABLE', 1503], ['INVALID_VOICE_MESSAGE_ID', 1400],
  ['VOICE_SCOPE_DENIED', 1403], ['VOICE_SEGMENT_NOT_FOUND', 1404], ['VOICE_REQUEST_CANCELLED', 1409],
  ['VOICE_TRANSCRIPTION_CLOSED', 1409], ['VOICE_REQUEST_LIMIT', 1503], ['VOICE_UPSTREAM_UNAVAILABLE', 1503],
  ['VOICE_UPSTREAM_TIMEOUT', 1504], ['VOICE_ACCOUNT_MISMATCH', 1502], ['VOICE_MESSAGE_MISMATCH', 1502],
  ['VOICE_INVALID_RESULT', 1502], ['VOICE_UPSTREAM_REJECTED', 1502], ['VOICE_UPSTREAM_FAILED', 1502]
]);

function digest(value) {
  return createHash('sha256').update(value).digest();
}

function object(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function refuse(socket, status, phrase, headers = '') {
  socket.on('error', () => {});
  socket.end(`HTTP/1.1 ${status} ${phrase}\r\nConnection: close\r\nContent-Length: 0\r\n${headers}\r\n`, () => socket.destroy());
}

function authenticate(req, url, expectedToken) {
  const header = req.headers.authorization;
  const query = url.searchParams.getAll('access_token');
  if (query.length > 1 || (header !== undefined && query.length !== 0)) return false;
  const supplied = header === undefined ? query[0] : /^Bearer ([A-Za-z0-9._~-]{16,256})$/i.exec(header)?.[1];
  return typeof supplied === 'string' && TOKEN.test(supplied) && timingSafeEqual(digest(supplied), expectedToken);
}

function parameters(value) {
  if (!object(value)) return null;
  const result = Object.create(null);
  for (const [key, item] of Object.entries(value)) {
    if (!/^[A-Za-z][A-Za-z0-9_]{0,79}$/.test(key) || ['access_token', 'constructor', 'prototype', 'signal'].includes(key)) return null;
    result[key] = item;
  }
  return result;
}

function serialize(value) {
  try {
    const text = JSON.stringify(value);
    if (typeof text !== 'string') return null;
    const bytes = Buffer.byteLength(text);
    return bytes <= MAX_REPLY_BYTES ? { text, bytes } : null;
  } catch { return null; }
}

function send(socket, frame) {
  if (socket.readyState !== WebSocket.OPEN) return;
  if (socket.bufferedAmount + frame.bytes > MAX_BUFFERED_BYTES) { socket.terminate(); return; }
  socket.send(frame.text, error => { if (error) socket.terminate(); });
}

function failure(retcode, message) {
  return { status: 'failed', retcode, data: null, message };
}

function respond(socket, envelope, request) {
  const echo = request && Object.hasOwn(request, 'echo') ? { echo: request.echo } : {};
  const payload = serialize({ ...envelope, ...echo }) ?? serialize({ ...failure(1502, 'RESPONSE_TOO_LARGE'), ...echo });
  if (payload) send(socket, payload);
  else socket.terminate();
}

function actionFailure(error, signal) {
  const code = error?.code;
  if (PUBLIC_ACTION_ERRORS.has(code)) return failure(PUBLIC_ACTION_ERRORS.get(code), code);
  if (signal.aborted || code === 'REQUEST_TIMEOUT' || error?.status === 504) return failure(1504, 'UPSTREAM_TIMEOUT');
  if (code === 'ACTION_NOT_AVAILABLE' || error?.status === 404) return failure(1404, 'ACTION_NOT_AVAILABLE');
  if (code === 'INVALID_PARAMETERS' || code === 'INVALID_PARAMS' || error?.status === 400) {
    return failure(1400, 'INVALID_PARAMETERS');
  }
  if (code === 'ACCOUNT_MISMATCH') return failure(1502, 'ACCOUNT_MISMATCH');
  if (['NOT_CONNECTED', 'DISCONNECTED', 'SOCKET_ERROR', 'CONNECTION_CHANGED', 'STOPPED', 'UPSTREAM_UNAVAILABLE'].includes(code) ||
      error?.status === 503) return failure(1503, 'UPSTREAM_UNAVAILABLE');
  return failure(1502, 'UPSTREAM_READ_FAILED');
}

// The caller owns the HTTP server and the upstream account verification. The
// subscriber passes the generation captured with each event. callAction must
// honor that same generation and abort signal before issuing upstream reads.
export function attachQqForwardWebSocket(server, { accountId, accessToken, callAction, subscribeEvents, getVerifiedGeneration,
  isActionAllowed = action => isReadOnlyOneBotAction(action, { snowlumaReadExtensions: false }),
  maxPayloadBytes = MAX_REQUEST_BYTES } = {}) {
  if (typeof server?.address !== 'function' || typeof server.on !== 'function' ||
      typeof accountId !== 'string' || !ACCOUNT.test(accountId) || typeof accessToken !== 'string' || !TOKEN.test(accessToken) ||
      typeof callAction !== 'function' || typeof subscribeEvents !== 'function' || typeof getVerifiedGeneration !== 'function' ||
      typeof isActionAllowed !== 'function' || !Number.isSafeInteger(maxPayloadBytes) || maxPayloadBytes < 1 || maxPayloadBytes > MAX_REPLY_BYTES) {
    throw new TypeError('Invalid local QQ WebSocket gateway configuration');
  }
  const expectedToken = digest(accessToken);
  const numericAccount = Number(accountId);
  const selfId = Number.isSafeInteger(numericAccount) ? numericAccount : accountId;
  const ws = new WebSocketServer({ noServer: true, maxPayload: maxPayloadBytes, perMessageDeflate: false });
  const clients = new Map();
  let closed = false;
  let closing;

  function verified() {
    try {
      const generation = getVerifiedGeneration();
      return Number.isSafeInteger(generation) && generation > 0 ? generation : null;
    } catch { return null; }
  }

  function lifecycle(socket, client, generation) {
    if (client.lifecycleGeneration === generation || client.role === 'api') return;
    client.lifecycleGeneration = generation;
    send(socket, serialize({ time: Math.floor(Date.now() / 1000), self_id: selfId,
      post_type: 'meta_event', meta_event_type: 'lifecycle', sub_type: 'connect' }));
  }

  function relay(packet, generation) {
    if (closed || generation == null || generation !== verified() || !object(packet) || !POST_TYPES.has(packet.post_type) ||
        (packet.self_id !== selfId && packet.self_id !== accountId) ||
        ['action', 'echo', 'retcode'].some(field => Object.hasOwn(packet, field))) return;
    const metaLifecycle = packet.post_type === 'meta_event' && packet.meta_event_type === 'lifecycle';
    const frame = metaLifecycle ? null : serialize(packet);
    if (!metaLifecycle && !frame) return;
    for (const [socket, client] of clients) {
      if (client.role === 'api' || (client.pinnedGeneration !== null && client.pinnedGeneration !== generation)) continue;
      lifecycle(socket, client, generation);
      if (frame) send(socket, frame);
    }
  }

  async function processAction(socket, client, raw, binary) {
    if (client.abort.signal.aborted) return;
    let request;
    try { if (!binary) request = JSON.parse(raw.toString('utf8')); } catch {}
    if (!object(request) || typeof request.action !== 'string' || !ACTION.test(request.action)) {
      respond(socket, failure(1400, 'INVALID_REQUEST'), object(request) ? request : undefined);
      return;
    }
    const params = parameters(request.params === undefined ? {} : request.params);
    if (!params) { respond(socket, failure(1400, 'INVALID_PARAMETERS'), request); return; }
    const requestId = request.idempotency_key;
    if (Object.hasOwn(request, 'idempotency_key') && (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))) {
      respond(socket, failure(1400, 'INVALID_IDEMPOTENCY_KEY'), request);
      return;
    }
    if (isActionAllowed(request.action) !== true) { respond(socket, failure(1404, 'ACTION_NOT_AVAILABLE'), request); return; }
    if (client.pending >= MAX_PENDING) { respond(socket, failure(1503, 'REQUEST_LIMIT'), request); return; }
    const generation = verified();
    if (generation === null || (client.pinnedGeneration !== null && client.pinnedGeneration !== generation)) {
      respond(socket, failure(1503, 'UPSTREAM_UNAVAILABLE'), request); return;
    }

    const deadline = AbortSignal.timeout(CALL_TIMEOUT_MS);
    const signal = AbortSignal.any([client.abort.signal, deadline]);
    client.pending++;
    try {
      const data = await callAction({ action: request.action, params, signal, generation, requestId });
      if (client.abort.signal.aborted) return;
      if (deadline.aborted) respond(socket, failure(1504, 'UPSTREAM_TIMEOUT'), request);
      else if (generation !== verified()) respond(socket, failure(1503, 'UPSTREAM_UNAVAILABLE'), request);
      else respond(socket, { status: 'ok', retcode: 0, data: data ?? null }, request);
    } catch (error) {
      if (!client.abort.signal.aborted) respond(socket, actionFailure(error, signal), request);
    } finally { client.pending--; }
  }

  const unsubscribe = subscribeEvents(relay);
  if (typeof unsubscribe !== 'function') throw new TypeError('QQ event subscription must return an unsubscribe function');

  function upgrade(req, socket, head) {
    const address = server.address();
    const host = `${LOOPBACK}:${address?.port}`;
    const origin = req.headers.origin;
    if (address?.address !== LOOPBACK || socket.remoteAddress !== LOOPBACK || req.headers.host !== host ||
        (origin !== undefined && origin !== `http://${host}`)) {
      refuse(socket, 403, 'Forbidden');
      return;
    }
    const role = ROUTES.get(req.url?.split('?', 1)[0]);
    if (!role) { refuse(socket, 404, 'Not Found'); return; }
    let url;
    try { url = new URL(req.url, `http://${host}`); }
    catch { refuse(socket, 400, 'Bad Request'); return; }
    if (url.hash) { refuse(socket, 400, 'Bad Request'); return; }
    if (!authenticate(req, url, expectedToken)) { refuse(socket, 401, 'Unauthorized', 'WWW-Authenticate: Bearer\r\n'); return; }
    if (closed || clients.size >= MAX_CONNECTIONS) { refuse(socket, 503, 'Service Unavailable'); return; }
    const requestedGeneration = req.headers['x-whale-upstream-generation'];
    const pinnedGeneration = requestedGeneration === undefined ? null : Number(requestedGeneration);
    if (requestedGeneration !== undefined && (typeof requestedGeneration !== 'string' || !/^[1-9]\d*$/.test(requestedGeneration) ||
        !Number.isSafeInteger(pinnedGeneration) || pinnedGeneration !== verified())) {
      refuse(socket, 409, 'Conflict'); return;
    }
    try {
      ws.handleUpgrade(req, socket, head, connection => {
        const client = { role, pinnedGeneration, abort: new AbortController(), pending: 0, lifecycleGeneration: null };
        clients.set(connection, client);
        connection.on('error', () => {});
        connection.once('close', () => { client.abort.abort(); clients.delete(connection); });
        if (role !== 'event') connection.on('message', (raw, binary) => {
          void processAction(connection, client, raw, binary).catch(() => connection.terminate());
        });
        const generation = verified();
        if (generation !== null && (pinnedGeneration === null || pinnedGeneration === generation)) lifecycle(connection, client, generation);
      });
    } catch { socket.destroy(); }
  }

  function close() {
    if (closing) return closing;
    closed = true;
    server.off('upgrade', upgrade);
    server.off('close', onServerClose);
    try { unsubscribe(); } catch {}
    for (const [connection, client] of clients) { client.abort.abort(); connection.terminate(); }
    closing = new Promise((resolve, reject) => ws.close(error => error ? reject(error) : resolve()));
    return closing;
  }

  function onServerClose() { void close().catch(() => {}); }
  server.on('upgrade', upgrade);
  server.once('close', onServerClose);
  return Object.freeze({ close });
}
