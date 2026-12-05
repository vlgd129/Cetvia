import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { appendFile, copyFile, cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, request as httpRequest } from 'node:http';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const host = '127.0.0.1';
const chatPort = 3335;
const chatOrigin = 'http://' + host + ':' + chatPort;
const scratchPrefix = '.cetvia-bridge-probe-';
const tools = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const packageRoot = path.dirname(tools);
const framework = path.basename(tools) === 'tools' ? path.join(packageRoot, 'framework') : packageRoot;
const execute = promisify(execFile);
const owner = '98001971';
const key = 'private:' + owner;
const token = randomBytes(24).toString('base64url');
const sent = [];
const marker = '既有桥接验收 ' + randomBytes(6).toString('hex');
const oldReply = '较早的多字节记录 🐳';
const newReply = '新落盘回复 🐋 ' + marker;
const busyMessage = marker + ' 忙碌';
const offlineMessage = marker + ' 离线';
let phase = 'preflight';
let scratch, fixtures, controller, controllerClosed, command, bridge, unlockCode, sessionCookie;
const output = [];
const report = {
  status: 'failed',
  chatMode: 'existing-bridge',
  bundledDshStarted: false,
  loginDisabled: false,
  notifyMatched: false,
  byteTail: false,
  acceptedNoReply: false,
  bridgeOfflineHint: false,
  reconnected: false,
  portsReleased: false,
};

function requireWithoutReportData(condition, code) {
  if (!condition) throw Object.assign(new Error(code), { code });
}

async function bounded(promise, milliseconds) {
  const timer = new AbortController();
  try {
    return await Promise.race([promise, delay(milliseconds, undefined, { signal: timer.signal, ref: false })]);
  } finally { timer.abort(); }
}

async function until(check, milliseconds = 8000) {
  const deadline = Date.now() + milliseconds;
  do {
    const value = await check();
    if (value) return value;
    await delay(120);
  } while (Date.now() < deadline);
  throw new Error('Fixture result timed out');
}

function listen(server, port = 0) {
  const listening = once(server, 'listening');
  server.listen(port, host);
  return listening;
}

async function closeServer(server) {
  if (!server?.listening) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

async function verifyChatPortFree() {
  const server = createServer();
  try { await listen(server, chatPort); }
  finally { await closeServer(server); }
}

function response(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}

async function openMockBridge(port = 0) {
  const server = createServer({ requestTimeout: 4000 }, async (req, res) => {
    try {
      if (req.headers['x-console-token'] !== token) return response(res, 401, { ok: false });
      if (req.method === 'GET' && req.url === '/api/panel/conn') {
        return response(res, 200, { ok: true, bridge: true, dshReady: true });
      }
      if (req.method !== 'POST' || req.url !== '/api/console/notify-ai') {
        return response(res, 404, { ok: false });
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (req.headers['content-type'] !== 'application/json' || body.key !== key || body.replyTo !== 'console' ||
          ![marker, busyMessage].includes(body.message)) return response(res, 400, { ok: false });
      sent.push(body);
      return response(res, 200, { ok: true, key, sessionId: 'fixture-console-session' });
    } catch { return response(res, 400, { ok: false }); }
  });
  await listen(server, port);
  return server;
}

// Keep all test HTTP traffic on explicit sockets to the local fixture.
function chatRequest(route, { cookie, value } = {}) {
  return new Promise((resolve, reject) => {
    const request = httpRequest({
      hostname: host,
      port: chatPort,
      path: '/chat/' + route,
      method: value === undefined ? 'GET' : 'POST',
      headers: {
        ...(cookie ? { cookie } : {}),
        ...(value === undefined ? {} : { origin: chatOrigin, 'content-type': 'application/json' }),
      },
      timeout: 4000,
    }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.once('error', reject);
      res.once('end', () => resolve({ status: res.statusCode, headers: res.headers,
        text: Buffer.concat(chunks).toString('utf8') }));
    });
    request.once('error', reject);
    request.once('timeout', () => request.destroy(new Error('Fixture HTTP timed out')));
    request.end(value === undefined ? undefined : JSON.stringify(value));
  });
}

function logRow(text) {
  return JSON.stringify({ role: 'assistant', text, at: Date.now() }) + '\n';
}

async function miniPackage() {
  const local = path.join(scratch, 'local');
  const profile = path.join(scratch, 'profile');
  const paths = [local, profile, path.join(scratch, 'tools', 'integrated'),
    path.join(scratch, 'framework', 'node_modules'), path.join(scratch, 'framework', 'src', 'storage')];
  await Promise.all(paths.map(directory => mkdir(directory, { recursive: true })));
  await cp(path.join(framework, 'node_modules', 'ws'), path.join(scratch, 'framework', 'node_modules', 'ws'),
    { recursive: true, errorOnExist: true, force: false });
  await Promise.all(['qq-send-control.mjs', 'message-database.mjs'].map(file =>
    copyFile(path.join(framework, 'src', 'storage', file), path.join(scratch, 'framework', 'src', 'storage', file))));
  const control = path.join(scratch, 'tools', 'control.mjs');
  await copyFile(path.join(tools, 'control.mjs'), control);
  const modules = ['worker.mjs', 'settings.mjs', 'existing-bridge.mjs', 'dialogue.mjs', 'dsh.mjs',
    'login-receipt.mjs', 'profile.mjs', 'runtime-install.mjs', 'runtime.mjs', 'tool-guard.mjs'];
  await Promise.all(modules.map(file => copyFile(path.join(tools, 'integrated', file), path.join(scratch, 'tools', 'integrated', file))));
  await mkdir(path.join(scratch, 'tools', 'chat', 'public'), { recursive: true });
  await Promise.all(['server.mjs', 'tool-receipts.cjs', 'tail.mjs', 'dialogue.mjs', 'public/index.html', 'public/style.css', 'public/app.js'].map(file =>
    copyFile(path.join(tools, 'chat', file), path.join(scratch, 'tools', 'chat', file))));
  const environment = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => !/^(WHALE_|DSH_|QQ_|CETVIA_|NODE_OPTIONS$|NODE_PATH$|NODE_(?:COMPILE_CACHE|V8_COVERAGE|USE_ENV_PROXY)$|(?:ALL|HTTP|HTTPS)_PROXY$)/i.test(name)));
  const env = { ...environment, CETVIA_OPEN_BROWSER: '0', HOME: profile, USERPROFILE: profile, TEMP: local, TMP: local,
    NODE_DISABLE_COMPILE_CACHE: '1' };
  return { local, control, profile, env };
}

function startController(control, env) {
  const child = spawn(process.execPath, [control, 'start', 'cetvia'], {
    cwd: scratch, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
  const closed = new Promise(resolve => child.once('close', resolve));
  child.on('error', () => {});
  const ready = new Promise(resolve => {
    createInterface({ input: child.stdout }).on('line', line => {
      if (output.length < 30) output.push(line);
      try {
        const value = JSON.parse(line);
        if (value.status === 'ready') resolve(value);
      } catch { /* Other output is covered by the credential check. */ }
    });
  });
  createInterface({ input: child.stderr }).on('line', line => {
    if (output.length < 30) output.push(line);
  });
  return { child, closed, ready };
}

async function checkNoBundledDsh(local, profile) {
  const expectedNames = new Set(['cetvia-config.json', 'chat-unlock.txt', 'control.key']);
  assert.ok((await readdir(local)).every(name => expectedNames.has(name)));
  assert.deepEqual(await readdir(profile), []);
  await assert.rejects(lstat(path.join(scratch, 'runtime')), { code: 'ENOENT' });
}

try {
  assert.ok(process.argv.length === 2 && process.platform === 'win32' && /^[dD]:[\\/]/.test(packageRoot));
  assert.equal(path.relative(packageRoot, await realpath(packageRoot)), '');
  phase = 'chat-port-in-use';
  await verifyChatPortFree();
  phase = 'fixture';
  scratch = await mkdtemp(path.join(packageRoot, scratchPrefix));
  const { local, control, profile, env } = await miniPackage();
  fixtures = path.join(scratch, 'fixture-bridge');
  await mkdir(fixtures);
  const bridgeConfig = path.join(fixtures, 'config.json');
  const chatLog = path.join(fixtures, 'chat.jsonl');
  const configContent = JSON.stringify({ ownerQQ: owner, consoleToken: token });
  const initialLog = logRow(oldReply);
  await writeFile(bridgeConfig, configContent);
  await writeFile(chatLog, initialLog);
  bridge = await openMockBridge();
  const mockPort = bridge.address().port;
  const cetviaConfig = JSON.stringify({ mode: 'existing-bridge', existingBridge: {
    origin: 'http://' + host + ':' + mockPort, bridgeConfig, chatLog, key,
  } });
  await writeFile(path.join(local, 'cetvia-config.json'), cetviaConfig);
  command = async action => {
    try {
      const result = await execute(process.execPath, [control, action], { cwd: scratch, env, windowsHide: true, timeout: 16000 });
      output.push(result.stdout, result.stderr);
      return { exitCode: 0, value: JSON.parse(result.stdout) };
    } catch (error) {
      output.push(error.stdout ?? '', error.stderr ?? '');
      let value;
      try { value = JSON.parse(error.stderr); } catch {}
      return { exitCode: error.code, value };
    }
  };
  phase = 'start';
  const launch = startController(control, env);
  controller = launch.child;
  controllerClosed = launch.closed;
  const ready = await bounded(Promise.race([launch.ready, controllerClosed.then(() => null)]), 15000);
  requireWithoutReportData(ready?.url === chatOrigin + '/chat/', 'CONTROLLER_NOT_READY');
  assert.equal(ready?.mode, 'cetvia');
  assert.equal(ready.chatMode, 'existing-bridge');
  assert.ok(!('loginUrl' in ready) && !('dshUrl' in ready));
  const status = await command('status');
  assert.equal(status.exitCode, 0);
  assert.equal(status.value?.chatMode, 'existing-bridge');
  assert.ok(!('loginUrl' in status.value) && !('dshUrl' in status.value));

  phase = 'chat-unlock';
  assert.equal((await chatRequest('api/state')).status, 401);
  unlockCode = (await readFile(path.join(local, 'chat-unlock.txt'), 'utf8')).trim();
  const unlock = await chatRequest('api/unlock', { value: { code: unlockCode } });
  assert.equal(unlock.status, 200);
  const cookie = unlock.headers['set-cookie']?.[0];
  assert.ok(typeof cookie === 'string' && /HttpOnly/i.test(cookie));
  sessionCookie = cookie.split(';', 1)[0];
  const state = async () => {
    const result = await chatRequest('api/state', { cookie: sessionCookie });
    assert.equal(result.status, 200);
    return JSON.parse(result.text);
  };
  const online = await until(async () => {
    const current = await state();
    return current.connected && current;
  });
  assert.equal(online.chatMode, 'existing-bridge');
  assert.notEqual(online.setupReady, true);
  assert.equal(online.identity, undefined);

  phase = 'login-disabled';
  const page = await chatRequest('');
  assert.equal(page.status, 200);
  assert.match(page.text, /data-chat-mode="existing-bridge"/);
  assert.match(page.text, /data-setup="disabled"/);
  const styles = await chatRequest('style.css');
  assert.equal(styles.status, 200);
  assert.match(styles.text, /\[data-chat-mode="existing-bridge"\]\s+#open-deepseek\b/);
  assert.equal((await chatRequest('login')).status, 404);
  assert.equal((await chatRequest('api/setup', { cookie: sessionCookie })).status, 404);
  const login = await command('login');
  assert.equal(login.exitCode, 1);
  assert.equal(login.value?.code, 'CETVIA_EXISTING_BRIDGE_NO_LOGIN');
  report.loginDisabled = true;
  await checkNoBundledDsh(local, profile);

  phase = 'notify';
  const send = text => chatRequest('api/send', { cookie: sessionCookie, value: { text } });
  assert.equal((await send(marker)).status, 200);
  assert.deepEqual(sent, [{ key, message: marker, replyTo: 'console' }]);
  report.notifyMatched = true;
  assert.equal((await state()).delivery, 'awaiting-log');

  phase = 'byte-tail';
  const line = Buffer.from(logRow(newReply));
  const split = line.indexOf(Buffer.from('🐋')) + 2;
  assert.ok(split > 2 && split < line.length);
  await appendFile(chatLog, line.subarray(0, split));
  const prefix = await state();
  assert.equal(prefix.delivery, 'awaiting-log');
  assert.ok(!prefix.messages.some(row => row.text === newReply));
  await appendFile(chatLog, line.subarray(split));
  const observed = await until(async () => {
    const current = await state();
    return current.delivery === 'reply-observed' && current;
  });
  const replies = observed.messages.filter(row => row.role === 'assistant' && row.text === newReply);
  assert.equal(replies.length, 1);
  assert.equal((await state()).messages.filter(row => row.text === newReply).length, 1);
  assert.equal(await readFile(chatLog, 'utf8'), initialLog + line.toString('utf8'));
  report.byteTail = true;

  phase = 'accepted-no-reply';
  assert.equal((await send(busyMessage)).status, 200);
  assert.deepEqual(sent, [{ key, message: marker, replyTo: 'console' }, { key, message: busyMessage, replyTo: 'console' }]);
  const accepted = await until(async () => {
    const current = await state();
    return current.delivery === 'accepted-no-reply' && current;
  }, 16000);
  assert.equal(accepted.busy, false);
  assert.equal(accepted.connected, true);
  report.acceptedNoReply = true;

  phase = 'bridge-offline';
  await closeServer(bridge);
  const offline = await until(async () => {
    const current = await state();
    return !current.connected && current.error === 'CHAT_BRIDGE_OFFLINE' && current;
  });
  assert.equal(offline.chatMode, 'existing-bridge');
  const refused = await send(offlineMessage);
  assert.equal(refused.status, 503);
  assert.equal(JSON.parse(refused.text).code, 'CHAT_BRIDGE_OFFLINE');
  const browserScript = await chatRequest('app.js');
  assert.equal(browserScript.status, 200);
  assert.match(browserScript.text, /桥接未运行/);
  await checkNoBundledDsh(local, profile);
  report.bridgeOfflineHint = true;

  phase = 'bridge-reconnect';
  bridge = await openMockBridge(mockPort);
  await until(async () => (await state()).connected);
  assert.equal(sent.length, 2);
  assert.equal(await readFile(chatLog, 'utf8'), initialLog + line.toString('utf8'));
  assert.equal(await readFile(bridgeConfig, 'utf8'), configContent);
  assert.equal(await readFile(path.join(local, 'cetvia-config.json'), 'utf8'), cetviaConfig);
  await checkNoBundledDsh(local, profile);
  report.reconnected = true;

  phase = 'shutdown';
  const stopped = await command('stop');
  assert.equal(stopped.exitCode, 0);
  assert.equal(stopped.value?.status, 'stopped');
  assert.equal(await bounded(controllerClosed, 8000), 0);
  await verifyChatPortFree();
  await assert.rejects(lstat(path.join(local, 'chat-unlock.txt')), { code: 'ENOENT' });
  await assert.rejects(lstat(path.join(local, 'dsh-url.txt')), { code: 'ENOENT' });
  report.portsReleased = true;
  const logs = output.join('\n');
  assert.ok(![token, unlockCode, sessionCookie].some(secret => logs.includes(secret)));
  report.status = 'passed';
} catch (error) {
  report.failure = phase;
  if (phase === 'chat-port-in-use' && error.code === 'EADDRINUSE') report.code = 'PORT_3335_IN_USE';
  else if (/^[A-Z][A-Z0-9_]{1,40}$/.test(error.code ?? '')) report.code = error.code;
  process.exitCode = 1;
} finally {
  try {
    if (controller && controller.exitCode === null && controller.signalCode === null) {
      if (controller.connected) controller.disconnect();
      if (await bounded(controllerClosed, 13000) === undefined && controller.exitCode === null && controller.signalCode === null) {
        controller.kill();
        await bounded(controllerClosed, 4000);
      }
    }
    await closeServer(bridge);
    if (scratch) {
      const resolved = await realpath(scratch);
      assert.ok(path.dirname(resolved).toLowerCase() === packageRoot.toLowerCase() &&
        path.basename(resolved).startsWith(scratchPrefix) && path.relative(resolved, scratch) === '');
      await rm(resolved, { recursive: true, force: true, maxRetries: 3 });
    }
  } catch {
    report.status = 'failed';
    report.failure ??= 'cleanup';
    process.exitCode = 1;
  }
  console.log(JSON.stringify(report));
}
