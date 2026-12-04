import { spawn } from 'node:child_process';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from '../framework/node_modules/ws/wrapper.mjs';
import { QqSendControl } from '../framework/src/storage/qq-send-control.mjs';

const root = await fs.realpath(fileURLToPath(new URL('../', import.meta.url)));
const coreDirectory = path.basename(fileURLToPath(new URL('./', import.meta.url)));
const local = path.join(root, 'local');
const lockFile = path.join(local, 'control.key');
const chatCodeFile = 'chat-unlock.txt';
const cetviaChatUrl = 'http://127.0.0.1:3335/chat/';
const cetviaLoginUrl = cetviaChatUrl + 'login';
const address = '\\\\.\\pipe\\whale-rc10-' + createHash('sha256').update(root.toLowerCase()).digest('hex');
const reserved = new Set([3000, 3001, 3100, 3220, 3222, 5099, 5100]);
const id = value => typeof value === 'string' && /^[1-9][0-9]{0,15}$/.test(value) &&
  Number.isSafeInteger(Number(value));
const port = value => Number.isInteger(value) && value >= 1024 && value <= 65535 && !reserved.has(value);
const token = () => randomBytes(24).toString('base64url');

function fail(code) { throw Object.assign(new Error(code), { code }); }
function output(data) { console.log(JSON.stringify(data)); }
function openBrowser(url) {
  const opener = spawn(path.join(process.env.SystemRoot, 'System32', 'rundll32.exe'),
    ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore', windowsHide: true });
  return new Promise((resolve, reject) => {
    opener.once('error', reject);
    opener.once('spawn', () => { opener.unref(); resolve(); });
  });
}
function withDeadline(promise, ms, code) {
  return Promise.race([promise, delay(ms, undefined, { ref: false }).then(() => fail(code))]);
}

function workerEnvironment(values) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^(WHALE_|NODE_OPTIONS$|NODE_PATH$|NODE_V8_COVERAGE$|NODE_COMPILE_CACHE$|QQ_SEND_BLOCK$)/i.test(key)));
  return { ...env, ...values, TEMP: local, TMP: local, NODE_DISABLE_COMPILE_CACHE: '1' };
}

async function prepareLocal() {
  if (!/^[a-z]:[\\/]/i.test(root) || root === path.parse(root).root) fail('EXTRACT_TO_LOCAL_DRIVE');
  await fs.mkdir(local, { recursive: true });
  if (path.relative(local, await fs.realpath(local))) fail('LOCAL_DIRECTORY_REDIRECTED');
}

async function localFile(filename, read, need = true) {
  const file = path.join(local, filename);
  const stat = await fs.lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1)) fail('LOCAL_FILE_REDIRECTED');
  if (!stat && need) fail('LOCAL_FILE_MISSING');
  return read && stat ? fs.readFile(file, 'utf8') : file;
}

async function atomicFile(filename, contents, { replace = true } = {}) {
  const destination = await localFile(filename, false, false);
  const temporary = path.join(local, '.write-' + token());
  await fs.writeFile(temporary, contents, { flag: 'wx', mode: 0o600 });
  try {
    if (replace) await fs.rename(temporary, destination);
    else await fs.link(temporary, destination);
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

async function persistToken() {
  let value;
  try { value = (await localFile('gateway-token.txt', true)).trim(); }
  catch (error) {
    if (error.code !== 'LOCAL_FILE_MISSING') throw error;
    value = token();
    await atomicFile('gateway-token.txt', value + '\n', { replace: false });
  }
  if (!/^[a-zA-Z0-9._~-]{16,256}$/.test(value)) fail('INVALID_LOCAL_GATEWAY_TOKEN');
  return value;
}

async function readTestProfile() {
  const text = await localFile('test-config.json', true);
  if (text.length > 16384) fail('INVALID_TEST_CONFIG');
  let profile;
  try { profile = JSON.parse(text.replace(/^\uFEFF/, '')); }
  catch { fail('INVALID_TEST_CONFIG'); }
  if (!profile || Array.isArray(profile) || typeof profile !== 'object' ||
    Object.keys(profile).some(key => !['accountId', 'testAccountConfirmed', 'gatewayPort', 'upstream', 'send'].includes(key)) ||
    profile.testAccountConfirmed !== true ||
    !id(profile.accountId) || !port(profile.gatewayPort) || profile.gatewayPort === 3108) fail('INVALID_TEST_CONFIG');
  const u = profile.upstream;
  if (!u || typeof u !== 'object' || Array.isArray(u) ||
    Object.keys(u).some(key => !['url', 'token', 'provider', 'application'].includes(key)) ||
    !/^[a-zA-Z0-9._~+\/=-]{16,256}$/.test(u.token ?? '') ||
    !/^[a-z][a-z0-9-]{0,63}$/.test(u.provider ?? '') ||
    !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/.test(u.application ?? '')) fail('INVALID_TEST_UPSTREAM');
  let endpoint;
  if (!/^wss?:\/\/127\.0\.0\.1:[0-9]{2,5}(?:\/[^?#\\\s]*)?$/.test(u.url ?? '')) fail('INVALID_TEST_UPSTREAM');
  try { endpoint = new URL(u.url); } catch { fail('INVALID_TEST_UPSTREAM'); }
  if (!port(Number(endpoint.port)) || Number(endpoint.port) === profile.gatewayPort || Number(endpoint.port) === 3332) {
    fail('INVALID_TEST_UPSTREAM_PORT');
  }
  const send = profile.send;
  if (send !== undefined && (send === null || typeof send !== 'object' || Array.isArray(send) ||
    Object.keys(send).some(key => !['peer', 'group', 'revoke', 'interactions'].includes(key)) ||
    !id(send.peer) || send.peer === profile.accountId || (send.group !== undefined && !id(send.group)) ||
    (send.revoke !== undefined && typeof send.revoke !== 'boolean') ||
    (send.interactions !== undefined && typeof send.interactions !== 'boolean') ||
    (send.revoke === true && (!['snowluma', 'neronet'].includes(u.provider) || u.provider !== u.application.toLowerCase())) ||
    (send.interactions === true && u.provider !== 'snowluma'))) fail('INVALID_TEST_SEND_SCOPE');
  return profile;
}

async function fixture() {
  const key = token();
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const accountId = '910001';
  server.on('connection', (socket, request) => {
    socket.on('error', () => socket.terminate());
    if (new URL(request.url, 'http://127.0.0.1').searchParams.get('access_token') !== key) {
      socket.close(1008); return;
    }
    const responses = {
      get_version_info: { app_name: 'whale-fixture', protocol_version: '11' },
      get_login_info: { user_id: Number(accountId), nickname: 'Whale demo' },
      get_status: { online: true, good: true },
      get_stranger_info: { user_id: Number(accountId), nickname: 'Whale demo' },
      get_friend_list: [], get_group_list: []
    };
    socket.on('message', raw => {
      const { action, echo } = JSON.parse(raw);
      const accepted = Object.hasOwn(responses, action);
      socket.send(JSON.stringify({ status: accepted ? 'ok' : 'failed', retcode: accepted ? 0 : 1404,
        data: accepted ? responses[action] : null, echo }));
    });
  });
  return {
    address: { accountId, gatewayPort: 3332, upstream: { url: 'ws://127.0.0.1:' + server.address().port,
      token: key, application: 'whale-fixture', provider: 'fixture' } },
    close() { for (const socket of server.clients) socket.terminate(); server.close(); }
  };
}

async function workerConfiguration(profile, write) {
  const accessToken = await persistToken();
  const { accountId, gatewayPort, upstream, send } = profile;
  if (accessToken === upstream.token) fail('GATEWAY_TOKEN_MUST_BE_SEPARATE');
  const gateway = {
    ...(profile.testAccountConfirmed === true ? { WHALE_TEST_ACCOUNT_CONFIRMED: 'true' } : {}),
    WHALE_ONEBOT_WS_URL: upstream.url, WHALE_ONEBOT_WS_TOKEN: upstream.token,
    WHALE_ONEBOT_PROVIDER: upstream.provider, WHALE_ONEBOT_EXPECT_APP: upstream.application,
    WHALE_ONEBOT_SELF_ID: accountId, WHALE_QQ_HTTP_PORT: String(gatewayPort), WHALE_QQ_HTTP_TOKEN: accessToken
  };
  const flags = [];
  if (write) {
    if (!send) fail('TEST_SEND_SCOPE_REQUIRED');
    const databaseName = 'test-send.db';
    const database = await localFile(databaseName, false, false);
    for (const suffix of ['-wal', '-shm', '-journal']) await localFile(databaseName + suffix, false, false);
    const control = new QqSendControl({ file: database, accountId });
    try {
      const state = control.state();
      const { claimed, dispatching, pending, unknown } = state.newOutbox;
      if (claimed || dispatching || pending || unknown || state.legacyAttempts.length) fail('TEST_LEDGER_RECONCILIATION_REQUIRED');
      if (state.runner === 'snowluma') {
        control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: state.generation });
      }
    } finally { control.close(); }
    const scopes = ['private:' + send.peer, ...(send.group ? ['group:' + send.group] : [])].join(',');
    gateway.WHALE_QQ_SEND_SCOPES = scopes;
    gateway.WHALE_QQ_SEND_DB = database;
    flags.push('--send');
    if (send.revoke === true) {
      gateway.WHALE_QQ_REVOKE_SCOPES = 'private:' + send.peer;
      flags.push('--qq-revoke');
    }
    if (send.interactions === true) flags.push('--qq-interactions');
  }
  const receipt = Object.fromEntries(Object.entries(gateway).filter(([key]) => !key.startsWith('WHALE_ONEBOT_') ||
    key === 'WHALE_ONEBOT_SELF_ID'));
  await atomicFile('gateway.env', Object.entries(receipt).map(([key, value]) => key + '=' + JSON.stringify(value)).join('\n') + '\n');
  return { env: workerEnvironment(gateway), flags, script: coreDirectory + '/gateway-worker.mjs' };
}

async function chatConfiguration() {
  const code = token();
  await atomicFile(chatCodeFile, code + '\n');
  return { env: workerEnvironment({ WHALE_CHAT_UNLOCK_CODE: code }), flags: [] };
}

async function controlRequest(command) {
  const openLogin = command === 'login';
  if (openLogin) command = 'status';
  const key = (await localFile('control.key', true).catch(error => {
    if (error.code !== 'LOCAL_FILE_MISSING') throw error;
    return '';
  })).trim();
  const result = await new Promise((resolve, reject) => {
    let response = '';
    const socket = net.connect(address);
    socket.setTimeout(15000, () => socket.destroy(new Error('Control timeout')));
    socket.on('connect', () => socket.write(JSON.stringify({ command, key }) + '\n'));
    socket.on('data', part => {
      response += part;
      if (response.length > 2048) socket.destroy(new Error('Control response size'));
    });
    socket.on('end', () => {
      try { resolve(JSON.parse(response)); } catch { reject(new Error('Control response')); }
    });
    socket.on('error', error => {
      if (['ENOENT', 'ECONNREFUSED'].includes(error.code)) resolve({ status: 'not-running' });
      else reject(error);
    });
  });
  if (openLogin) {
    if (result.status !== 'ready' || result.mode !== 'cetvia' || result.url !== cetviaChatUrl) fail('CETVIA_START_FIRST');
    if (result.chatMode === 'existing-bridge') fail('CETVIA_EXISTING_BRIDGE_NO_LOGIN');
    try { await openBrowser(cetviaLoginUrl); }
    catch { fail('CETVIA_BROWSER_OPEN_FAILED'); }
    return output({ status: 'login-opened', loginUrl: cetviaLoginUrl });
  }
  if (command === 'status' && result.status === 'ready' && result.mode === 'cetvia' && result.url === cetviaChatUrl &&
      result.chatMode !== 'existing-bridge') {
    const raw = (await localFile('dsh-url.txt', true).catch(error => {
      if (error.code !== 'LOCAL_FILE_MISSING') throw error;
      return '';
    })).trim();
    if (/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/\?token=[\w-]{32,128}$/.test(raw)) result.dshUrl = raw;
  }
  if (command === 'status' && ['ready', 'listening'].includes(result.status) &&
      /^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(result.url ?? '')) {
    const accessToken = (await localFile('gateway-token.txt', true)).trim();
    const health = await fetch(result.url + '/healthz', {
      headers: { authorization: 'Bearer ' + accessToken }, redirect: 'error', signal: AbortSignal.timeout(1500)
    }).then(response => response.ok ? response.json() : null).catch(() => null);
    const data = health?.data;
    result.upstreamVerified = data?.upstreamConnected === true && data.upstreamVerified === true;
    if (result.sendingConfigured) {
      result.sendUpstreamVerified = data?.integrations?.sendVerification?.status === 'verified';
    }
    result.status = result.upstreamVerified && (!result.sendingConfigured || result.sendUpstreamVerified) ? 'ready' : 'listening';
  }
  output(result);
  if (result.status === 'declined' || result.status === 'forced-stop') process.exitCode = 2;
}

async function start(mode) {
  let active, child, mock, stop, closing, controlReady = false;
  const chatMode = mode === 'chat' || mode === 'cetvia';
  const key = token();
  const sockets = new Set();
  const sameKey = candidate => typeof candidate === 'string' && /^[A-Za-z0-9_-]{32}$/.test(candidate) &&
    timingSafeEqual(Buffer.from(candidate), Buffer.from(key));
  const stopChild = () => {
    closing ??= (async () => {
      if (child?.connected) child.send('stop', () => {});
      if (!child) return { status: 'stopped' };
      try {
        const code = await withDeadline(stop, mode === 'cetvia' ? 10000 : 5000, 'STOP_DEADLINE');
        return { status: code === 0 ? 'stopped' : 'forced-stop' };
      } catch {
        child.kill();
        await withDeadline(stop, 2000, 'FORCED_STOP_TIMEOUT');
        return { status: 'forced-stop' };
      }
    })();
    return closing;
  };
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => {});
    socket.setTimeout(13500, () => socket.destroy());
    let buffer = '';
    socket.on('data', async chunk => {
      buffer += chunk;
      if (buffer.length > 2048) { socket.destroy(); return; }
      if (!buffer.includes('\n')) return;
      socket.removeAllListeners('data');
      let request;
      try { request = JSON.parse(buffer); } catch {}
      let result = { status: 'declined' };
      try {
        if (request?.command === 'status') {
          if (!active) result = { status: 'starting' };
          else if (controlReady && sameKey(request.key)) result = active;
        }
        if (sameKey(request?.key) && request.command === 'stop') result = await stopChild();
      } catch {}
      socket.end(JSON.stringify(result) + '\n');
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(address, resolve);
  }).catch(error => { fail(error.code === 'EADDRINUSE' ? 'PACKAGE_ALREADY_RUNNING' : 'CONTROL_LISTEN_FAILED'); });
  const signal = () => { void stopChild().catch(() => {}); };
  process.once('SIGINT', signal);
  process.once('SIGTERM', signal);
  if (process.connected) process.once('disconnect', signal);
  try {
    await atomicFile('control.key', key + '\n');
    controlReady = true;
    if (mode === 'demo') mock = await fixture();
    const { env, flags, script: gatewayScript } = chatMode
      ? await chatConfiguration()
      : await workerConfiguration(mock?.address ?? await readTestProfile(), mode === 'test-send');
    const script = chatMode ? (mode === 'cetvia' ? coreDirectory + '/integrated/worker.mjs' : coreDirectory + '/chat/worker.mjs') : gatewayScript;
    if (closing) return;
    child = spawn(process.execPath, [path.join(root, script), ...flags], {
      cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc']
    });
    child.on('error', () => {});
    stop = new Promise(resolve => child.once('close', code => resolve(code)));
    createInterface({ input: child.stdout }).on('line', line => {
      try {
        const data = JSON.parse(line);
        if (['ready', 'listening'].includes(data.status)) {
          active = { status: data.status, mode, url: data.url,
            ...(chatMode ? { unlockFile: 'local/' + chatCodeFile } : { sendingConfigured: data.sendingConfigured }) };
          if (mode === 'cetvia' && data.url === cetviaChatUrl) {
            active.chatMode = data.chatMode;
            if (data.chatMode !== 'existing-bridge') active.loginUrl = cetviaLoginUrl;
            if (process.env.CETVIA_OPEN_BROWSER === '1') void openBrowser(cetviaChatUrl).catch(() => {});
          }
          output(active);
        }
      } catch {}
    });
    createInterface({ input: child.stderr }).on('line', line => {
      try {
        const { code } = JSON.parse(line);
        if (/^[A-Z_]{1,64}$/.test(code ?? '')) console.error(JSON.stringify({ status: 'failed', code }));
      } catch {}
    });
    const code = await stop;
    if (!closing && code !== 0) fail(chatMode ? 'CHAT_PROCESS_EXITED' : 'GATEWAY_PROCESS_EXITED');
    if (closing && code !== 0) process.exitCode = 2;
  } finally {
    process.off('SIGINT', signal);
    process.off('SIGTERM', signal);
    process.off('disconnect', signal);
    mock?.close();
    for (const socket of sockets) if (!closing) socket.destroy();
    await fs.unlink(lockFile).catch(() => {});
    await fs.unlink(path.join(local, chatMode ? chatCodeFile : 'gateway.env')).catch(() => {});
    if (mode === 'cetvia') await fs.unlink(path.join(local, 'dsh-url.txt')).catch(() => {});
    server.close();
  }
}

try {
  const [action, mode = 'demo', ...extra] = process.argv.slice(2);
  if (extra.length || !['start', 'stop', 'status', 'login'].includes(action) ||
      (action === 'start' && !['demo', 'test', 'test-send', 'chat', 'cetvia'].includes(mode)) ||
      (action !== 'start' && process.argv.length !== 3)) fail('INVALID_CONTROL_COMMAND');
  await prepareLocal();
  if (action === 'start') await start(mode);
  else await controlRequest(action);
} catch (error) {
  const code = /^[A-Z][A-Z0-9_]{1,63}$/.test(error?.code ?? '') ? error.code : 'PORTABLE_CONTROL_FAILED';
  console.error(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 1;
}
