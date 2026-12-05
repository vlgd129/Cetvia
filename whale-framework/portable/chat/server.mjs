import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { crc32 } from 'node:zlib';
import receipts from './tool-receipts.cjs';

const HOST = '127.0.0.1';
const COOKIE = 'whale_portable_chat';
const SESSION_SECONDS = 8 * 60 * 60;
const MAX_SESSIONS = 16;
const UNLOCK_WINDOW = 60_000;
const MAX_UNLOCKS = 8;
const MAX_CODE = 128;
const MAX_TEXT = 2000;
const MAX_SEND_BYTES = 25 * 1024;
const MAX_AVATAR_BYTES = 512 * 1024;
const MAX_AVATAR_SIDE = 1024;
const MAX_PROFILE_AVATAR_BYTES = 2 * 1024 * 1024;
const MAX_PROFILE_AVATAR_SIDE = 2048;
const AVATAR_STATUS = '/chat/api/avatars';
const AVATAR_IMAGE = /^\/chat\/api\/avatars\/(assistant|user)\/([a-f0-9]{64})\.png$/;
const PNG_TYPE = 'image/png';
const PNG_HEADER = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const PROFILE_FILE = 'cetvia-profile.json';
const DEFAULT_PROFILE = Object.freeze({ name: '', subtitle: '', birthday: '', avatar: '' });
const PUBLIC = [
  ['/chat/', 'index.html', 'text/html; charset=utf-8'],
  ['/chat/style.css', 'style.css', 'text/css; charset=utf-8'],
  ['/chat/app.js', 'app.js', 'text/javascript; charset=utf-8'],
  ['/chat/stickers.js', 'stickers.js', 'text/javascript; charset=utf-8'],
];
const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'cross-origin-resource-policy': 'same-origin',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
};
const CHAT_ERRORS = Object.freeze({
  CHAT_UNAVAILABLE: 503,
  CHAT_BUSY: 409,
  CHAT_OUTCOME_UNKNOWN: 502,
  CHAT_TIMEOUT: 504,
  INVALID_TEXT: 400,
  CHAT_NOT_CONFIGURED: 503,
  CHAT_BRIDGE_OFFLINE: 503,
  CHAT_BRIDGE_AUTH_FAILED: 403,
  CHAT_BRIDGE_REJECTED: 409,
  CHAT_HISTORY_UNAVAILABLE: 503,
  CHAT_DSH_STARTING: 503,
  CHAT_DSH_START_FAILED: 503,
  CHAT_DSH_OFFLINE: 503,
  CHAT_DSH_UNAVAILABLE: 503,
  CHAT_IDENTITY_UNAVAILABLE: 503,
  CHAT_LOCAL_STATE_INVALID: 503,
  CHAT_SIGN_IN_REQUIRED: 403,
  CHAT_REPLY_FAILED: 502,
});
const DELIVERY = new Set(['awaiting-log', 'reply-observed', 'accepted-no-reply']);
const SETUP_PHASES = new Set(['preparing', 'unpacking', 'starting']);

class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

function reply(res, status, value, headers = {}) {
  if (res.destroyed) return;
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8', ...headers });
  res.end(JSON.stringify(value));
}

function fail(res, status, code, headers) {
  reply(res, status, { ok: false, code }, headers);
}

function knownCode(code, fallback) {
  return typeof code === 'string' && Object.hasOwn(CHAT_ERRORS, code) ? code : fallback;
}

function sameOrigin(req, host) {
  const { origin, 'sec-fetch-site': site } = req.headers;
  if (req.headers.host !== host || (site !== undefined && site !== 'same-origin' && site !== 'none')) return false;
  const expected = 'http://' + host;
  return req.method === 'POST' ? origin === expected : origin === undefined || origin === expected;
}

async function jsonField(req, key, limit) {
  if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
    throw new RequestError(415, 'INVALID_REQUEST');
  }
  const tooLarge = () => new RequestError(413, 'REQUEST_TOO_LARGE');
  if (Number(req.headers['content-length']) > limit) throw tooLarge();
  const chunks = [];
  let total = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    total += chunk.length;
    if (total > limit) throw tooLarge();
    chunks.push(chunk);
  }
  try {
    const bytes = Buffer.concat(chunks, total);
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    if (value && typeof value === 'object' && !Array.isArray(value) &&
        Object.keys(value).length === 1 && Object.hasOwn(value, key) && typeof value[key] === 'string') {
      return value[key];
    }
  } catch (error) {
    if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
  }
  throw new RequestError(400, 'INVALID_REQUEST');
}

function validCode(code) {
  return typeof code === 'string' && code.length >= 6 && code.length <= MAX_CODE && /^[\x21-\x7e]+$/.test(code);
}

function codeDigest(value) {
  return createHash('sha256').update(value).digest();
}

function pngAvatar(body, maxBytes = MAX_AVATAR_BYTES, maxSide = MAX_AVATAR_SIDE) {
  if (body.length < 57 || body.length > maxBytes || !body.subarray(0, 8).equals(PNG_HEADER)) return null;
  let image = false;
  for (let offset = 8; offset + 12 <= body.length;) {
    const length = body.readUInt32BE(offset);
    const end = offset + length + 12;
    if (end > body.length || crc32(body.subarray(offset + 4, end - 4)) !== body.readUInt32BE(end - 4)) return null;
    const type = body.toString('ascii', offset + 4, offset + 8);
    if (offset === 8) {
      if (type !== 'IHDR' || length !== 13) return null;
      const width = body.readUInt32BE(offset + 8);
      const height = body.readUInt32BE(offset + 12);
      if (!width || !height || width > maxSide || height > maxSide) return null;
    } else if (type === 'IHDR') return null;
    if (type === 'IDAT' && length) image = true;
    if (type === 'IEND') return image && length === 0 && end === body.length
      ? { body, version: codeDigest(body).toString('hex') } : null;
    offset = end;
  }
  return null;
}

function sameFile(first, second) {
  return first.dev === second.dev && first.ino === second.ino && first.size === second.size &&
    first.mtimeNs === second.mtimeNs && first.ctimeNs === second.ctimeNs && second.nlink === 1n;
}

async function readAvatar(file, previous, { maxBytes = MAX_AVATAR_BYTES, maxSide = MAX_AVATAR_SIDE } = {}) {
  const [info, canonical] = await Promise.all([lstat(file, { bigint: true }), realpath(file)]);
  if (path.relative(file, canonical) || !info.isFile() || info.nlink !== 1n || info.size > BigInt(maxBytes)) return null;
  if (previous && sameFile(previous.info, info)) return previous;
  const handle = await open(file, 'r');
  try {
    if (!sameFile(info, await handle.stat({ bigint: true }))) return null;
    const body = Buffer.alloc(Number(info.size) + 1);
    let read = 0;
    while (read < body.length) {
      const { bytesRead } = await handle.read(body, read, body.length - read, read);
      if (!bytesRead) break;
      read += bytesRead;
    }
    if (read !== Number(info.size) || !sameFile(info, await handle.stat({ bigint: true }))) return null;
    return { info, asset: pngAvatar(body.subarray(0, read), maxBytes, maxSide) };
  } finally {
    await handle.close();
  }
}

function normalizeProfile(value) {
  const source = value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  const clean = (key, max = 200) => typeof source[key] === 'string'
    ? source[key].replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max) : '';
  const birthday = clean('birthday');
  const validBirthday = birthday === '' || /^(?:\d{2}-\d{2}|\d{4}-\d{2}-\d{2})$/.test(birthday);
  const parts = birthday.split('-').map(Number);
  const [year, month, day] = parts.length === 2 ? [2000, ...parts] : parts;
  const date = new Date(Date.UTC(year, month - 1, day));
  const isDate = validBirthday && birthday !== '' && date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  const avatar = clean('avatar', 4096);
  return { name: clean('name', 80), subtitle: clean('subtitle'), birthday: isDate ? birthday : '', avatar };
}

async function loadProfile(localDirectory) {
  if (!localDirectory) return { ...DEFAULT_PROFILE };
  try {
    const filename = path.join(localDirectory, PROFILE_FILE);
    const info = await lstat(filename);
    if (!info.isFile() || info.size > 64 * 1024 || info.nlink !== 1 || path.relative(filename, await realpath(filename))) return { ...DEFAULT_PROFILE };
    const value = JSON.parse((await readFile(filename, 'utf8')).replace(/^\uFEFF/, ''));
    return normalizeProfile(value);
  } catch { return { ...DEFAULT_PROFILE }; }
}

function profileDisplayName(profile) {
  return profile?.name || '伙伴';
}

function profileAvatarFile(localDirectory, profile) {
  if (!localDirectory || !profile?.avatar) return null;
  const value = profile.avatar;
  if (/^(?:https?:|data:|[\\/]{2})/i.test(value)) return null;
  if (value.includes('\0') || !/\.png$/i.test(value)) return null;
  const candidate = path.resolve(localDirectory, value);
  // A relative value is confined to local; an explicitly configured absolute
  // file may be elsewhere on the computer, but never a network path.
  const root = path.resolve(localDirectory) + path.sep;
  return path.isAbsolute(value) || candidate.startsWith(root) ? candidate : null;
}

async function publicProfile(localDirectory) {
  const profile = await loadProfile(localDirectory);
  return { ok: true, profile: { ...profile, avatar: profile.avatar ? 'configured' : '' },
    displayName: profileDisplayName(profile), revision: codeDigest(JSON.stringify(profile)).toString('hex') };
}

async function chatAvatars(localDirectory) {
  const bundled = await readFile(new URL('public/avatar-default.png', import.meta.url)).then(pngAvatar).catch(() => null);
  const names = { assistant: 'cetvia.png', user: 'user.png' };
  const overrides = new Map();
  return async role => {
    let override;
    if (localDirectory) {
      const profile = role === 'assistant' ? await loadProfile(localDirectory) : null;
      const profileFile = profileAvatarFile(localDirectory, profile);
      const file = profileFile || path.join(localDirectory, 'avatar', names[role]);
      override = await readAvatar(file, overrides.get(role), profileFile
        ? { maxBytes: MAX_PROFILE_AVATAR_BYTES, maxSide: MAX_PROFILE_AVATAR_SIDE } : undefined).catch(() => null);
      if (override) overrides.set(role, override);
      else overrides.delete(role);
    }
    return override?.asset ?? (role === 'assistant' ? bundled : null);
  };
}

function sessionCookie(req) {
  const value = req.headers.cookie?.split(';').map(field => field.trim()).find(field => field.startsWith(COOKIE + '='));
  return value?.slice(COOKIE.length + 1);
}

function publicState(state, sending, integrated, setupEnabled, chatMode) {
  if (typeof state?.connected !== 'boolean' || typeof state.busy !== 'boolean' || !Array.isArray(state.messages)) {
    throw new Error('INVALID_DIALOGUE_STATE');
  }
  const messages = [];
  for (const message of state.messages) {
    const { id, role, text, at } = message ?? {};
    if ((typeof id !== 'string' && !Number.isSafeInteger(id)) || (role !== 'user' && role !== 'assistant') ||
        typeof text !== 'string') continue;
    const toolReceipts = role === 'assistant' && (chatMode !== 'existing-bridge' || message.panelScoped === true) && Array.isArray(message.toolReceipts)
      ? message.toolReceipts.slice(-24).map(receipts.describeReceipt).filter(Boolean) : [];
    const verification = toolReceipts.findLast(item => item.ticket)?.ticket;
    messages.push({ id, role, text, at: typeof at === 'string' || Number.isFinite(at) ? at : null,
      ...(toolReceipts.length ? { toolReceipts } : {}), ...(verification ? { searchTicket: verification } : {}),
      ...(typeof message.requestId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(message.requestId) ? { requestId: message.requestId } : {}),
      ...(message.panelScoped === true ? { panelScoped: true } : {}) });
  }
  const error = knownCode(state.error);
  const delivery = DELIVERY.has(state.delivery) ? state.delivery : undefined;
  const turnState = chatMode === 'existing-bridge' && ['delivered', 'thinking', 'channel_down'].includes(state.turnState) ? state.turnState : undefined;
  const historyUnscoped = state.historyUnscoped === true;
  const identity = integrated && (state.identity === 'blank' || state.identity === 'whale') ? state.identity : undefined;
  return { ok: true, connected: state.connected, busy: sending || state.busy, messages, chatMode,
    ...(setupEnabled ? { setupReady: state.setupReady === true } : {}),
    ...(setupEnabled && state.personaConfigured === true ? { personaConfigured: true } : {}),
    ...(setupEnabled && SETUP_PHASES.has(state.setupPhase) ? { setupPhase: state.setupPhase } : {}),
    ...(delivery ? { delivery } : {}), ...(error ? { error } : {}), ...(identity ? { identity } : {}),
    ...(turnState ? { turnState } : {}),
    ...(historyUnscoped ? { historyUnscoped: true } : {}) };
}

async function attachSearchTicket(state, localDirectory) {
  if (!localDirectory || !state.messages.length) return;
  const recent = state.messages.filter(row => state.chatMode !== 'existing-bridge' || row.panelScoped);
  if (!recent.some(row => row.role === 'assistant' && /验证|登录/.test(row.text))) return;
  const file = path.join(localDirectory, 'abilities', state.chatMode + '-search.json');
  try {
    const stat = await lstat(file, { bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.size > 2048n || path.relative(file, await realpath(file))) return;
    const handle = await open(file, 'r');
    let ticket;
    try {
      if (!sameFile(stat, await handle.stat({ bigint: true }))) return;
      const body = Buffer.alloc(2049);
      const { bytesRead } = await handle.read(body);
      if (bytesRead !== Number(stat.size)) return;
      ticket = JSON.parse(body.toString('utf8', 0, bytesRead));
    } finally { await handle.close(); }
    if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(ticket.id) || !/^[0-9a-f]{64}$/.test(ticket.digest) ||
        !Number.isInteger(ticket.length) || ticket.length < 1 || ticket.length > 100 || !Number.isSafeInteger(ticket.at) ||
        ticket.at > Date.now() || Date.now() - ticket.at > 15 * 60_000) return;
    const time = row => {
      const value = typeof row.at === 'string' && !/^\d+$/.test(row.at) ? Date.parse(row.at) : Number(row.at);
      return value < 1e12 ? value * 1000 : value;
    };
    for (const row of recent) {
      if (row.role !== 'assistant' || row.searchTicket) continue;
      const elapsed = time(row) - ticket.at;
      if (!(elapsed >= -1500 && elapsed < 180000) || !/验证|登录/.test(row.text)) continue;
      const echoedTicket = row.text.includes(ticket.id);
      if (echoedTicket) { row.searchTicket = ticket.id; return; }
    }
  } catch { /* Missing or expired search metadata does not prevent reading chat. */ }
}

function validSetupOrigin(origin) {
  const match = typeof origin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})$/.exec(origin);
  return Boolean(match && Number(match[1]) >= 1024 && Number(match[1]) <= 65535);
}

function safeLoginUrl(value, origin) {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    const token = url.searchParams.get('token');
    if (url.origin === origin && url.pathname === '/' && !url.username && !url.password && !url.hash &&
        url.searchParams.size === 1 && /^[\w-]{32,128}$/.test(token ?? '')) {
      return origin + '/?token=' + token;
    }
  } catch {
    return undefined;
  }
}

export async function startChatServer({ port = 3333, code, dialogue, runtime, setupOrigin, localDirectory,
  stickers,
  chatMode = runtime === 'cetvia' ? 'bundled-dsh' : 'legacy' } = {}) {
  const integrated = runtime === 'cetvia';
  const setupEnabled = setupOrigin !== undefined;
  if (!Number.isInteger(port) || port < 0 || port > 65535 || !validCode(code) ||
      typeof dialogue?.state !== 'function' || typeof dialogue.send !== 'function' ||
      !(integrated ? ['existing-bridge', 'bundled-dsh'] : ['legacy']).includes(chatMode) ||
      (localDirectory !== undefined && (typeof localDirectory !== 'string' || !path.isAbsolute(localDirectory) ||
        /^[\\/]{2}/.test(localDirectory))) ||
      (chatMode === 'existing-bridge' && setupEnabled) ||
      (setupEnabled && (!integrated || !validSetupOrigin(setupOrigin) || typeof dialogue.setup !== 'function'))) {
    throw new TypeError('Invalid portable chat server configuration');
  }
  const pages = [...PUBLIC];
  if (integrated) pages.push(['/chat/desktop', 'index.html', 'text/html; charset=utf-8']);
  if (setupEnabled) pages.push(['/chat/login', 'index.html', 'text/html; charset=utf-8']);
  const assets = new Map(await Promise.all(pages.map(async ([route, file, type]) => {
    let body = await readFile(new URL('public/' + file, import.meta.url));
    if (file === 'index.html') {
      const labels = integrated ?
        { title: 'Cetvia', assistant: '伙伴', mark: 'C', runtime: 'cetvia' } :
        { title: '伙伴聊天', assistant: '伙伴', mark: 'C', runtime: 'legacy' };
      labels.page = route === '/chat/login' ? 'login' : 'chat';
      labels.headerMark = integrated && labels.page === 'chat' ? 'C' : labels.mark;
      labels.setup = setupEnabled ? 'available' : 'disabled';
      labels.chatMode = chatMode;
      labels.appearance = route === '/chat/desktop' ? 'ocean' : 'default';
      body = Buffer.from(body.toString('utf8').replace(/\{\{(title|assistant|headerMark|mark|runtime|page|setup|chatMode|appearance)\}\}/g, (_, key) => labels[key]));
    }
    return [route, { body, type }];
  })));
  const expectedCode = codeDigest(code);
  const avatar = await chatAvatars(localDirectory);
  const sessions = new Map();
  const historyCursors = new Map();
  const cursorEpoch = randomBytes(16).toString('hex');
  let unlockAttempts = [];
  let sending = false;
  let closed;

  function historyDelta(state, requested, owner) {
    const scope = JSON.stringify([state.chatMode, state.identity ?? null]);
    const serialized = state.messages.map(message => createHash('sha256').update(JSON.stringify(message)).digest('hex'));
    const cursor = createHash('sha256').update(cursorEpoch + owner + scope + JSON.stringify(serialized)).digest('hex');
    const previous = historyCursors.get(requested);
    let reset = !previous || previous.owner !== owner || previous.scope !== scope;
    let next = 0;
    if (!reset && previous.rows.length) {
      const last = previous.rows.at(-1);
      next = serialized.indexOf(last) + 1;
      // A rotated file, an edited record or a cursor older than the bounded
      // history requires a fresh projection. Never guess from message text.
      reset = next === 0;
      if (!reset) {
        const overlap = Math.min(next, previous.rows.length);
        reset = serialized.slice(next - overlap, next).some((row, index) =>
          row !== previous.rows[previous.rows.length - overlap + index]);
      }
    }
    if (!historyCursors.has(cursor)) historyCursors.set(cursor, { owner, scope, rows: serialized });
    while (historyCursors.size > 128) historyCursors.delete(historyCursors.keys().next().value);
    return { ...state, messages: reset ? state.messages : state.messages.slice(next), cursor, reset };
  }

  function isAuthorized(req) {
    const token = sessionCookie(req);
    const expires = sessions.get(token);
    if (expires === undefined) return false;
    if (expires > Date.now()) return true;
    sessions.delete(token);
    return false;
  }

  async function unlock(req, res) {
    const now = Date.now();
    unlockAttempts = unlockAttempts.filter(at => now - at < UNLOCK_WINDOW);
    if (unlockAttempts.length >= MAX_UNLOCKS) {
      const retry = Math.max(1, Math.ceil((unlockAttempts[0] + UNLOCK_WINDOW - now) / 1000));
      return fail(res, 429, 'CHAT_RATE_LIMITED', { 'retry-after': String(retry), connection: 'close' });
    }
    unlockAttempts.push(now);
    const input = await jsonField(req, 'code', 1024);
    if (!validCode(input) || !timingSafeEqual(codeDigest(input), expectedCode)) return fail(res, 401, 'CHAT_LOCKED');

    const created = Date.now();
    for (const [token, expires] of sessions) {
      if (expires <= created) sessions.delete(token);
    }
    sessions.delete(sessionCookie(req));
    if (sessions.size >= MAX_SESSIONS) sessions.delete(sessions.keys().next().value);
    const token = randomBytes(32).toString('base64url');
    sessions.set(token, created + SESSION_SECONDS * 1000);
    unlockAttempts = [];
    reply(res, 200, { ok: true }, {
      'set-cookie': COOKIE + '=' + token + '; Path=/chat/api/; HttpOnly; SameSite=Strict; Max-Age=' + SESSION_SECONDS,
    });
  }

  async function send(req, res) {
    if (sending) return fail(res, 409, 'CHAT_BUSY', { connection: 'close' });
    const text = (await jsonField(req, 'text', MAX_SEND_BYTES)).trim();
    if (!text || !text.isWellFormed() || Array.from(text).length > MAX_TEXT) return fail(res, 400, 'INVALID_TEXT');
    if (res.destroyed) return;
    if (sending) return fail(res, 409, 'CHAT_BUSY');
    sending = true;
    try {
      await dialogue.send(text);
      reply(res, 200, { ok: true });
    } catch (error) {
      const code = knownCode(error?.code, 'CHAT_OUTCOME_UNKNOWN');
      fail(res, CHAT_ERRORS[code], code);
    } finally {
      sending = false;
    }
  }

  async function stickerBody(req, maxBytes = 1536 * 1024) {
    if (req.headers['content-type']?.split(';', 1)[0].trim().toLowerCase() !== 'application/json') {
      throw new RequestError(415, 'INVALID_REQUEST');
    }
    if (Number(req.headers['content-length']) > maxBytes) throw new RequestError(413, 'REQUEST_TOO_LARGE');
    const chunks = [];
    let size = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > maxBytes) throw new RequestError(413, 'REQUEST_TOO_LARGE');
      chunks.push(chunk);
    }
    try {
      const body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
      if (body && typeof body === 'object' && !Array.isArray(body)) return body;
    } catch {}
    throw new RequestError(400, 'INVALID_REQUEST');
  }

  const server = createServer({ requestTimeout: 12000, headersTimeout: 5000, maxHeaderSize: 8192 }, async (req, res) => {
    const host = HOST + ':' + server.address()?.port;
    if (!sameOrigin(req, host)) return fail(res, 403, 'CHAT_ORIGIN_REQUIRED', { connection: 'close' });
    const asset = assets.get(req.url);
    if (asset) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return fail(res, 405, 'METHOD_NOT_ALLOWED', { allow: 'GET, HEAD' });
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': asset.type, 'content-length': asset.body.length });
      return res.end(req.method === 'HEAD' ? undefined : asset.body);
    }

    const isUnlock = req.url === '/chat/api/unlock';
    const isState = req.url === '/chat/api/state' || req.url?.startsWith('/chat/api/state?');
    const isSend = req.url === '/chat/api/send';
    const isProfile = req.url === '/chat/api/profile';
    const isSetup = setupEnabled && req.url === '/chat/api/setup';
    const isAvatarStatus = req.url === AVATAR_STATUS;
    const avatarImage = AVATAR_IMAGE.exec(req.url);
    let stickerUrl;
    try { stickerUrl = new URL(req.url, 'http://' + host); }
    catch { return fail(res, 400, 'INVALID_REQUEST'); }
    if (stickerUrl.origin !== 'http://' + host) return fail(res, 403, 'CHAT_ORIGIN_REQUIRED');
    const stickerRoute = stickerUrl.pathname;
    const isStickerList = stickerRoute === '/chat/api/stickers';
    const isStickerImport = stickerRoute === '/chat/api/stickers/import';
    const isStickerSend = stickerRoute === '/chat/api/stickers/send';
    const isStickerReceipt = stickerRoute === '/chat/api/stickers/receipts';
    const stickerImage = /^\/chat\/api\/stickers\/image\/([^/]+)$/.exec(stickerRoute);
    const isStickerProxy = stickerRoute === '/chat/api/stickers/image';
    const isSticker = isStickerList || isStickerImport || isStickerSend || isStickerReceipt || isStickerProxy || Boolean(stickerImage);
    if (!isUnlock && !isState && !isSend && !isProfile && !isSetup && !isAvatarStatus && !avatarImage && !isSticker) return fail(res, 404, 'NOT_FOUND');
    const method = isState || isProfile || isSetup || isAvatarStatus || avatarImage || isStickerList || isStickerReceipt || stickerImage || isStickerProxy ? 'GET' : 'POST';
    if (req.method !== method && !(avatarImage && req.method === 'HEAD')) {
      return fail(res, 405, 'METHOD_NOT_ALLOWED', { allow: avatarImage ? 'GET, HEAD' : method });
    }
    if (!isUnlock && !isAuthorized(req)) return fail(res, 401, 'CHAT_LOCKED', { connection: 'close' });
    const incrementalState = isState && stickerUrl.searchParams.has('cursor');
    const requestedCursor = incrementalState ? stickerUrl.searchParams.get('cursor') : undefined;
    if (incrementalState && (stickerUrl.searchParams.size !== 1 ||
        (requestedCursor !== '' && !/^[a-f0-9]{64}$/.test(requestedCursor)))) {
      return fail(res, 400, 'INVALID_REQUEST');
    }

    try {
      if (isUnlock) await unlock(req, res);
      else if (isSticker) {
        if (!stickers) return fail(res, 503, 'STICKERS_NOT_CONFIGURED');
        if (isStickerList) {
          const result = await stickers.list({ limit: Number(stickerUrl.searchParams.get('limit') || 48),
            query: stickerUrl.searchParams.get('query') || '', category: stickerUrl.searchParams.get('category') || 'all',
            refresh: stickerUrl.searchParams.get('refresh') === '1' });
          const state = await dialogue.state();
          return reply(res, 200, { ...result, deliveryLabel: '发送给' + (await publicProfile(localDirectory)).displayName, sendReady: state.connected === true });
        }
        if (isStickerImport) return reply(res, 200, await stickers.importSticker(await stickerBody(req)));
        if (isStickerSend) return reply(res, 200, await stickers.send(await stickerBody(req, 4096)));
        if (isStickerReceipt) return reply(res, 200, await stickers.receipt(stickerUrl.searchParams.get('requestId')));
        if (isStickerProxy) {
          const md5 = stickerUrl.searchParams.get('md5');
          if (stickerUrl.searchParams.size !== 1 || !/^[a-f0-9]{32}$/.test(md5 ?? '')) return fail(res, 400, 'INVALID_REQUEST');
          const image = await stickers.remoteImage(md5);
          res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': image.mime, 'content-length': image.bytes.length });
          return res.end(image.bytes);
        }
        let id;
        try { id = decodeURIComponent(stickerImage[1]); } catch { return fail(res, 400, 'INVALID_REQUEST'); }
        const image = await stickers.localImage(id);
        if (!image) return fail(res, 404, 'NOT_FOUND');
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': image.mime, 'content-length': image.bytes.length });
        return res.end(image.bytes);
      }
      else if (isSend) await send(req, res);
      else if (isProfile) return reply(res, 200, await publicProfile(localDirectory));
      else if (isAvatarStatus) {
        const [assistant, user] = await Promise.all([avatar('assistant'), avatar('user')]);
        return reply(res, 200, { ok: true, assistant: assistant?.version ?? null, user: user?.version ?? null });
      } else if (avatarImage) {
        const image = await avatar(avatarImage[1]);
        if (!image || image.version !== avatarImage[2]) return fail(res, 404, 'NOT_FOUND');
        if (!res.destroyed) {
          res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': PNG_TYPE, 'content-length': image.body.length });
          res.end(req.method === 'HEAD' ? undefined : image.body);
        }
      }
      else if (isSetup) {
        const url = safeLoginUrl((await dialogue.setup())?.loginUrl, setupOrigin);
        if (!url) return fail(res, 503, 'CHAT_DSH_UNAVAILABLE');
        if (!res.destroyed) {
          res.writeHead(303, { ...SECURITY_HEADERS, location: url });
          res.end();
        }
      } else {
        let state = publicState(await dialogue.state(), sending, integrated, setupEnabled, chatMode);
        if (integrated) await attachSearchTicket(state, localDirectory);
        const profile = await publicProfile(localDirectory);
        state = { ...state, profile: profile.profile, displayName: profile.displayName, profileRevision: profile.revision };
        if (stickers) {
          try { state.stickerMessages = await stickers.history(); }
          catch { state.stickerMessages = []; }
        }
        if (incrementalState) state = historyDelta(state, requestedCursor, sessionCookie(req));
        reply(res, 200, state);
      }
    } catch (error) {
      if (error instanceof RequestError) {
        return fail(res, error.status, error.code, error.status === 413 || error.status === 415 ? { connection: 'close' } : undefined);
      }
      if (isSticker) {
        const code = typeof error?.code === 'string' && /^(?:STICKER_|CETVIA_MEDIA_)[A-Z0-9_]+$/.test(error.code)
          ? error.code : 'STICKERS_UNAVAILABLE';
        return fail(res, /TOO_LARGE/.test(code) ? 413 : 400, code);
      }
      const code = knownCode(error?.code, 'CHAT_UNAVAILABLE');
      fail(res, CHAT_ERRORS[code], code);
    }
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, HOST, () => {
      server.off('error', reject);
      resolve();
    });
  });

  return {
    url: 'http://' + HOST + ':' + server.address().port + '/chat/',
    close() {
      closed ??= new Promise((resolve, reject) => {
        sessions.clear();
        historyCursors.clear();
        server.close(error => error ? reject(error) : resolve());
        server.closeAllConnections();
      });
      return closed;
    },
  };
}
