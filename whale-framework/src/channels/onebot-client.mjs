import { randomUUID } from 'node:crypto';
import { isSnowLumaReadAction, snowLumaReadParams } from './snowluma-read.mjs';

const READ_ACTIONS = new Set([
  'get_login_info', 'get_status', 'get_version_info', 'get_msg', 'get_forward_msg',
  'get_image', 'can_send_image', 'can_send_record', 'get_friend_list', 'get_stranger_info',
  'get_group_list', 'get_group_info', 'get_group_member_list', 'get_group_member_info',
  'get_group_honor_info', 'get_group_system_msg', 'get_group_admin_settings', 'get_group_tags',
  'get_group_admin_permissions', 'get_group_root_files', 'get_group_files_by_folder',
  'get_group_file_url', 'get_private_file_url', 'get_friend_msg_history',
  '_get_group_notice',
  'get_group_msg_history', 'fetch_custom_face', 'fetch_custom_face_detail', 'get_custom_face'
]);
export function isReadOnlyOneBotAction(action, { snowlumaReadExtensions = true } = {}) {
  return READ_ACTIONS.has(action) || (snowlumaReadExtensions && isSnowLumaReadAction(action));
}

export class OneBotClientError extends Error {
  constructor(code, { outcome = 'rejected', retcode } = {}) {
    // Socket/provider messages can contain authenticated URLs or private text.
    super(`OneBot: ${code}`);
    this.name = 'OneBotClientError'; this.code = code; this.outcome = outcome;
    if (retcode !== undefined) this.retcode = retcode;
  }
}
const error = (code, options) => new OneBotClientError(code, options);
function positiveInt(value, name, max) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) throw error(`INVALID_${name}`);
  return value;
}
function accountId(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw error('INVALID_ACCOUNT_ID');
  if (!['string', 'number'].includes(typeof value) || !/^\d+$/.test(String(value))) throw error('INVALID_ACCOUNT_ID');
  return String(value);
}

function applicationName(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(value) && value === value.trim()
    ? value.toLowerCase() : null;
}

// SDK-free OneBot v11 forward-WebSocket client. No bridge, model or tool
// execution is imported. The observer uses immutable read-only mode.
export class OneBotClient {
  #WebSocket; #connection; #expectedSelfId; #expectedApplication; #readOnly; #snowlumaReadExtensions; #reconnect;
  #connectTimeout; #requestTimeout; #maxPending; #maxFrameBytes; #maxQueuedFrames;
  #retryMin; #retryMax; #retryAttempt = 0; #random;
  #socket = null; #attempt = null; #generation = 0; #stopped = true;
  #retryTimer = null; #pending = new Map(); #listeners = new Map();
  #stats = { connected: false, eventCount: 0, responseCount: 0, receivedFrames: 0,
    invalidFrames: 0, ignoredResponses: 0, reconnects: 0, lastPacketAt: null,
    lastEventAt: null, lastHeartbeatAt: null, online: null, good: null, lastError: null };

  constructor({ connection, expectedSelfId, expectedApplication, readOnly = true, snowlumaReadExtensions = false, reconnect = true,
    WebSocketImpl = globalThis.WebSocket, connectTimeoutMs = 10000, requestTimeoutMs = 15000,
    maxPending = 64, maxFrameBytes = 4 * 1024 * 1024, maxQueuedFrames = 256,
    retryMinMs = 500, retryMaxMs = 15000, random = Math.random } = {}) {
    if (typeof connection !== 'function' || typeof WebSocketImpl !== 'function') throw error('INVALID_CONFIGURATION');
    if (typeof readOnly !== 'boolean' || typeof snowlumaReadExtensions !== 'boolean' ||
        typeof reconnect !== 'boolean' || typeof random !== 'function') throw error('INVALID_CONFIGURATION');
    this.#connection = connection; this.#WebSocket = WebSocketImpl;
    this.#expectedSelfId = expectedSelfId == null ? null : accountId(expectedSelfId);
    this.#expectedApplication = applicationName(expectedApplication);
    if (expectedApplication !== undefined && this.#expectedApplication === null) throw error('INVALID_APPLICATION_NAME');
    this.#readOnly = readOnly; this.#reconnect = reconnect; this.#random = random;
    this.#snowlumaReadExtensions = snowlumaReadExtensions;
    this.#connectTimeout = positiveInt(connectTimeoutMs, 'CONNECT_TIMEOUT', 120000);
    this.#requestTimeout = positiveInt(requestTimeoutMs, 'REQUEST_TIMEOUT', 120000);
    this.#maxPending = positiveInt(maxPending, 'MAX_PENDING', 10000);
    this.#maxFrameBytes = positiveInt(maxFrameBytes, 'FRAME_LIMIT', 32 * 1024 * 1024);
    this.#maxQueuedFrames = positiveInt(maxQueuedFrames, 'FRAME_QUEUE', 10000);
    this.#retryMin = positiveInt(retryMinMs, 'RETRY_MIN', 60000);
    this.#retryMax = positiveInt(retryMaxMs, 'RETRY_MAX', 120000);
    if (this.#retryMax < this.#retryMin) throw error('INVALID_RETRY_RANGE');
  }
  get readOnly() { return this.#readOnly; }
  get snowlumaReadExtensions() { return this.#snowlumaReadExtensions; }
  get isConnected() { return this.#stats.connected; }
  get connectionGeneration() { return this.#stats.connected ? this.#generation : null; }
  health() { return { ...this.#stats, readOnly: this.#readOnly, pendingRequests: this.#pending.size, stopped: this.#stopped }; }
  on(type, listener) {
    if (typeof listener !== 'function') throw error('INVALID_LISTENER');
    if (!this.#listeners.has(type)) this.#listeners.set(type, new Set());
    this.#listeners.get(type).add(listener);
    return () => this.#listeners.get(type)?.delete(listener);
  }
  #emit(type, value) {
    for (const listener of this.#listeners.get(type) ?? []) {
      try {
        Promise.resolve(listener(value)).catch(() => {
          this.#stats.lastError = 'LISTENER_FAILED';
        });
      } catch { this.#stats.lastError = 'LISTENER_FAILED'; }
    }
  }
  start() {
    this.#stopped = false;
    clearTimeout(this.#retryTimer); this.#retryTimer = null;
    return this.#connect();
  }
  stop() {
    this.#stopped = true; clearTimeout(this.#retryTimer); this.#retryTimer = null;
    const socket = this.#socket, attempt = this.#attempt;
    this.#generation++; this.#socket = null; this.#stats.connected = false;
    if (attempt) { clearTimeout(attempt.timer); this.#attempt = null; attempt.reject(error('STOPPED')); }
    this.#rejectPending('STOPPED');
    try { socket?.close(1000, 'observer-stop'); } catch {}
  }
  #connect() {
    if (this.#stopped) return Promise.reject(error('STOPPED'));
    if (this.#stats.connected) return Promise.resolve();
    if (this.#attempt) return this.#attempt.promise;
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    const generation = ++this.#generation;
    const attempt = { promise, resolve, reject, timer: null };
    this.#attempt = attempt;
    let socket;
    try {
      const cfg = this.#connection() ?? {};
      const endpoint = new URL(cfg.url);
      if (!['ws:', 'wss:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.hash) throw error('INVALID_ENDPOINT');
      if (cfg.accessToken) endpoint.searchParams.set('access_token', String(cfg.accessToken));
      else endpoint.searchParams.delete('access_token');
      socket = new this.#WebSocket(endpoint.href);
      this.#socket = socket;
    } catch {
      this.#attempt = null; this.#stats.lastError = 'CONNECT_FAILED';
      reject(error('CONNECT_FAILED')); this.#scheduleReconnect();
      return promise;
    }
    let frameQueue = Promise.resolve(), queued = 0, verifyingApplication = false;
    const current = () => this.#generation === generation && this.#socket === socket;
    socket.addEventListener('open', async () => {
      if (!current() || this.#stopped) { try { socket.close(); } catch {} return; }
      if (this.#expectedApplication !== null) {
        verifyingApplication = true;
        try {
          const response = await this.#exchange('get_version_info', {}, { write: false, timeoutMs: this.#connectTimeout });
          if (!current() || this.#stopped) return;
          const app = applicationName(response.data?.app_name);
          const protocol = String(response.data?.protocol_version ?? '').toLowerCase();
          if (response.status !== 'ok' || response.retcode !== 0 || !app || !['11', 'v11'].includes(protocol)) {
            this.#failSocket(generation, socket, 'APPLICATION_UNVERIFIED'); return;
          }
          if (app !== this.#expectedApplication) {
            this.#stopped = true;
            this.#failSocket(generation, socket, 'APPLICATION_MISMATCH'); return;
          }
        } catch {
          if (current()) this.#failSocket(generation, socket, 'APPLICATION_UNVERIFIED');
          return;
        }
      }
      clearTimeout(attempt.timer); this.#attempt = null; this.#stats.connected = true;
      this.#retryAttempt = 0; this.#stats.lastError = null;
      resolve(); this.#emit('open', this.health());
    });
    socket.addEventListener('message', event => {
      if (!current() || this.#stopped) return;
      if (++queued > this.#maxQueuedFrames) {
        this.#failSocket(generation, socket, 'FRAME_QUEUE_OVERFLOW'); return;
      }
      // Blob conversion may be asynchronous. Serialize decoding to preserve wire order.
      frameQueue = frameQueue.then(async () => {
        if (!current() || this.#stopped) return;
        let text;
        try {
          if (typeof event.data === 'string') text = event.data;
          else if (typeof Blob !== 'undefined' && event.data instanceof Blob) {
            if (event.data.size > this.#maxFrameBytes) throw error('FRAME_TOO_LARGE');
            text = await event.data.text();
          } else if (event.data instanceof ArrayBuffer || ArrayBuffer.isView(event.data)) {
            if (event.data.byteLength > this.#maxFrameBytes) throw error('FRAME_TOO_LARGE');
            text = new TextDecoder().decode(event.data);
          } else throw error('INVALID_FRAME');
          if (!current() || this.#stopped) return;
          if (Buffer.byteLength(text, 'utf8') > this.#maxFrameBytes) throw error('FRAME_TOO_LARGE');
          this.#receive(text);
        } catch (failure) {
          this.#stats.invalidFrames++;
          this.#stats.lastError = ['FRAME_TOO_LARGE', 'ACCOUNT_MISMATCH', 'INVALID_RESPONSE'].includes(failure?.code) ? failure.code : 'INVALID_FRAME';
          this.#emit('diagnostic', { code: this.#stats.lastError });
          if (failure?.code === 'FRAME_TOO_LARGE') this.#failSocket(generation, socket, 'FRAME_TOO_LARGE');
        }
      }).finally(() => { queued--; });
    });
    socket.addEventListener('error', () => this.#failSocket(generation, socket, 'SOCKET_ERROR'));
    socket.addEventListener('close', () => this.#failSocket(generation, socket, 'DISCONNECTED'));
    attempt.timer = setTimeout(() => this.#failSocket(generation, socket,
      verifyingApplication ? 'APPLICATION_UNVERIFIED' : 'CONNECT_TIMEOUT'), this.#connectTimeout);
    return promise;
  }
  #failSocket(generation, socket, code) {
    if (this.#generation !== generation || this.#socket !== socket) return;
    this.#generation++; this.#socket = null; this.#stats.connected = false; this.#stats.lastError = code;
    if (this.#attempt) {
      const attempt = this.#attempt; this.#attempt = null;
      clearTimeout(attempt.timer); attempt.reject(error(code));
    }
    this.#rejectPending(code);
    try { socket.close(1000, 'transport-reconnect'); } catch {}
    this.#emit('close', { code }); this.#scheduleReconnect();
  }
  #scheduleReconnect() {
    if (this.#stopped || !this.#reconnect || this.#retryTimer) return;
    const base = Math.min(this.#retryMax, this.#retryMin * 2 ** Math.min(this.#retryAttempt++, 16));
    const sample = Number(this.#random());
    const jitter = Number.isFinite(sample) ? Math.max(0, Math.min(1, sample)) : 0.5;
    const delay = Math.max(1, Math.round(base * (0.8 + jitter * 0.2)));
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      if (this.#stopped) return;
      this.#stats.reconnects++;
      this.#connect().catch(() => {});
    }, delay);
    this.#retryTimer.unref?.();
  }
  #checkAccount(value) {
    const identity = accountId(value);
    if (this.#expectedSelfId !== null && identity !== this.#expectedSelfId) {
      this.#stopped = true; clearTimeout(this.#retryTimer); this.#retryTimer = null;
      this.#failSocket(this.#generation, this.#socket, 'ACCOUNT_MISMATCH');
      this.#emit('diagnostic', { code: 'ACCOUNT_MISMATCH' });
      throw error('ACCOUNT_MISMATCH');
    }
    return identity;
  }
  #receive(text) {
    const packet = JSON.parse(text);
    if (!packet || typeof packet !== 'object' || Array.isArray(packet)) throw error('INVALID_FRAME');
    this.#stats.receivedFrames++; this.#stats.lastPacketAt = Date.now();
    if (Object.hasOwn(packet, 'echo') && (Object.hasOwn(packet, 'retcode') || Object.hasOwn(packet, 'status'))) {
      const pending = this.#pending.get(packet.echo);
      if (!pending) { this.#stats.ignoredResponses++; return; }
      if (!Number.isInteger(packet.retcode) || !['ok', 'failed', 'async'].includes(packet.status)) {
        pending.finish(error('INVALID_RESPONSE', { outcome: pending.write ? 'unknown' : 'rejected' }));
        throw error('INVALID_RESPONSE');
      }
      if (pending.action === 'get_login_info' && packet.status === 'ok' && packet.retcode === 0) {
        try { this.#checkAccount(packet.data?.user_id); }
        catch (failure) { pending.finish(error(failure.code === 'ACCOUNT_MISMATCH' ? 'ACCOUNT_MISMATCH' : 'INVALID_RESPONSE')); throw failure; }
      }
      if (pending.action === 'get_status' && packet.status === 'ok' && packet.retcode === 0) this.#noteHealth(packet.data);
      this.#stats.responseCount++; pending.finish(null, packet); return;
    }
    if (!['message', 'message_sent', 'notice', 'request', 'meta_event'].includes(packet.post_type)) throw error('INVALID_EVENT');
    this.#checkAccount(packet.self_id);
    if (!this.#stats.connected) return;
    this.#stats.eventCount++; this.#stats.lastEventAt = Date.now();
    if (packet.post_type === 'meta_event' && packet.meta_event_type === 'heartbeat') {
      this.#stats.lastHeartbeatAt = Date.now(); this.#noteHealth(packet.status);
    }
    this.#emit('event', packet);
    if (packet.post_type === 'message' || packet.post_type === 'message_sent') this.#emit('message', packet);
    if (packet.post_type === 'notice') this.#emit('notice', packet);
  }
  #noteHealth(status) {
    if (typeof status?.online === 'boolean') this.#stats.online = status.online;
    if (typeof status?.good === 'boolean') this.#stats.good = status.good;
  }
  #rejectPending(code) {
    for (const pending of [...this.#pending.values()]) {
      pending.finish(error(code, { outcome: pending.write ? 'unknown' : 'rejected' }));
    }
  }
  async request(action, params = {}, { timeoutMs = this.#requestTimeout, signal, connectionGeneration } = {}) {
    if (typeof action !== 'string' || !/^[a-zA-Z0-9_]+$/.test(action)) throw error('INVALID_ACTION');
    const snowLumaExtension = isSnowLumaReadAction(action);
    const write = !isReadOnlyOneBotAction(action, { snowlumaReadExtensions: this.#snowlumaReadExtensions });
    if (this.#readOnly && write) throw error(snowLumaExtension ? 'SNOWLUMA_READ_EXTENSION_DISABLED' : 'READ_ONLY');
    positiveInt(timeoutMs, 'REQUEST_TIMEOUT', 120000);
    if (signal?.aborted) throw error('ABORTED');
    if (!params || typeof params !== 'object' || Array.isArray(params)) throw error('INVALID_PARAMS');
    if (snowLumaExtension && this.#snowlumaReadExtensions) {
      params = snowLumaReadParams(action, params);
      if (params === null) throw error('INVALID_PARAMS');
    }
    if (!this.#stats.connected || !this.#socket || this.#stopped) throw error('NOT_CONNECTED');
    if (connectionGeneration !== undefined && connectionGeneration !== this.#generation) throw error('CONNECTION_CHANGED');
    return this.#exchange(action, params, { timeoutMs, signal, write });
  }
  #exchange(action, params, { timeoutMs, signal, write }) {
    if (this.#pending.size >= this.#maxPending) throw error('TOO_MANY_PENDING');
    const echo = randomUUID();
    let payload;
    try { payload = JSON.stringify({ action, params, echo }); } catch { throw error('INVALID_PARAMS'); }
    if (Buffer.byteLength(payload, 'utf8') > this.#maxFrameBytes) throw error('REQUEST_TOO_LARGE');
    const socket = this.#socket;
    return new Promise((resolve, reject) => {
      let timer;
      const abort = () => finish(error('ABORTED', { outcome: write ? 'unknown' : 'rejected' }));
      const finish = (failure, result) => {
        if (!this.#pending.delete(echo)) return;
        clearTimeout(timer); signal?.removeEventListener('abort', abort);
        failure ? reject(failure) : resolve(result);
      };
      this.#pending.set(echo, { action, write, finish });
      timer = setTimeout(() => finish(error('REQUEST_TIMEOUT', { outcome: write ? 'unknown' : 'rejected' })), timeoutMs);
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) { abort(); return; }
      try { socket.send(payload); } catch {
        finish(error('SEND_FAILED', { outcome: write ? 'unknown' : 'rejected' }));
      }
    });
  }
  async call(action, params = {}, options) {
    const response = await this.request(action, params, options);
    if (response.status === 'async') {
      const read = isReadOnlyOneBotAction(action, { snowlumaReadExtensions: this.#snowlumaReadExtensions });
      throw error('ASYNC_RESULT', { outcome: read ? 'rejected' : 'unknown', retcode: response.retcode });
    }
    if (response.status !== 'ok' || response.retcode !== 0) throw error('API_REJECTED', { retcode: response.retcode });
    return response.data;
  }
}
