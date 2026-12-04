import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// A new, isolated package only. This probe stays on first-run setup and never
// enters chat, logs in to QQ/DeepSeek or sends a message. The desktop's existing
// probe switch selects an ephemeral star port instead of installed port 3336.
const source = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
const version = '0.2.17';
const drivePath = value => typeof value === 'string' && /^[a-z]:[\\/]/i.test(value) && path.isAbsolute(value);
assert.ok(process.platform === 'win32' && args.length >= 1 && args.length <= 2 && args.every(drivePath),
  'Usage: node scripts/verify-cetvia-native-0217.mjs <fresh unpacked Cetvia directory> [absolute report directory]');
const root = await realpath(args[0]);
assert.equal(path.relative(root, path.resolve(args[0])), '', 'The package directory must not be redirected');
assert.ok(path.relative(path.parse(root).root, root) && !/^Cetvia$/i.test(path.basename(root)),
  'Use a new isolated copy, never the installed Cetvia directory');
const exe = path.join(root, 'Cetvia.exe');
const local = path.join(root, 'local');
const probe = randomUUID();
const output = args[1] ? path.resolve(args[1]) : path.resolve(source, '../../outputs/Cetvia');
await mkdir(output, { recursive: true });
const reportFile = path.join(output, 'Cetvia-' + version + '-native-' + probe + '.json');
const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const execute = promisify(execFile);
const started = performance.now();
const totalLimit = 165_000;
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
  !/^(?:CETVIA_|NODE_OPTIONS$|NODE_PATH$|NODE_V8_COVERAGE$|ELECTRON_RUN_AS_NODE$)/i.test(name)));

async function exists(file) { try { return await lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } }
async function plain(file) {
  const info = await lstat(file);
  assert.ok(info.isFile() && info.nlink === 1 && path.relative(file, await realpath(file)) === '', 'Package file redirected');
  return info;
}
function checkTime() { assert.ok(performance.now() - started < totalLimit, 'Native probe exceeded its bounded time window'); }
async function query(script, values = {}, timeout = 6500) {
  checkTime();
  const wrapped = "$ErrorActionPreference='Stop'\n$env:PSModulePath=Join-Path $PSHOME 'Modules'\n" + script;
  const encoded = Buffer.from(wrapped, 'utf16le').toString('base64');
  const result = await execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
    { windowsHide: true, timeout, env: { ...env, ...values }, maxBuffer: 32 * 1024 });
  return JSON.parse(result.stdout);
}
async function processes() {
  return query(
    '$prefix=$env:CETVIA_NATIVE_ROOT.TrimEnd(' + "'\\'" + ')+ ' + "'\\'" + '\n' +
    '$items=@(Get-CimInstance Win32_Process -Property ExecutablePath,ProcessId | Where-Object {\n' +
    '  $_.ExecutablePath -and $_.ProcessId -ne [int]$env:CETVIA_NATIVE_SELF -and\n' +
    '  $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) } | Select-Object -ExpandProperty ProcessId)\n' +
    '[pscustomobject]@{count=$items.Count; pids=$items} | ConvertTo-Json -Compress',
    { CETVIA_NATIVE_ROOT: root, CETVIA_NATIVE_SELF: String(process.pid) });
}
async function windowState(pid, close = false) {
  return query(
    '$p=Get-Process -Id ([int]$env:CETVIA_NATIVE_PID) -ErrorAction SilentlyContinue\n' +
    '$matches=$null -ne $p -and $p.Path -eq $env:CETVIA_NATIVE_EXE\n' +
    '$visible=$matches -and $p.MainWindowHandle -ne [IntPtr]::Zero\n' +
    (close ? '[pscustomobject]@{matches=$matches; visible=$visible; closeRequested=([bool]($visible -and $p.CloseMainWindow()))} | ConvertTo-Json -Compress'
      : '[pscustomobject]@{matches=$matches; visible=$visible; title=($p.MainWindowTitle)} | ConvertTo-Json -Compress'),
    { CETVIA_NATIVE_PID: String(pid), CETVIA_NATIVE_EXE: exe });
}
async function portListening(port) {
  return query(
    '$network=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()\n' +
    '[bool](@($network.GetActiveTcpListeners() | Where-Object { $_.Port -eq [int]$env:CETVIA_NATIVE_PORT }).Count -gt 0) | ConvertTo-Json -Compress',
    { CETVIA_NATIVE_PORT: String(port) });
}
function launch(values) {
  const child = spawn(exe, values, { cwd: root, env, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: false, shell: false });
  let error;
  let diagnostic = '';
  child.stderr?.setEncoding('utf8').on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-16 * 1024); });
  child.on('error', value => { error = value.code || 'SPAWN_FAILED'; });
  const closed = new Promise(resolve => child.once('close', code => resolve(code)));
  return { child, closed, active: () => !error && child.exitCode === null && child.signalCode === null,
    failure: () => error || (child.exitCode === null ? null : '0x' + (child.exitCode >>> 0).toString(16)),
    diagnostic: () => diagnostic.replace(/(token|password|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[redacted]') };
}
async function until(check, label, limit = 20_000) {
  const end = performance.now() + limit;
  while (performance.now() < end) { checkTime(); const result = await check(); if (result) return result; await delay(120); }
  throw Error(label);
}
async function readProbe(file) {
  const info = await exists(file);
  if (!info) return null;
  assert.ok(info.isFile() && info.size < 16 * 1024, 'Invalid probe record');
  return JSON.parse(await readFile(file, 'utf8'));
}
async function health(url) {
  try {
    const response = await fetch(new URL('/healthz', url), { redirect: 'error', signal: AbortSignal.timeout(1800) });
    if (response.status !== 200) { await response.body?.cancel(); return null; }
    const data = await response.json();
    return { status: response.status, ...data };
  } catch { return null; }
}
async function relay(values) {
  const run = launch(values);
  try {
    const result = await Promise.race([run.closed.then(code => ({ code })), delay(15_000, null, { ref: false })]);
    assert.ok(result, 'Second instance did not finish'); assert.equal(result.code, 0, 'Second instance failed');
  } finally { if (run.active()) { run.child.kill(); await Promise.race([run.closed, delay(3000, null, { ref: false })]); } }
}
const report = { status: 'failed', productVersion: version, environment: 'Actual signed Electron executable; fresh first-run setup; ephemeral star child; no production connections',
  stage: root, probeId: probe, mainWindowVisible: false, blankSetup: false, starAutomaticallyStarted: false,
  starOwned: false, starHttp200: false, starUsesOwnMemory: false, starCatalogue: false, starPrivateNamespaceProtected: false, starPort: null,
  closeToTray: false, samePrimaryReopened: false, cleanShutdown: false, remainingPackageProcesses: null,
  starPortReleased: false, productSandboxDisabled: false, qqSendCalls: 0, dshLoginCalls: 0,
  screenshot: 'First-run wizard screenshots are supplied by the companion UI acceptance.', failure: null };
let app;
let starUrl;
try {
  await plain(exe); await plain(path.join(root, 'resources/app.asar'));
  assert.equal(await exists(local), null, 'Use a freshly extracted package without any local settings');
  const before = await processes();
  assert.equal(before.count, 0, 'This package already has a running process');
  app = launch(['--cetvia-desktop-probe=' + probe]);
  const record = await until(async () => {
    assert.ok(app.active(), 'Cetvia exited before showing setup: ' + app.failure());
    return readProbe(path.join(local, 'desktop/probe', probe + '.json'));
  }, 'Desktop window probe not recorded', 30_000);
  assert.equal(record.product, 'Cetvia'); assert.equal(record.version, version);
  assert.equal(record.packaged, true); assert.equal(record.processType, 'browser');
  assert.equal(record.windowTitle, 'Cetvia'); assert.equal(record.trayReady, true);
  assert.equal(record.pid, app.child.pid);
  assert.equal(path.relative(root, record.executable), 'Cetvia.exe');
  report.windowMs = Math.round(performance.now() - started); report.desktop = record;
  const visible = await until(async () => (await windowState(app.child.pid)).visible, 'Cetvia window not visible', 15_000);
  report.mainWindowVisible = visible;
  const star = await until(async () => readProbe(path.join(local, 'desktop/probe', probe + '.star.json')), 'Automatic star probe not recorded', 30_000);
  assert.equal(star.version, version); assert.equal(star.blankSetup, true);
  assert.equal(star.automaticallyStarted, true); assert.equal(star.ok, true); assert.equal(star.owned, true);
  const url = new URL(star.url);
  assert.equal(url.protocol, 'http:'); assert.equal(url.hostname, '127.0.0.1');
  assert.equal(url.pathname, '/starmap/galaxy');
  assert.ok(Number(url.port) >= 1024 && Number(url.port) <= 65535 && ![3334, 3335, 3336].includes(Number(url.port)));
  starUrl = url.href;
  const firstHealth = await health(starUrl);
  assert.equal(firstHealth?.status, 200); assert.equal(firstHealth?.product, 'CetviaStarmap');
  assert.equal(path.relative(path.join(local, 'memory.db'), firstHealth.dbPath), '');
  report.blankSetup = true; report.starAutomaticallyStarted = true; report.starOwned = true;
  report.starHttp200 = true; report.starUsesOwnMemory = true; report.starPort = Number(url.port);
  const catalogue = await fetch(new URL('/api/starmap/view?catalog=1&offset=0&limit=500', starUrl), { redirect: 'error', signal: AbortSignal.timeout(1800) });
  assert.equal(catalogue.status, 200);
  const view = await catalogue.json();
  assert.equal(view.ok, true); assert.deepEqual(view.memories, []);
  assert.equal(view.page.total, 0); assert.equal(view.page.nextOffset, null);
  assert.ok(view.page.revision);
  report.starCatalogue = true;
  const privateRoute = await fetch(new URL('/bridge/' + '0'.repeat(48) + '/api/starmap/view?catalog=1', starUrl), { redirect: 'error', signal: AbortSignal.timeout(1800) });
  assert.equal(privateRoute.status, 404);
  await privateRoute.body?.cancel();
  report.starPrivateNamespaceProtected = true;
  const close = await windowState(app.child.pid, true);
  assert.equal(close.closeRequested, true);
  await until(async () => !(await windowState(app.child.pid)).visible, 'Close did not hide to tray', 15_000);
  assert.ok(app.active(), 'Application exited on window close');
  assert.equal((await health(starUrl))?.status, 200, 'Star child stopped while hidden in tray');
  report.closeToTray = true;
  await relay([]);
  await until(async () => (await windowState(app.child.pid)).visible, 'Second launch did not reopen the same primary', 15_000);
  assert.ok(app.active());
  const afterReopen = await readProbe(path.join(local, 'desktop/probe', probe + '.json'));
  assert.equal(afterReopen.pid, record.pid);
  report.samePrimaryReopened = true;
  await relay(['--cetvia-desktop-probe-quit=' + probe]);
  const exit = await Promise.race([app.closed.then(code => ({ code })), delay(25_000, null, { ref: false })]);
  assert.ok(exit, 'Tray quit did not complete'); assert.equal(exit.code, 0, 'Primary exit failed');
  report.cleanShutdown = true;
  await until(async () => (await processes()).count === 0, 'Package left processes behind', 15_000);
  report.remainingPackageProcesses = 0;
  await until(async () => !(await portListening(Number(new URL(starUrl).port))), 'Star port still listens after quit', 8000);
  report.starPortReleased = true;
  assert.equal(await exists(path.join(local, 'onboarding.json')), null, 'Native smoke must not finish onboarding');
  report.status = 'passed';
} catch (error) {
  report.failure = error?.message || 'Native acceptance failed';
  process.exitCode = 1;
} finally {
  if (app?.active()) {
    try { await relay(['--cetvia-desktop-probe-quit=' + probe]); await Promise.race([app.closed, delay(8000, null, { ref: false })]); }
    catch { /* Only the app spawned by this probe can be terminated below. */ }
    if (app.active()) { app.child.kill(); await Promise.race([app.closed, delay(3000, null, { ref: false })]); }
  }
  report.elapsedMs = Math.round(performance.now() - started);
  if (app?.diagnostic()) {
    const diagnosticFile = reportFile.replace(/\.json$/, '-stderr.txt');
    await writeFile(diagnosticFile, app.diagnostic());
    report.diagnosticFile = diagnosticFile;
  }
  await writeFile(reportFile, JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ ...report, reportFile }));
}
