'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash, createPublicKey, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');

const ROUTE = '/api/cetvia-pairing';
const SCOPE = 'pairing/status';
const CHAT_SCOPE = 'pairing/status+chat/prompt+chat/poll-v2';
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/;
const ROOT = process.env.CETVIA_BRIDGE_ROOT || path.join(os.homedir(), '.cetvia', 'bridge');
const TTL = 5 * 60_000;
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-4[a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function checkPath(file, directory = false, limit = 8192) {
  const info = await fs.lstat(file);
  if ((directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1 || info.size > limit)
      || info.isSymbolicLink() || path.relative(file, await fs.realpath(file))) {
    throw new Problem(409, '配对文件的位置或格式无效。');
  }
}

async function readJson(file, limit = 8192) {
  try {
    await checkPath(file, false, limit);
    return JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

function getKey(pem) {
  if (typeof pem !== 'string' || pem.length > 256 || !pem.startsWith('-----BEGIN PUBLIC KEY-----')) {
    throw new Problem(409, '请求中的设备公钥无效。');
  }
  const publicKey = createPublicKey(pem);
  if (publicKey.asymmetricKeyType !== 'ed25519' || publicKey.export({ type: 'spki', format: 'pem' }) !== pem) {
    throw new Problem(409, '设备公钥必须为 Ed25519 公钥。');
  }
  return createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex');
}

function sessionIds(value) {
  if (!Array.isArray(value) || value.length > 64 || !value.every(id => typeof id === 'string' && SESSION_ID.test(id))
      || new Set(value).size !== value.length) throw new Problem(400, '会话列表无效，请刷新后重新选择。');
  return [...value].sort();
}

function createController({ root, stateDir, start, now = Date.now, settingsFile = path.join(path.dirname(root), 'cetvia-config.json'),
  healthCheckMs = 30_000, retryBaseMs = 5_000, retryMaxMs = 300_000 }) {
  const pairing = path.join(root, 'pairing');
  const stateFile = path.join(stateDir, 'decision.json');
  let state = { version: 1, scope: SCOPE, grant: null, lastId: null };
  let stopConnection;
  let closed = false;
  let tasks = Promise.resolve();
  let monitorTimer;
  let retryDelay = retryBaseMs;

  function isConnectionAlive() {
    return Boolean(stopConnection && (typeof stopConnection.isAlive !== 'function' || stopConnection.isAlive()));
  }

  function scheduleMonitor(delay = healthCheckMs) {
    clearTimeout(monitorTimer);
    if (closed || !state.grant) return;
    monitorTimer = setTimeout(() => {
      monitorTimer = undefined;
      void enqueue(async () => {
        if (closed || !state.grant) return;
        if (isConnectionAlive()) {
          retryDelay = retryBaseMs;
          scheduleMonitor();
          return;
        }
        try {
          await disconnect();
          await activate();
        } catch {
          const delay = retryDelay;
          retryDelay = Math.min(retryMaxMs, retryDelay * 2);
          scheduleMonitor(delay);
        }
      }).catch(() => {});
    }, delay);
    monitorTimer.unref?.();
  }

  function enqueue(fn) {
    const next = tasks.then(fn);
    tasks = next.catch(() => {});
    return next;
  }

  async function save(next) {
    await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await checkPath(stateDir, true);
    const tmp = path.join(stateDir, randomUUID() + '.tmp');
    try {
      await fs.writeFile(tmp, JSON.stringify(next), { mode: 0o600, flag: 'wx' });
      await fs.rename(tmp, stateFile);
      state = next;
    } finally {
      await fs.rm(tmp, { force: true });
    }
  }

  async function activate() {
    try {
      const stop = await start({ root, publicKey: state.grant.publicKey, sessionIds: state.grant.sessionIds || [] });
      if (typeof stop !== 'function') throw Error('配对服务没有提供关闭入口。');
      stopConnection = stop;
      retryDelay = retryBaseMs;
      scheduleMonitor();
    } catch (error) {
      scheduleMonitor(retryDelay);
      throw error;
    }
  }

  async function disconnect() {
    const stop = stopConnection;
    stopConnection = null;
    if (stop) await stop();
  }

  async function pendingRequest() {
    const data = await readJson(path.join(pairing, 'request.json'));
    if (!data || data.id === state.lastId) return { phase: 'waiting' };
    if (data.version !== 1 || !UUID.test(data.id) || !Number.isSafeInteger(data.createdAt) || data.createdAt > now()) {
      throw new Problem(409, '配对请求无效，请在 Cetvia 重新发起。');
    }
    if (data.createdAt + TTL <= now()) return { phase: 'expired' };
    return { phase: 'pending', id: data.id, fingerprint: getKey(data.publicKey),
      publicKey: data.publicKey, expiresAt: data.createdAt + TTL };
  }

  async function catalog() {
    let bridgeRoot = root;
    const settings = await readJson(settingsFile, 64 * 1024);
    if (settings?.mode === 'existing-bridge') {
      const config = settings.existingBridge?.bridgeConfig;
      const absolute = typeof config === 'string' && (process.platform === 'win32'
        ? /^[a-z]:[\\/]/i.test(config) && !/[:\x00-\x1f]/.test(config.slice(2))
        : path.isAbsolute(config));
      if (!absolute || path.basename(config).toLowerCase() !== 'config.json') throw Error('桥接配置路径无效。');
      await checkPath(config, false, 8 * 1024 * 1024);
      bridgeRoot = path.dirname(config);
    }
    const data = await readJson(path.join(bridgeRoot, 'state', 'sessions.json'), 1024 * 1024);
    if (data === null && settings?.mode === 'existing-bridge') throw Error('当前桥接没有会话清单。');
    if (data !== null && (!data.sessions || typeof data.sessions !== 'object' || Array.isArray(data.sessions))) {
      throw Error('桥接会话清单无效。');
    }
    const labels = new Map();
    for (const [channel, id] of Object.entries(data?.sessions || {})) {
      if (typeof id !== 'string' || !SESSION_ID.test(id)) continue;
      if (!labels.has(id)) labels.set(id, []);
      labels.get(id).push(channel);
    }
    const entries = Array.from(labels, ([id, channels]) => [id, channels.slice().sort()]);
    entries.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const catalogVersion = createHash('sha256').update(JSON.stringify([bridgeRoot, entries])).digest('hex');
    const sessions = Array.from(labels, ([id, channels]) => {
      const names = channels.map(channel => channel.replace(/^group:/, '群聊 ').replace(/^private:/, '私聊 ').slice(0, 100));
      return { id, label: names.length === 1 ? names[0] : '共享会话（' + names.join('、') + '）' };
    });
    return { catalogVersion, sessions };
  }

  async function readCatalog() {
    try { return await catalog(); }
    catch { return { sessions: [], sessionsError: '无法读取当前桥接的会话清单，请检查 Cetvia 中配置的桥接路径后刷新。' }; }
  }

  async function view() {
    if (state.grant) {
      const { id, fingerprint, approvedAt, sessionIds: ids = [] } = state.grant;
      return { phase: 'approved', id, fingerprint, approvedAt, revision: state.grant.revision || id, sessionIds: ids,
        active: isConnectionAlive(), scope: state.scope, ...await readCatalog() };
    }
    const { publicKey, ...safe } = await pendingRequest();
    return { ...safe, scope: SCOPE, ...(safe.phase === 'pending' ? await readCatalog() : { sessions: [] }) };
  }

  async function validateSelection(ids, version, previous = []) {
    if (!ids.length) return;
    const { catalogVersion, sessions } = await readCatalog();
    const allowed = new Set([...sessions.map(item => item.id), ...previous]);
    if (!catalogVersion || version !== catalogVersion || !ids.every(id => allowed.has(id))) {
      throw new Problem(409, '当前桥接的会话已变动或无法读取，请刷新后重新选择。');
    }
  }

  async function decide(body) {
    if (!body || ![SCOPE, CHAT_SCOPE].includes(body.scope) || !UUID.test(body.id) || !/^[0-9a-f]{64}$/.test(body.fingerprint)) {
      throw new Problem(400, '请求参数无效，请刷新后重试。');
    }
    const ids = sessionIds(body.sessionIds === undefined ? [] : body.sessionIds);
    if ((body.scope === SCOPE) !== (ids.length === 0)) throw new Problem(400, '所选权限和会话范围不匹配。');
    const target = state.grant || await pendingRequest();
    if (body.id !== target.id || body.fingerprint !== target.fingerprint) {
      throw new Problem(409, '配对请求已变动或过期，请刷新后确认。');
    }
    if (state.grant) {
      if (body.action === 'updateSessions') {
        if (body.revision !== (target.revision || target.id)) throw new Problem(409, '授权已被更新，请刷新后再保存。');
        const previousIds = target.sessionIds || [];
        await validateSelection(ids, body.catalogVersion, previousIds);
        if (JSON.stringify(ids) === JSON.stringify(previousIds)) return;
        const before = state;
        const wasActive = Boolean(stopConnection);
        await save({ ...state, scope: body.scope, grant: { ...target, revision: randomUUID(), sessionIds: ids } });
        try {
          await disconnect();
          await activate();
        } catch {
          // Restore the prior owner decision before trying to re-open its transport.
          await save(before);
          if (wasActive) await activate().catch(() => {});
          throw new Problem(503, '调整会话未成功，原授权范围已保留。请刷新后检查连接。');
        }
        return;
      }
      if (body.scope !== state.scope || JSON.stringify(ids) !== JSON.stringify(state.grant.sessionIds || [])) {
        throw new Problem(409, '此设备的授权范围已变动，请刷新。');
      }
      if (body.action === 'reconnect') { await disconnect(); await activate(); return; }
      if (body.action !== 'revoke') throw new Problem(409, '该设备已经配对。');
      await save({ ...state, scope: SCOPE, lastId: target.id, grant: null });
      await disconnect();
      return;
    }
    if (body.action === 'deny') {
      await save({ ...state, lastId: target.id, grant: null });
      return;
    }
    if (body.action !== 'approve') throw new Problem(400, '操作无效。');
    const { id, fingerprint, publicKey } = target;
    const grant = { id, fingerprint, publicKey, approvedAt: now(), sessionIds: ids, revision: randomUUID() };
    await validateSelection(ids, body.catalogVersion);
    await save({ ...state, scope: body.scope, lastId: id, grant });
    await activate();
  }

  return {
    init: () => enqueue(async () => {
      const saved = await readJson(stateFile, 32 * 1024);
      if (!saved) return;
      if (saved.version !== 1 || ![SCOPE, CHAT_SCOPE].includes(saved.scope)) return;
      if (saved.grant && (!UUID.test(saved.grant.id) || saved.grant.id !== saved.lastId
          || (saved.scope === CHAT_SCOPE) !== (sessionIds(saved.grant.sessionIds || []).length > 0)
          || getKey(saved.grant.publicKey) !== saved.grant.fingerprint || !Number.isSafeInteger(saved.grant.approvedAt))) {
        throw new Problem(409, '已保存的配对记录无效。');
      }
      state = saved;
      if (saved.grant) await activate();
    }),
    handle: (body) => enqueue(async () => {
      if (closed) throw new Problem(503, '配对服务正在关闭。');
      if (body !== undefined) await decide(body);
      return view();
    }),
    dispose: () => {
      closed = true;
      clearTimeout(monitorTimer);
      return enqueue(disconnect);
    },
  };
}

function localOrigin(request, protocol) {
  const host = request.headers.get('host');
  if (!host || !/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(host)) return null;
  return new URL(protocol + '//' + host).origin;
}

function makeRoute(controller, protocol) {
  // The desktop transport can omit Origin. Return a synchronizer token only to the
  // authenticated owner settings page, using DSH's owner-only exact route.
  const csrf = randomBytes(32).toString('hex');
  return {
    path: ROUTE, methods: ['GET', 'POST'], requestBody: 'buffered',
    async fetch(request) {
      const json = (status, value) => Response.json(value, { status, headers: { 'cache-control': 'no-store' } });
      try {
        // DSH admits only owner peers to exact Connection Fetch routes. The adapter's
        // Request URL uses dsh.internal; Host and Origin retain the browser's authority.
        const origin = localOrigin(request, protocol);
        const supplied = request.headers.get('origin');
        if (!origin || (supplied !== null && supplied !== origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
          throw new Problem(403, '请从本机 DSH 设置页操作。');
        }
        let body;
        if (request.method === 'POST') {
          if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
            throw new Problem(415, '桌面配对请求应为 JSON 格式。');
          }
          const raw = await request.text();
          if (raw.length > 32 * 1024) throw new Problem(413, '请求过大。');
          try { body = JSON.parse(raw); } catch { throw new Problem(400, '请求格式无效。'); }
          if (!body || typeof body.csrf !== 'string' || !/^[a-f0-9]{64}$/.test(body.csrf) ||
              !timingSafeEqual(Buffer.from(body.csrf), Buffer.from(csrf))) {
            throw new Problem(403, '配对页面已更新，请刷新设置页后重新选择。');
          }
          if (body.action === 'check') return json(200, { settingsReady: true });
        }
        return json(200, { ...await controller.handle(body), csrf });
      } catch (error) {
        return json(error.status || 503, { error: error instanceof Problem ? error.message : '无法读取或连接本机配对服务，请稍后刷新。' });
      }
    },
  };
}

async function apply(ctx) {
  const { startConnection } = require('./connection.cjs');
  const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  const stateDir = path.join(dshHome, 'profiles', 'desktop', '.cetvia-pairing');
  const controller = createController({ root: ROOT, stateDir, start: (args) => startConnection(ctx, args) });
  ctx.effect(() => () => controller.dispose(), 'Release Cetvia pairing');
  await controller.init().catch(() => console.warn('[cetvia-pairing] 上次授权未能恢复，请在 DSH 设置页检查。'));
  ctx.connection.fetch.register(makeRoute(controller, ctx.webServer.protocol));
}

module.exports = { name: 'cetvia-pairing', inject: ['connection', 'webServer', 'remoteAccess', 'typertGateway'], apply, createController, makeRoute };
