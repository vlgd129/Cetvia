import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const [rootArg, reuse, browserProbe, ...extra] = process.argv.slice(2);
assert.ok(rootArg && !extra.length && (reuse === undefined || reuse === '--reuse-test-runtime'));
const root = path.resolve(rootArg);
assert.match(root, /^d:[\\/]/i);
if (!reuse) await assert.rejects(lstat(path.join(root, 'local')), { code: 'ENOENT' });
if (browserProbe) assert.match(browserProbe, /^d:[\\/]/i);
const env = { ...process.env, CETVIA_OPEN_BROWSER: '0', NODE_DISABLE_COMPILE_CACHE: '1' };
for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE', 'NODE_V8_COVERAGE']) delete env[key];
const node = path.join(root, 'runtime', 'node.exe');
const control = path.join(root, path.basename(path.dirname(path.dirname(fileURLToPath(import.meta.url)))), 'control.mjs');
const startedAt = Date.now();
const child = spawn(node, [control, 'start', 'cetvia'], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
const stopped = new Promise(resolve => child.once('close', resolve));
const failures = [];
createInterface({ input: child.stderr }).on('line', line => { failures.push(line); });
const ready = new Promise(resolve => {
  const lines = createInterface({ input: child.stdout });
  lines.on('line', line => {
    try { const packet = JSON.parse(line); if (packet.status === 'ready') resolve(packet); } catch {}
  });
});

function request(url, options) {
  return fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual', ...options });
}

async function command(action) {
  const process = spawn(node, [control, action], { cwd: root, env, windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  process.stdout.setEncoding('utf8').on('data', data => { output += data; });
  assert.equal(await new Promise(resolve => process.once('close', resolve)), 0);
  return JSON.parse(output);
}

async function stopPackage() {
  assert.equal((await command('stop')).status, 'stopped');
  assert.equal(await stopped, 0);
}

async function verifyPrivateReceipt(file) {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  const check = `
$ErrorActionPreference = 'Stop'
$acl = [IO.File]::GetAccessControl($env:CETVIA_TEST_LOGIN_FILE)
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
if (!$acl.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid -or
    $rules[0].IsInherited -or $rules[0].AccessControlType -ne 'Allow') { exit 1 }
`;
  await promisify(execFile)(powershell, ['-NoProfile', '-NonInteractive', '-Command', check], {
    env: { ...env, CETVIA_TEST_LOGIN_FILE: file }, windowsHide: true, timeout: 30000,
  }).catch(error => { throw new Error('DSH login receipt ACL check failed (' + (error.killed ? 'timeout' : error.code) + ')'); });
}

try {
  const announcement = await Promise.race([ready, stopped.then(() => null), sleep(12000, null, { ref: false })]);
  assert.ok(announcement, failures.join('\n'));
  assert.equal(announcement.mode, 'cetvia');
  assert.ok(announcement.dshUrl === undefined, 'Start output must not contain credentials');
  const base = new URL(announcement.url);
  assert.equal(base.href, 'http://127.0.0.1:3335/chat/');
  assert.match(await (await request(base)).text(), /id="open-deepseek"[^>]*href="\/chat\/login"/);
  const status = await command('status');
  assert.equal(status.mode, 'cetvia');
  assert.equal(status.loginUrl, new URL('login', base).href);
  const startLogin = await request(status.loginUrl);
  assert.equal(startLogin.status, 200);
  assert.match(await startLogin.text(), /id="open-dsh"[^>]*href="\/chat\/api\/setup"/);
  assert.equal((await request(new URL('api/setup', base))).status, 401);
  assert.equal((await request(new URL('api/state', base))).status, 401);
  const code = (await readFile(path.join(root, 'local', 'chat-unlock.txt'), 'utf8')).trim();
  const unlock = await request(new URL('api/unlock', base), { method: 'POST', body: JSON.stringify({ code }),
    headers: { 'content-type': 'application/json', origin: base.origin } });
  assert.equal(unlock.status, 200);
  const headers = { cookie: unlock.headers.get('set-cookie').split(';', 1)[0] };
  let state;
  const phases = new Set();
  const deadline = Date.now() + 600000;
  do {
    state = await (await request(new URL('api/state', base), { headers })).json();
    assert.equal(state.identity, 'blank');
    assert.equal(state.connected, false);
    assert.deepEqual(state.messages, []);
    if (state.setupPhase) phases.add(state.setupPhase);
    if (state.error === 'CHAT_SIGN_IN_REQUIRED') break;
    assert.equal(state.error, 'CHAT_DSH_STARTING', failures.join('\n'));
    await sleep(500);
  } while (Date.now() < deadline);
  assert.equal(state.error, 'CHAT_SIGN_IN_REQUIRED', failures.join('\n'));
  assert.equal(state.setupReady, true);
  const readyMs = Date.now() - startedAt;
  if (process.env.CETVIA_EXPECT_UNPACK === '1') assert.ok(phases.has('unpacking'), 'First-start progress did not report unpacking');
  const receipt = path.join(root, 'local', 'dsh-url.txt');
  await verifyPrivateReceipt(receipt);
  const { dshUrl } = await command('status');
  assert.ok(typeof dshUrl === 'string' && dshUrl === (await readFile(receipt, 'utf8')).trim(),
    'Status must return the captured login address');
  const redirect = await request(new URL('api/setup', base), { headers });
  assert.equal(redirect.status, 303);
  assert.ok(redirect.headers.get('location') === dshUrl, 'Login action and Status must use the same address');
  const login = new URL(dshUrl);
  assert.equal(login.origin, 'http://127.0.0.1:3334');
  const browserLogin = await request(login);
  assert.equal(browserLogin.status, 303);
  assert.ok(browserLogin.headers.get('set-cookie')?.startsWith('dsh-auth-'));
  const destination = browserLogin.headers.get('location');
  assert.ok(destination && new URL(destination, login).href === login.origin + '/', 'Unsafe DSH landing path');
  const shell = await request(login.origin, { headers: { cookie: browserLogin.headers.get('set-cookie').split(';', 1)[0] } });
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get('content-type') ?? '', /^text\/html\b/);
  assert.match(await shell.text(), /<html\b/i);
  if (browserProbe) {
    const browser = spawn(process.execPath, [browserProbe, root], {
      cwd: path.dirname(browserProbe), env, windowsHide: true, stdio: 'inherit',
    });
    assert.equal(await new Promise((resolve, reject) => {
      browser.once('error', reject);
      browser.once('close', resolve);
    }), 0, 'Chromium login regression failed');
  }
  await stopPackage();
  await assert.rejects(request(login.origin));
  await assert.rejects(request(base));
  await assert.rejects(lstat(path.join(root, 'local', 'chat-unlock.txt')), { code: 'ENOENT' });
  await assert.rejects(lstat(receipt), { code: 'ENOENT' });
  console.log(JSON.stringify({ product: 'Cetvia', boot: 'passed', auth: 'passed', identity: 'blank',
    deepseek: 'status-url-http-200', receipt: 'owner-only', shutdown: 'passed', readyMs, startupPhases: [...phases] }));
} catch (error) {
  if (child.exitCode === null && child.signalCode === null) await stopPackage().catch(() => {});
  throw error;
}
