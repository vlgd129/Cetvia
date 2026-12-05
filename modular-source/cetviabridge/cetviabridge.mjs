import { createHash, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { lstat, open, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createQqActions, qqActionDefinitions } from './qq-actions.mjs';
import { createCetviaLocalTools, localToolDefinitions } from './local-tools.mjs';
import memoryPaths from './memory-path.cjs';
import { createMediaLibrary } from './media-library.mjs';
import { existsSync } from 'node:fs';

const HOST = '127.0.0.1';
const TIMEOUT = 2500;
const REFRESH_MS = 1500;
const CONFIG_BYTES = 64 * 1024;
const CONTROL_TOKEN = /^[A-Za-z0-9_-]{16,128}$/;
const ACCESS_TOKEN = /^[\x21-\x7e]{1,512}$/;
const USER_ID = /^[1-9]\d{0,15}$/;
const TOOL_BODY_BYTES = 14 * 1024 * 1024;
const packageDirectory = fileURLToPath(new URL('../', import.meta.url));
const coreDirectory = existsSync(path.join(packageDirectory, 'app-core')) ? 'app-core' : 'tools';

function invalidConfig() {
  return Object.assign(new Error('CETVIABRIDGE_CONFIG_INVALID'), { code: 'CETVIABRIDGE_CONFIG_INVALID' });
}

function object(value, names) {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).every(name => names.includes(name));
}

function loopback(value, scheme) {
  const expression = scheme === 'http'
    ? /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/
    : /^ws:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/;
  const match = typeof value === 'string' && expression.exec(value);
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535) throw invalidConfig();
  return scheme + '://' + HOST + ':' + match[1];
}

function account(value) {
  if (!['string', 'number'].includes(typeof value)) return null;
  const id = String(value);
  return USER_ID.test(id) && Number.isSafeInteger(Number(id)) ? id : null;
}

function validateConfig(input) {
  if (!object(input, ['port', 'ownerQQ', 'whitelist', 'allow', 'consoleToken', 'dsh', 'oneBot', 'messaging'])) throw invalidConfig();
  const { port = 3100, ownerQQ = '', consoleToken = '', dsh = {}, oneBot = {}, messaging = {}, allow } = input;
  if (allow !== undefined && (!object(allow, ['private', 'groups']) || !Array.isArray(allow.private) || !Array.isArray(allow.groups))) throw invalidConfig();
  const whitelist = allow?.private ?? input.whitelist ?? [];
  if (!Number.isInteger(port) || port < 1024 || port > 65535 ||
      (ownerQQ !== '' && !account(ownerQQ)) || !Array.isArray(whitelist) || whitelist.length > 1000 ||
      !whitelist.every(value => account(value)) || typeof consoleToken !== 'string' ||
      (consoleToken !== '' && !CONTROL_TOKEN.test(consoleToken))) throw invalidConfig();
  if (!object(dsh, ['baseUrl']) || !object(oneBot, ['httpOrigin', 'wsUrl', 'accessToken']) ||
      !object(messaging, ['enabled', 'botQQ', 'provider', 'toolsEnabled', 'sendingEnabled', 'selfHeal', 'groupTargets', 'groupAdminTargets'])) throw invalidConfig();
  const dshOrigin = dsh.baseUrl === undefined || dsh.baseUrl === '' ? null : loopback(dsh.baseUrl, 'http');
  const httpOrigin = loopback(oneBot.httpOrigin ?? 'http://127.0.0.1:3000', 'http');
  const wsUrl = loopback(oneBot.wsUrl ?? 'ws://127.0.0.1:3001', 'ws');
  const token = oneBot.accessToken ?? '';
  if (typeof token !== 'string' || (token !== '' && !ACCESS_TOKEN.test(token)) ||
      [dshOrigin, httpOrigin, wsUrl].filter(Boolean).some(url => Number(new URL(url).port) === port) ||
      dshOrigin === httpOrigin) throw invalidConfig();
  const { enabled = false, botQQ = '', provider = 'onebot', toolsEnabled = false, sendingEnabled = enabled,
    selfHeal = true, groupAdminTargets = [] } = messaging;
  const groupTargets = allow?.groups ?? messaging.groupTargets ?? [];
  const groups = Array.isArray(groupTargets) ? groupTargets.map(account) : [];
  const administrators = Array.isArray(groupAdminTargets) ? groupAdminTargets.map(account) : [];
  if (typeof enabled !== 'boolean' || (botQQ !== '' && !account(botQQ)) ||
      [toolsEnabled, sendingEnabled, selfHeal].some(value => typeof value !== 'boolean') ||
      !Array.isArray(groupTargets) || groups.length > 50 || groups.includes(null) ||
      !Array.isArray(groupAdminTargets) || administrators.some(value => !value || !groups.includes(value)) ||
      !['onebot', 'snowluma', 'napcat', 'llonebot', 'lagrange'].includes(provider) ||
      (enabled && !dshOrigin) ||
      ((enabled || toolsEnabled) && (!account(botQQ) || !account(ownerQQ) || whitelist.length > 20 ||
        account(botQQ) === account(ownerQQ) || whitelist.some(value => account(value) === account(botQQ))))) {
    throw invalidConfig();
  }
  return { port, ownerQQ: account(ownerQQ), whitelist: whitelist.map(account), consoleToken, dshOrigin,
    httpOrigin, wsUrl, token, messaging: { enabled, botQQ: account(botQQ), provider, toolsEnabled, sendingEnabled, selfHeal,
      groupTargets: [...new Set(groups)], groupAdminTargets: [...new Set(administrators)] } };
}

async function readPlain(file, maximum) {
  if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file)) throw invalidConfig();
  const [before, resolved] = await Promise.all([lstat(file, { bigint: true }), realpath(file)]);
  if (!before.isFile() || before.nlink !== 1n || before.size > maximum || path.relative(file, resolved)) {
    throw invalidConfig();
  }
  const handle = await open(file, 'r');
  try {
    const actual = await handle.stat({ bigint: true });
    if (!actual.isFile() || actual.nlink !== 1n || actual.size > maximum ||
        actual.ino !== before.ino || actual.dev !== before.dev) throw invalidConfig();
    const buffer = Buffer.alloc(Number(actual.size) + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== Number(actual.size)) throw invalidConfig();
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size));
  } finally {
    await handle.close();
  }
}

function response(res, status, data) {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'content-security-policy': "default-src 'none'",
  });
  res.end(JSON.stringify(data));
}

function authDigest(token) {
  return createHash('sha256').update(token).digest();
}

function routeError(code) {
  return Object.assign(new Error(code), { code });
}

async function readToolBody(req) {
  if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] ?? '')) throw routeError('CETVIA_TOOL_INPUT_INVALID');
  if (Number(req.headers['content-length']) > TOOL_BODY_BYTES) throw routeError('CETVIA_TOOL_BODY_TOO_LARGE');
  const chunks = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > TOOL_BODY_BYTES) {
      req.resume();
      throw routeError('CETVIA_TOOL_BODY_TOO_LARGE');
    }
    chunks.push(chunk);
  }
  let data;
  try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, size))); }
  catch { throw routeError('CETVIA_TOOL_INPUT_INVALID'); }
  if (!object(data, ['name', 'args']) || !/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(data.name ?? '') ||
      !data.args || typeof data.args !== 'object' || Array.isArray(data.args)) throw routeError('CETVIA_TOOL_INPUT_INVALID');
  return data;
}

function submissionBytes(value, kind) {
  const limit = (kind === 'image' ? 10 : kind === 'sticker' ? 1 : 3) * 1024 * 1024;
  if (typeof value !== 'string') throw routeError('CETVIA_TOOL_INPUT_INVALID');
  if (value.length > 4 * Math.ceil(limit / 3)) throw routeError('CETVIA_MEDIA_TOO_LARGE');
  const bytes = Buffer.from(value, 'base64');
  if (bytes.length > limit) throw routeError('CETVIA_MEDIA_TOO_LARGE');
  if (!bytes.length || bytes.toString('base64') !== value) throw routeError('CETVIA_TOOL_INPUT_INVALID');
  return bytes;
}

async function boundedJson(reply) {
  if (!reply.body || !reply.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    await reply.body?.cancel().catch(() => {});
    return null;
  }
  const stream = reply.body.getReader();
  let size = 0;
  const chunks = [];
  try {
    for (;;) {
      const { done, value } = await stream.read();
      if (done) break;
      size += value.byteLength;
      if (size > CONFIG_BYTES) return null;
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } finally {
    void stream.cancel().catch(() => {});
    stream.releaseLock();
  }
}

async function readOneBot(config, fetchImpl, signal) {
  try {
    const reply = await fetchImpl(config.httpOrigin + '/get_login_info', {
      method: 'GET', redirect: 'error', cache: 'no-store', signal,
      headers: { accept: 'application/json', ...(config.token ? { authorization: 'Bearer ' + config.token } : {}) },
    });
    if (reply.status !== 200) {
      await reply.body?.cancel().catch(() => {});
      return reply.status === 401 || reply.status === 403 ? 'auth-required' : 'unavailable';
    }
    const body = await boundedJson(reply);
    if (body?.status !== 'ok' || body.retcode !== 0) return 'unavailable';
    return account(body.data?.user_id) === (config.messaging.botQQ ?? config.ownerQQ) ? 'ready' : 'account-unverified';
  } catch {
    return 'unavailable';
  }
}

async function loadDshModules() {
  const [client, preset] = await Promise.all([
    import('../' + coreDirectory + '/integrated/dsh.mjs'),
    import('../' + coreDirectory + '/integrated/profile.mjs'),
  ]);
  return { createDshClient: client.createDshClient, ...preset };
}

async function readDshReceipt(packageRoot, origin) {
  const file = path.join(packageRoot, 'local', 'dsh-url.txt');
  const value = (await readPlain(file, 4096)).trim();
  const escaped = origin.replaceAll('.', '\\.');
  const match = new RegExp('^' + escaped + '/\\?token=([a-zA-Z0-9_-]{16,1024})$').exec(value);
  return match?.[1] ?? null;
}

async function getDshClient(config, packageRoot, loadDsh, fetchImpl, signal) {
  const launchToken = await readDshReceipt(packageRoot, config.dshOrigin).catch(() => null);
  if (!launchToken) return null;
  try {
    const { createDshClient, presetId, presetName, presetDocument } = await loadDsh();
    const scopedFetch = (url, options) => {
      if (new URL(url).origin !== config.dshOrigin) throw invalidConfig();
      return fetchImpl(url, { ...options, signal: AbortSignal.any([signal, options.signal]) });
    };
    return createDshClient({
      origin: config.dshOrigin, launchToken, presetId, presetName, presetDocument, timeoutMs: TIMEOUT,
    }, { fetchImpl: scopedFetch });
  } catch { return null; }
}

async function readDsh(config, packageRoot, loadDsh, fetchImpl, signal) {
  try {
    const client = await getDshClient(config, packageRoot, loadDsh, fetchImpl, signal);
    if (!client) return 'receipt-unavailable';
    await client.health();
    const { status } = await client.accountStatus();
    return status === 'credential-stored' ? 'ready' : 'login-required';
  } catch {
    return 'unavailable';
  }
}

export async function startCetviaBridge({
  config: settings, packageRoot = packageDirectory, fetchImpl = fetch, loadDsh = loadDshModules, listenPort,
  qqIntegrationEnabled,
} = {}) {
  const config = validateConfig(settings);
  const expectedToken = config.consoleToken ? authDigest(config.consoleToken) : null;
  const stopSignal = new AbortController();
  const qqEnabled = qqIntegrationEnabled ?? (() => true);
  let oneBotStatus = config.ownerQQ ? 'checking' : 'not-configured';
  let dshStatus = config.dshOrigin ? 'checking' : 'not-configured';
  let pending;
  let lastChecked = 0;
  let closePromise;
  const localDirectory = path.join(packageRoot, 'local');
  let mediaPromise, toolsPromise;
  const media = () => mediaPromise ??= createMediaLibrary({ local: localDirectory });
  const usageModule = () => import('../' + coreDirectory + '/integrated/usage.mjs');
  const localTools = () => toolsPromise ??= Promise.resolve().then(() => createCetviaLocalTools({ local: localDirectory,
    databasePath: memoryPaths.resolveCetviaMemoryPath({ local: localDirectory }),
    readUsage: options => usageModule().then(module => module.readDshUsage(localDirectory, options)).catch(() => null),
  }));
  let transport;
  function refresh(qq) {
    if ((!config.dshOrigin && !(qq && config.ownerQQ)) || pending || stopSignal.signal.aborted || Date.now() - lastChecked < REFRESH_MS) return;
    const signal = AbortSignal.any([stopSignal.signal, AbortSignal.timeout(TIMEOUT)]);
    pending = Promise.all([
      qq && config.ownerQQ ? readOneBot(config, fetchImpl, signal) : 'not-configured',
      config.dshOrigin ? readDsh(config, packageRoot, loadDsh, fetchImpl, signal) : dshStatus,
    ]).then(([nextOneBot, nextDsh]) => {
      oneBotStatus = nextOneBot;
      dshStatus = nextDsh;
      lastChecked = Date.now();
    }).finally(() => { pending = undefined; });
  }

  function snapshot() {
    const qq = qqEnabled();
    refresh(qq);
    const link = qq && transport?.state();
    return {
      service: 'cetviabridge', ready: true, configured: Boolean(config.dshOrigin || (qq && config.ownerQQ)), messagingAvailable: link?.ready === true,
      toolsReady: link?.toolsReady === true, sendingEnabled: qq && (link?.sendingEnabled ?? config.messaging.sendingEnabled), selfHeal: qq && config.messaging.selfHeal,
      dshReady: dshStatus === 'ready', dshStatus, oneBotReady: qq && oneBotStatus === 'ready', oneBotStatus: qq ? oneBotStatus : 'disabled',
      ...(qqIntegrationEnabled && { qqIntegrationEnabled: qq }),
    };
  }

  function authenticated(req) {
    const supplied = req.headers['x-console-token'];
    return expectedToken && typeof supplied === 'string' && CONTROL_TOKEN.test(supplied) &&
      timingSafeEqual(expectedToken, authDigest(supplied));
  }

  const mediaActions = new Map([['importImage', 'image'], ['importSticker', 'sticker'], ['importVoice', 'voice']]);
  const qqControlActions = ['auditLog', 'getReceipt', 'stopSending'];
  let pendingToolRequests = 0;
  async function tool(req, res) {
    if (pendingToolRequests >= 4) return response(res, 429, { ok: false, error: 'CETVIA_QQ_BUSY' });
    pendingToolRequests++;
    let name;
    const requestLifetime = new AbortController();
    const cancel = () => { if (!res.writableEnded) requestLifetime.abort(); };
    res.once('close', cancel);
    try {
      const request = await readToolBody(req);
      name = request.name;
      const { args } = request;
      let result;
      if (qqControlActions.includes(name) && !qqEnabled()) throw routeError('CETVIA_QQ_TOOLS_DISABLED');
      if (Object.hasOwn(qqActionDefinitions, name)) {
        if (!qqEnabled() || !config.messaging.toolsEnabled || !transport) throw routeError('CETVIA_QQ_TOOLS_DISABLED');
        result = await transport.runAction(name, args, requestLifetime.signal);
      } else if (Object.hasOwn(localToolDefinitions, name) || name === 'set_moment') {
        result = await (await localTools()).invoke(name === 'set_moment' ? 'local_moment' : name, args, { allowDestructive: true });
      } else if (mediaActions.has(name)) {
        const kind = mediaActions.get(name);
        result = await (await media()).importAsset({ kind, name: args.name, note: args.note, bytes: submissionBytes(args.base64, kind) });
      } else if (name === 'listStickers') {
        result = (await (await media()).listAssets({ kind: 'sticker' })).slice(0, 1000);
      } else if (name === 'getSticker' || name === 'deleteSticker') {
        const library = await media();
        const asset = args.note !== undefined && name === 'getSticker' ? await library.findSticker(args.note) : await library.getAsset(args.id);
        if (asset.kind !== 'sticker') throw routeError('CETVIA_MEDIA_NOT_FOUND');
        result = name === 'deleteSticker' ? await library.deleteAsset(asset.id) : asset;
      } else if (name === 'importLocalVoices') {
        result = await (await media()).importLocalVoices();
      } else if (name === 'auditLog') {
        const limit = args.limit ?? 50;
        if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw routeError('CETVIA_TOOL_INPUT_INVALID');
        result = transport?.logs(limit) ?? [];
      } else if (name === 'selfCheck') {
        result = snapshot();
      } else if (name === 'getReceipt') {
        if (typeof args.requestId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(args.requestId)) throw routeError('CETVIA_TOOL_INPUT_INVALID');
        result = transport?.receipt(args.requestId) ?? null;
      } else if (name === 'stopSending') {
        result = transport?.setWriteGate(false) ?? { sendingEnabled: false };
      } else throw routeError('CETVIA_TOOL_NOT_FOUND');
      try { if (name !== 'auditLog') transport?.audit(name, result?.status ?? 'completed'); } catch { /* keep the action result */ }
      return response(res, 200, { ok: true, result });
    } catch (error) {
      try { if (name) transport?.audit(name, 'refused'); } catch {}
      const code = typeof error?.code === 'string' && /^CETVIA_[A-Z_]{1,80}$/.test(error.code) ? error.code : 'CETVIA_TOOL_FAILED';
      return response(res, code === 'CETVIA_TOOL_NOT_FOUND' ? 404 : code === 'CETVIA_TOOL_BODY_TOO_LARGE' ? 413 : 400,
        { ok: false, error: code });
    } finally { res.off('close', cancel); pendingToolRequests--; }
  }

  const server = createServer({ requestTimeout: 5000, headersTimeout: 3000, maxHeaderSize: 8192 }, (req, res) => {
    const host = HOST + ':' + server.address()?.port;
    if (req.headers.host !== host || (req.headers.origin !== undefined && req.headers.origin !== 'http://' + host)) {
      response(res, 403, { ok: false, error: 'LOOPBACK_REQUIRED' });
      return;
    }
    if (req.method === 'GET' && req.url === '/health') return response(res, 200, snapshot());
    if (req.method === 'GET' && req.url === '/api/panel/conn') {
      if (!authenticated(req)) {
        return response(res, 401, { ok: false, error: 'CETVIABRIDGE_AUTH_REQUIRED' });
      }
      const state = snapshot();
      return response(res, 200, { ...state, ok: true, bridge: true, snowluma: { connected: state.oneBotReady } });
    }
    if (req.url === '/api/cetvia/tools') {
      if (!authenticated(req)) return response(res, 401, { ok: false, error: 'CETVIABRIDGE_AUTH_REQUIRED' });
      if (req.method === 'GET') {
        const qq = qqEnabled();
        return response(res, 200, { ok: true, qq: qq ? qqActionDefinitions : {}, local: localToolDefinitions,
          library: [...mediaActions.keys(), 'listStickers', 'getSticker', 'deleteSticker', 'importLocalVoices', 'selfCheck', 'set_moment', ...(qq ? qqControlActions : [])] });
      }
      if (req.method === 'POST') { void tool(req, res).catch(() => res.destroy()); return; }
    }
    response(res, 404, { ok: false, error: 'CETVIABRIDGE_ROUTE_UNAVAILABLE' });
  });
  server.listen({ host: HOST, port: listenPort ?? config.port, exclusive: true });
  try {
    await once(server, 'listening');
    if (qqEnabled() && (config.messaging.enabled || config.messaging.toolsEnabled)) {
      const { startQqDialogue } = await import('./qq-dialogue.mjs');
      transport = await startQqDialogue({ ...config.messaging, ownerQQ: config.ownerQQ, whitelist: config.whitelist,
        packageRoot, connection: { url: config.wsUrl, accessToken: config.token }, qqEnabled,
        media: config.messaging.toolsEnabled ? await media() : undefined,
        recordUsage: entry => usageModule().then(module => module.recordDshUsage(localDirectory, entry)),
        getDsh: () => getDshClient(config, packageRoot, loadDsh, fetchImpl, stopSignal.signal),
      });
    }
  } catch (error) {
    stopSignal.abort();
    if (server.listening) { server.close(); server.closeAllConnections(); }
    await transport?.close();
    throw error;
  }
  const port = server.address().port;

  return {
    port,
    close() {
      if (!closePromise) {
        stopSignal.abort();
        const closeServer = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        closePromise = Promise.all([closeServer, transport?.close()]).then(async () => {
          if (toolsPromise) (await toolsPromise.catch(() => null))?.close();
        });
        server.closeAllConnections();
      }
      return closePromise;
    },
  };
}

async function runCli(args) {
  if (args.length !== 2 || args[0] !== '--config') throw invalidConfig();
  let bridge;
  let stopping = false;
  async function stop() {
    if (stopping) return;
    stopping = true;
    try { await bridge?.close(); }
    finally { if (process.connected) process.disconnect(); }
  }
  process.once('SIGINT', () => { void stop(); });
  process.once('SIGTERM', () => { void stop(); });
  process.once('disconnect', () => { void stop(); });
  process.on('message', message => {
    if (message?.type === 'cetviabridge:stop') void stop();
  });
  const config = JSON.parse(await readPlain(args[1], CONFIG_BYTES));
  if (stopping) return;
  const local = path.join(packageDirectory, 'local');
  let qqIntegrationEnabled;
  if (!path.relative(path.join(local, 'cetviabridge', 'config.json'), args[1])) {
    const { readQqIntegration } = await import('./qq-integration.cjs');
    qqIntegrationEnabled = () => readQqIntegration(local);
  }
  bridge = await startCetviaBridge({ config, qqIntegrationEnabled });
  if (stopping) return bridge.close();
  if (process.connected) {
    process.send({ type: 'cetviabridge:ready', port: bridge.port }, error => { if (error) void stop(); });
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  void runCli(process.argv.slice(2)).catch(() => {
    process.stderr.write('Cetviabridge did not start. Check the local settings and port.\n');
    process.exitCode = 1;
    if (process.connected) process.disconnect();
  });
}
