import { createHash, timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { isReadOnlyOneBotAction } from '../channels/onebot-client.mjs';
import { isMediaCacheKey, isSnowLumaReadAction, snowLumaReadParams } from '../channels/snowluma-read.mjs';
import { createQqOneBotService } from '../channels/qq-onebot-service.mjs';
import { isOneBotSendAction } from '../channels/onebot-delivery.mjs';
import { attachQqForwardWebSocket } from './forward-websocket.mjs';
import { GatewaySendError } from './send-controller.mjs';
import { VoiceTranscriptionError } from './voice-transcription.mjs';

export const ONEBOT_HTTP_READ_ACTIONS = Object.freeze([
  'get_login_info', 'get_status', 'get_version_info', 'can_send_image', 'can_send_record', 'get_friend_list', 'get_stranger_info',
  'get_group_list', 'get_group_info', 'get_group_member_list', 'get_group_member_info',
  'get_group_honor_info', 'get_group_system_msg', 'get_group_admin_settings', 'get_group_tags',
  'get_group_admin_permissions', 'get_group_root_files', 'get_group_files_by_folder',
  '_get_group_notice',
  'get_friend_msg_history', 'get_group_msg_history', 'get_msg', 'get_forward_msg', 'get_image', 'get_record',
  'fetch_custom_face', 'fetch_custom_face_detail', 'fetch_face_entity'
]);
const READ_ACTIONS = new Set(ONEBOT_HTTP_READ_ACTIONS);
const GROUP_NOTICE = '_get_group_notice';
const GROUP_NOTICE_PROVIDERS = new Set(['snowluma', 'neronet']);
const VOICE_ACTION = 'fetch_ptt_text';
const BRIDGE_SEND_ACTION = 'whale_dispatch_qq';
const RECORD_LIMITS = new Map([
  ['get_friend_msg_history', 100], ['get_group_msg_history', 100],
  ['fetch_custom_face', 500], ['fetch_custom_face_detail', 500]
]);
const QQ_ROUTES = Object.freeze({
  '/api/qq/profile': 'profile',
  '/api/qq/friends': 'friends',
  '/api/qq/groups': 'groups',
  '/api/qq/group': 'groupInfo',
  '/api/qq/group/members': 'groupMembers',
  '/api/qq/group/member': 'groupMember',
  '/api/qq/messages': 'recentMessages',
  '/api/qq/message': 'message',
  '/api/qq/message/file-link': 'fileLink',
  '/api/qq/forward': 'forward'
});
const MAX_BODY_BYTES = 16 * 1024;
const MAX_SEND_BYTES = 4 * 1024 * 1024;
const MAX_CONCURRENT = 16;
const HOST = '127.0.0.1';
const ID = /^[1-9]\d{0,31}$/;
const UI_FILES = [
  ['/ui', 'index.html', 'text/html; charset=utf-8'],
  ['/ui/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/ui/app.js', 'app.js', 'text/javascript; charset=utf-8']
];
const UI_POLICY = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; " +
  "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

class HttpReadError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

const invalidBody = () => new HttpReadError(400, 'INVALID_PARAMETERS');
const tokenDigest = value => createHash('sha256').update(value).digest();

function recordMetadata(data, cacheKey) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new HttpReadError(502, 'UPSTREAM_READ_FAILED');
  // SnowLuma provides a download reference. The local gateway only relays
  // its metadata, never an upstream local path or inline audio payload.
  let url = '';
  if (typeof data.url === 'string' && data.url.length <= 4096) {
    try {
      const remote = new URL(data.url);
      if (remote.protocol === 'https:' && !remote.username && !remote.password) url = remote.href;
    } catch {}
  }
  const size = typeof data.file_size === 'number' && Number.isSafeInteger(data.file_size) ? String(data.file_size) : data.file_size;
  return { file: url || cacheKey, url, file_size: typeof size === 'string' && /^\d{1,20}$/.test(size) ? size : '0',
    file_name: isMediaCacheKey(data.file_name) ? data.file_name : cacheKey };
}

function reply(res, status, body, headers = {}) {
  if (res.destroyed) return;
  const json = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store',
    'x-content-type-options': 'nosniff', ...headers });
  res.end(json);
}

function failed(res, status, code, headers) {
  reply(res, status, { status: 'failed', retcode: status, data: null, message: code }, headers);
}

function parameterRecord(entries) {
  const record = Object.create(null);
  for (const [key, value] of entries) {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,79}$/.test(key) || key === 'access_token' ||
        ['constructor', 'prototype', 'signal'].includes(key) || Object.hasOwn(record, key)) throw invalidBody();
    record[key] = value;
  }
  return record;
}

async function readParameters(req, url, maxBytes) {
  const query = [...url.searchParams];
  if (req.method === 'GET') {
    if (Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding']) throw invalidBody();
    return parameterRecord(query);
  }
  if (Number(req.headers['content-length']) > maxBytes) {
    throw new HttpReadError(413, 'BODY_TOO_LARGE');
  }
  const chunks = [];
  let bytes = 0;
  // Detached iteration lets us send a 413 before closing a chunked request.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > maxBytes) throw new HttpReadError(413, 'BODY_TOO_LARGE');
    chunks.push(chunk);
  }
  if (!bytes) return parameterRecord(query);
  const body = Buffer.concat(chunks, bytes).toString('utf8');
  const type = String(req.headers['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
  if (type === 'application/x-www-form-urlencoded') return parameterRecord([...query, ...new URLSearchParams(body)]);
  if (type !== 'application/json') throw new HttpReadError(415, 'UNSUPPORTED_CONTENT_TYPE');
  let parsed;
  try { parsed = JSON.parse(body); } catch { throw invalidBody(); }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalidBody();
  return parameterRecord([...query, ...Object.entries(parsed)]);
}

async function wireRead(client, expected, action, params, signal, provider = 'snowluma') {
  if (!READ_ACTIONS.has(action)) throw new HttpReadError(404, 'ACTION_NOT_AVAILABLE');
  if (action === GROUP_NOTICE) {
    if (!GROUP_NOTICE_PROVIDERS.has(provider)) throw new HttpReadError(404, 'ACTION_NOT_AVAILABLE');
    const count = params.count === undefined ? undefined : integer(params.count);
    if (Object.keys(params).some(key => key !== 'group_id' && key !== 'count') ||
        !['string', 'number'].includes(typeof params.group_id) || !ID.test(String(params.group_id)) ||
        (count !== undefined && (!Number.isSafeInteger(count) || count < 1 || count > 50))) throw invalidBody();
    params = { group_id: params.group_id, ...(provider === 'neronet' && count !== undefined ? { count } : {}) };
  }
  const limit = RECORD_LIMITS.get(action);
  if (limit && Object.hasOwn(params, 'count')) {
    const count = integer(params.count);
    const minimum = action.startsWith('fetch_custom_face') ? 0 : 1;
    if (!Number.isSafeInteger(count) || count < minimum || count > limit) throw invalidBody();
  }
  for (const key of ['user_id', 'group_id', 'message_id', 'id', 'message_seq']) {
    if (typeof params[key] === 'number' && !Number.isSafeInteger(params[key])) throw invalidBody();
  }
  if (action === 'get_image' && (Object.keys(params).length !== 1 || !isMediaCacheKey(params.file ?? params.file_id))) {
    throw invalidBody();
  }
  if (isSnowLumaReadAction(action)) {
    params = snowLumaReadParams(action, params);
    if (params === null) throw invalidBody();
  }
  if (action === 'get_forward_msg' && provider === 'napcat' && Object.hasOwn(params, 'id') &&
      !Object.hasOwn(params, 'message_id')) {
    params = { message_id: params.id };
  }
  const connectionGeneration = client.connectionGeneration;
  if (connectionGeneration == null) throw new HttpReadError(503, 'UPSTREAM_UNAVAILABLE');
  const options = { signal, connectionGeneration };
  const identity = await client.call('get_login_info', {}, options);
  if (String(identity?.user_id) !== expected) throw new HttpReadError(502, 'ACCOUNT_MISMATCH');
  if (action === 'get_login_info') return identity;
  const result = await client.call(action, params, options);
  return action === 'get_record' ? recordMetadata(result, params.file ?? params.file_id) : result;
}

function integer(value) {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
}

function typedParameters(params, signal) {
  const options = { ...params, signal };
  if (Object.hasOwn(params, 'limit')) options.limit = integer(params.limit);
  if (Object.hasOwn(params, 'index')) options.index = integer(params.index);
  if (params.noCache === 'true' || params.noCache === 'false') options.noCache = params.noCache === 'true';
  return options;
}

function rootAction(params) {
  if (Object.keys(params).some(key => key !== 'action' && key !== 'params')) throw invalidBody();
  const data = params.params === undefined ? {} : params.params;
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw invalidBody();
  return { action: params.action, params: parameterRecord(Object.entries(data)) };
}

function classify(error) {
  if (error instanceof HttpReadError) return error;
  if (error instanceof GatewaySendError || error instanceof VoiceTranscriptionError) return new HttpReadError(error.status, error.code);
  const code = typeof error?.code === 'string' ? error.code : '';
  if (['NOT_CONNECTED', 'DISCONNECTED', 'SOCKET_ERROR', 'CONNECTION_CHANGED', 'STOPPED', 'UPSTREAM_UNAVAILABLE'].includes(code)) {
    return new HttpReadError(503, 'UPSTREAM_UNAVAILABLE');
  }
  if (code === 'REQUEST_TIMEOUT') return new HttpReadError(504, 'UPSTREAM_TIMEOUT');
  if (code === 'ACCOUNT_MISMATCH') return new HttpReadError(502, 'ACCOUNT_MISMATCH');
  if (code === 'QQ_GATEWAY_SCOPE_MISMATCH') return new HttpReadError(403, code);
  if (code === 'QQ_ACTION_NOT_AVAILABLE' || code === 'QQ_FILE_NOT_FOUND') return new HttpReadError(404, code);
  if (code === 'INVALID_QQ_FILE_INDEX') return invalidBody();
  if (/^INVALID_(?:PARAM|REQUEST|QQ_(?:ACCOUNT_ID|GROUP_ID|USER_ID|MESSAGE_ID|FORWARD_ID|HISTORY_LIMIT|CONVERSATION_KIND|QUERY_OPTIONS|QUERY_SIGNAL))/.test(code)) {
    return invalidBody();
  }
  return new HttpReadError(502, 'UPSTREAM_READ_FAILED');
}

// Local OneBot routes share one dispatcher. Writes require an explicit sender
// controller with a shared Outbox and its own upstream connection.
export async function startQqReadHttp({ client, accountId, accessToken, provider = 'snowluma', port = 3222,
  events, sender, voiceTranscription, getIntegrationState } = {}) {
  if (client?.readOnly !== true || typeof client.call !== 'function' || typeof accountId !== 'string' || !ID.test(accountId) ||
      typeof accessToken !== 'string' || !/^[a-zA-Z0-9._~-]{16,256}$/.test(accessToken) ||
      !Number.isInteger(port) || port < 0 || port > 65535 ||
      (sender !== undefined && typeof sender?.send !== 'function') ||
      (voiceTranscription !== undefined && (provider !== 'snowluma' || typeof voiceTranscription?.transcribe !== 'function')) ||
      (events !== undefined && (typeof events?.subscribeEvents !== 'function' || typeof events?.getVerifiedGeneration !== 'function')) ||
      (getIntegrationState !== undefined && typeof getIntegrationState !== 'function') ||
      ONEBOT_HTTP_READ_ACTIONS.some(action => !isReadOnlyOneBotAction(action))) {
    throw new TypeError('Invalid local QQ read gateway configuration');
  }
  const service = createQqOneBotService({ client, accountId, provider });
  const uiFiles = new Map(await Promise.all(UI_FILES.map(async ([route, file, type]) => [route, {
    type, bytes: await readFile(new URL(`public/${file}`, import.meta.url))
  }])));
  const expectedToken = tokenDigest(accessToken);
  const snowlumaReadExtensions = provider === 'snowluma' && client.snowlumaReadExtensions === true;
  const canSend = action => sender !== undefined && isOneBotSendAction(action) && (sender.allowsAction?.(action) ?? true);
  const canCall = action => (READ_ACTIONS.has(action) && (snowlumaReadExtensions || !isSnowLumaReadAction(action)) &&
    (action !== GROUP_NOTICE || GROUP_NOTICE_PROVIDERS.has(provider))) ||
    canSend(action) || (sender !== undefined && action === BRIDGE_SEND_ACTION) ||
    (voiceTranscription !== undefined && action === VOICE_ACTION);
  async function callAction({ action, params, signal, generation, requestId, transport = 'ws' }) {
    try {
      if (!canCall(action)) throw new HttpReadError(404, 'ACTION_NOT_AVAILABLE');
      if (generation !== undefined && (generation === null || events.getVerifiedGeneration() !== generation)) {
        throw new HttpReadError(503, 'UPSTREAM_UNAVAILABLE');
      }
      let values = parameterRecord(Object.entries(params));
      if (action === BRIDGE_SEND_ACTION) {
        if (values.account_id !== accountId || Object.keys(values).some(key => !['account_id', 'action', 'params'].includes(key))) {
          throw invalidBody();
        }
        const wrapped = rootAction({ action: values.action, params: values.params });
        if (!canSend(wrapped.action)) throw new HttpReadError(404, 'ACTION_NOT_AVAILABLE');
        action = wrapped.action;
        values = wrapped.params;
      }
      if (isOneBotSendAction(action)) return await sender.send({ action, params: values, signal, requestId,
        isCurrent: generation === undefined ? undefined : () => events.getVerifiedGeneration() === generation });
      if (Buffer.byteLength(JSON.stringify(values)) > MAX_BODY_BYTES) throw new HttpReadError(413, 'BODY_TOO_LARGE');
      if (action === VOICE_ACTION) return await voiceTranscription.transcribe({ params: values, signal,
        isCurrent: generation === undefined ? undefined : () => events.getVerifiedGeneration() === generation });
      return await wireRead(client, accountId, action, values, signal, provider);
    } catch (error) {
      // The WS handler translates these codes into OneBot reply envelopes.
      if (transport === 'http') throw error;
      throw classify(error);
    }
  }
  let inFlight = 0;
  const server = createServer({ requestTimeout: 15000, headersTimeout: 7000 }, async (req, res) => {
    const host = `${HOST}:${server.address()?.port}`;
    const origin = req.headers.origin;
    if (req.headers.host !== host || (origin !== undefined && origin !== `http://${host}`)) {
      failed(res, 403, 'LOOPBACK_ORIGIN_REQUIRED');
      return;
    }
    let url;
    try {
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) throw new Error();
      url = new URL(req.url, `http://${host}`);
      if (url.origin !== `http://${host}`) throw new Error();
    } catch { failed(res, 400, 'INVALID_REQUEST'); return; }
    const asset = req.method === 'GET' && uiFiles.get(url.pathname === '/ui/' ? '/ui' : url.pathname);
    if (asset) {
      res.writeHead(200, { 'content-type': asset.type, 'content-length': asset.bytes.length,
        'cache-control': 'no-store', 'content-security-policy': UI_POLICY,
        'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' });
      res.end(asset.bytes);
      return;
    }
    const match = /^Bearer ([a-zA-Z0-9._~-]{16,256})$/i.exec(req.headers.authorization ?? '');
    if (!match || !timingSafeEqual(tokenDigest(match[1]), expectedToken)) {
      failed(res, 401, 'AUTH_REQUIRED', { 'www-authenticate': 'Bearer' });
      return;
    }
    if (req.method !== 'GET' && req.method !== 'POST') { failed(res, 405, 'METHOD_NOT_ALLOWED', { allow: 'GET, POST' }); return; }

    if (url.pathname === '/healthz' && req.method === 'GET') {
      const health = { upstreamConnected: client.connectionGeneration != null };
      if (events) health.upstreamVerified = events.getVerifiedGeneration() != null;
      if (sender) health.sendingConfigured = true;
      if (voiceTranscription) health.voiceTranscriptionConfigured = true;
      if (getIntegrationState) {
        try { health.integrations = getIntegrationState(); } catch { health.integrations = { available: false }; }
      }
      reply(res, 200, { status: 'ok', retcode: 0, data: health });
      return;
    }
    const method = Object.hasOwn(QQ_ROUTES, url.pathname) ? QQ_ROUTES[url.pathname] : null;
    const action = /^\/([a-z][a-z0-9_]{0,63}|_(?:get|send|del)_group_notice)\/?$/.exec(url.pathname)?.[1];
    const envelope = url.pathname === '/' && req.method === 'POST';
    if (!method && !envelope && !canCall(action)) { failed(res, 404, 'ACTION_NOT_AVAILABLE'); return; }
    if (req.method === 'GET' && !method && (isOneBotSendAction(action) || action === VOICE_ACTION || action === BRIDGE_SEND_ACTION)) {
      failed(res, 405, 'METHOD_NOT_ALLOWED', { allow: 'POST' }); return;
    }
    if (inFlight >= MAX_CONCURRENT) { failed(res, 503, 'REQUEST_LIMIT'); return; }

    const abort = new AbortController();
    res.once('close', () => abort.abort());
    inFlight++;
    try {
      const maySend = sender && (envelope || isOneBotSendAction(action) || action === BRIDGE_SEND_ACTION);
      const params = await readParameters(req, url, maySend ? MAX_SEND_BYTES : MAX_BODY_BYTES);
      let data;
      if (method) data = await service[method](typedParameters(params, abort.signal));
      else {
        const read = envelope ? rootAction(params) : { action, params };
        data = await callAction({ action: read.action, params: read.params, signal: abort.signal,
          requestId: req.headers['idempotency-key'], transport: 'http' });
      }
      reply(res, 200, { status: 'ok', retcode: 0, data: data ?? null });
    } catch (error) {
      const { status, code } = classify(error);
      failed(res, status, code, status === 413 ? { connection: 'close' } : undefined);
    } finally { inFlight--; }
  });
  const ws = events && attachQqForwardWebSocket(server, { ...events, accountId, accessToken, callAction,
    isActionAllowed: canCall, maxPayloadBytes: sender ? MAX_SEND_BYTES : MAX_BODY_BYTES });
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, HOST, () => { server.removeListener('error', reject); resolve(); });
    });
  } catch (error) {
    await ws?.close();
    throw error;
  }
  let closing;
  return {
    url: `http://${HOST}:${server.address().port}`,
    close() {
      closing ??= Promise.resolve(ws?.close()).then(() => new Promise((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      }));
      return closing;
    }
  };
}
