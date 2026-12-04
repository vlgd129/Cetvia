import { execFile, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const limits = { help: 15000, window: 15000, trayTransition: 15000, loginTarget: 120000, login: 180000, shutdown: 35000 };
const loginOrigin = 'http://127.0.0.1:3334';
const root = path.resolve(process.argv[2] ?? path.dirname(fileURLToPath(import.meta.url)));
const exe = path.join(root, 'Cetvia.exe');
const asar = path.join(root, 'resources', 'app.asar');
const local = path.join(root, 'local');

class CheckFailure extends Error {}

function check(passed, code) {
  if (!passed) throw new CheckFailure(code);
}

function samePath(first, second) {
  return typeof first === 'string' && path.isAbsolute(first) && path.normalize(first).toLowerCase() === second.toLowerCase();
}

async function stat(file) {
  try { return await lstat(file); }
  catch (error) { if (error.code === 'ENOENT') return undefined; throw error; }
}

async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

// Only fixed Windows API queries execute in PowerShell. The release requires no PowerShell script policy changes.
const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
async function runWindowsQuery(script, variables = {}, timeout = 5500) {
  const nativeModules = "$ErrorActionPreference='Stop'\n$env:PSModulePath=Join-Path $PSHOME 'Modules'\n";
  const encoded = Buffer.from(nativeModules + script, 'utf16le').toString('base64');
  const result = await execute(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    windowsHide: true, timeout, env: { ...process.env, ...variables },
  });
  return JSON.parse(result.stdout);
}

function scanIsolation() {
  return runWindowsQuery(
    '$prefix=$env:CETVIA_VERIFY_ROOT.TrimEnd(' + "'\\'" + ')+ ' + "'\\'" + '\n' +
    '$processes=@(Get-CimInstance Win32_Process -Property ExecutablePath,ProcessId | Where-Object {\n' +
    '  $_.ProcessId -ne [int]$env:CETVIA_VERIFY_PID -and $_.ExecutablePath -and\n' +
    '  $_.ExecutablePath.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase) })\n' +
    '$network=[Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()\n' +
    '$occupied=@($network.GetActiveTcpListeners() | Where-Object { $_.Port -in @(3334,3335) } | Select-Object -ExpandProperty Port -Unique)\n' +
    '[pscustomobject]@{processes=$processes.Count; portsFree=($occupied.Count -eq 0); listeningPorts=$occupied} | ConvertTo-Json -Compress',
    { CETVIA_VERIFY_ROOT: root, CETVIA_VERIFY_PID: String(process.pid) },
  );
}

function readSignature(certificate) {
  return runWindowsQuery(
    '$public=[Security.Cryptography.X509Certificates.X509Certificate2]::new($env:CETVIA_VERIFY_CERT)\n' +
    'try {\n' +
    '  $signature=Get-AuthenticodeSignature -LiteralPath $env:CETVIA_VERIFY_EXE\n' +
    '  $matches=$null -ne $signature.SignerCertificate -and $signature.SignerCertificate.Thumbprint -eq $public.Thumbprint\n' +
    '  [pscustomobject]@{status=[string]$signature.Status; certificateMatches=$matches} | ConvertTo-Json -Compress\n' +
    '} finally { $public.Dispose() }',
    { CETVIA_VERIFY_CERT: certificate, CETVIA_VERIFY_EXE: exe }, 10000,
  );
}

function queryWindow(child, close = false) {
  return runWindowsQuery(
    '$p=Get-Process -Id ([int]$env:CETVIA_VERIFY_PID) -ErrorAction SilentlyContinue\n' +
    '$matches=$null -ne $p -and $p.Path -eq $env:CETVIA_VERIFY_EXE\n' +
    '$visible=$matches -and $p.MainWindowHandle -ne [IntPtr]::Zero\n' +
    (close ? '[bool]($visible -and $p.CloseMainWindow()) | ConvertTo-Json -Compress'
      : '[bool]$visible | ConvertTo-Json -Compress'),
    { CETVIA_VERIFY_PID: String(child.pid), CETVIA_VERIFY_EXE: exe },
  );
}

const appEnv = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !/^(CETVIA_|NODE_OPTIONS$|NODE_PATH$|ELECTRON_RUN_AS_NODE$)/i.test(key)));

function launch(args, captureOutput = false, requestNodeMode = false) {
  const child = spawn(exe, args, {
    cwd: root, env: requestNodeMode ? { ...appEnv, ELECTRON_RUN_AS_NODE: '1' } : appEnv,
    windowsHide: captureOutput, stdio: captureOutput ? ['ignore', 'pipe', 'pipe'] : 'ignore',
  });
  const captured = [child.stdout, child.stderr].filter(Boolean).map(stream => {
    let output = '';
    stream.setEncoding('utf8').on('data', chunk => {
      if (output.length < 16384) output = (output + chunk).slice(0, 16384);
    });
    return () => output;
  });
  let failedToStart = false;
  child.on('error', () => { failedToStart = true; });
  const closed = new Promise(resolve => child.once('close', code => {
    resolve({ code, output: captured.map(read => read()).join('\n') });
  }));
  return { child, closed, isRunning: () => !failedToStart && child.exitCode === null && child.signalCode === null };
}

async function finishWithin(run, timeout) {
  return Promise.race([run.closed, wait(timeout, null, { ref: false })]);
}

function windowsFailureCode(code) {
  return Number.isInteger(code) && (code >>> 0) >= 0x80000000
    ? '0x' + (code >>> 0).toString(16).toUpperCase()
    : null;
}

async function signalExistingInstance(args, failure) {
  const run = launch(args);
  try {
    const result = await finishWithin(run, limits.trayTransition);
    check(result?.code === 0, failure);
  } finally {
    if (run.isRunning()) {
      run.child.kill();
      await finishWithin(run, 5000);
    }
  }
}

async function waitForWindow(run, visible, failure) {
  const deadline = performance.now() + limits.trayTransition;
  do {
    check(run.isRunning(), 'PRIMARY_EXITED_DURING_TRAY_TRANSITION');
    const current = await queryWindow(run.child);
    check(run.isRunning(), 'PRIMARY_EXITED_DURING_TRAY_TRANSITION');
    if (current === visible) return;
    await wait(150);
  } while (performance.now() < deadline);
  check(false, failure);
}

async function closeToTray(run) {
  check(await queryWindow(run.child, true), 'WINDOW_CLOSE_REQUEST_FAILED');
  await waitForWindow(run, false, 'WINDOW_DID_NOT_HIDE_TO_TRAY');
  const state = await scanIsolation();
  check(run.isRunning(), 'PRIMARY_EXITED_ON_WINDOW_CLOSE');
  check(state.listeningPorts.includes(3334) && state.listeningPorts.includes(3335), 'RUNTIME_STOPPED_ON_WINDOW_CLOSE');
}

async function readDesktopHelp(requestNodeMode = false) {
  const run = launch(['--help'], true, requestNodeMode);
  try {
    const result = await finishWithin(run, limits.help);
    check(result, 'HELP_TIMED_OUT');
    return result;
  } finally {
    if (run.isRunning()) {
      run.child.kill();
      await finishWithin(run, 5000);
    }
  }
}

async function loginHttpStatus(receipt, timeout) {
  try {
    let address = new URL((await readFile(receipt, 'utf8')).trim());
    if (address.origin !== loginOrigin || address.pathname !== '/' || address.username || address.password ||
      !/^\?(?:token|access_token)=[\w-]{32,128}$/.test(address.search)) return null;
    const cookies = new Map();
    const signal = AbortSignal.timeout(timeout);
    for (let attempt = 0; attempt < 3; attempt++) {
      const cookie = [...cookies.values()].join('; ');
      const response = await fetch(address, { redirect: 'manual', signal, headers: cookie ? { cookie } : {} });
      await response.body?.cancel();
      if (![301, 302, 303, 307, 308].includes(response.status)) return response.status;
      for (const header of response.headers.getSetCookie()) {
        const pair = header.split(';', 1)[0];
        const name = pair.split('=', 1)[0];
        if (name && pair.includes('=')) cookies.set(name, pair);
      }
      const location = response.headers.get('location');
      if (!location) return null;
      address = new URL(location, address);
      if (address.origin !== loginOrigin || address.username || address.password) return null;
    }
  } catch {
    // The receipt and HTTP exceptions can contain credentials.
  }
  return null;
}

const report = {
  status: 'failed', stage: 'preflight', version: null, manifestDigestsMatch: false, signatureStatus: null,
  publisherCertificateMatches: false, helpExitCode: null, helpWindowsFailure: null, nodeUsage: null, runAsNodeBlocked: false,
  electron: null, processType: null, packaged: false, appAsarLoaded: false,
  mainWindowVisible: false, windowMs: null, windowWithin15s: false, trayRegistered: null,
  loginHttpStatus: null, loginMs: null, loginWithin120s: false, appExitCode: null, appWindowsFailure: null, cleanShutdown: false,
  closeToTray: false, runtimePortsPreserved: false, samePrimaryReopened: false, trayQuitCallbackVerified: false,
  remainingPackageProcesses: null, portsReleased: false, explorerDoubleClick: 'manual',
  trayMenuExit: 'manual', firstLaunchUnlock: 'manual', aboutSignature: 'manual', failure: null,
};
let desktop;
let nonce;
let cleanPreflight = false;
try {
  check(process.platform === 'win32' && process.argv.length <= 3, 'WINDOWS_PACKAGE_REQUIRED');
  const manifestPath = path.join(root, 'manifest.json');
  const expectedFiles = [exe, asar, manifestPath];
  const fileStats = await Promise.all(expectedFiles.map(stat));
  check(fileStats.every(file => file?.isFile()), 'PACKAGE_LAYOUT');
  check(!(await stat(local)), 'FRESH_PACKAGE_REQUIRED');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  check(manifest.product === 'Cetvia' && /^\d+\.\d+\.\d+$/.test(manifest.productVersion) && Array.isArray(manifest.files), 'PACKAGE_IDENTITY');
  report.version = manifest.productVersion;
  const certificate = path.join(root, 'Cetvia-' + report.version + '-test-publisher.cer');
  check((await stat(certificate))?.isFile(), 'PUBLISHER_CERTIFICATE_MISSING');

  const entries = [[exe, 'Cetvia.exe'], [asar, 'resources/app.asar']];
  const digests = await Promise.all(entries.map(async ([file, relative]) => {
    const expected = manifest.files.find(entry => entry.path === relative)?.sha256;
    return /^[a-f0-9]{64}$/.test(expected) && await sha256(file) === expected;
  }));
  report.manifestDigestsMatch = digests.every(Boolean);
  check(report.manifestDigestsMatch, 'DESKTOP_FILE_DIGEST_MISMATCH');
  const signature = await readSignature(certificate);
  report.signatureStatus = signature.status;
  report.publisherCertificateMatches = signature.certificateMatches;
  check(report.publisherCertificateMatches && ['Valid', 'NotTrusted', 'UnknownError'].includes(report.signatureStatus), 'AUTHENTICODE_MISMATCH');

  const state = await scanIsolation();
  check(state.processes === 0, 'PACKAGE_ALREADY_RUNNING');
  check(state.portsFree, 'PORT_3334_OR_3335_IN_USE');
  cleanPreflight = true;

  report.stage = 'help';
  const help = await readDesktopHelp();
  report.helpExitCode = help.code;
  report.helpWindowsFailure = windowsFailureCode(help.code);
  const nodeUsage = /^\s*Usage:\s*node\b/im;
  const hasDesktopHelp = result => result.code === 0 && /^\s*Cetvia\b/im.test(result.output) &&
    result.output.includes('--cetvia-desktop-probe') && !nodeUsage.test(result.output);
  report.nodeUsage = nodeUsage.test(help.output);
  check(hasDesktopHelp(help), 'DESKTOP_HELP_NOT_LOADED');
  report.stage = 'runAsNode';
  report.runAsNodeBlocked = hasDesktopHelp(await readDesktopHelp(true));
  check(report.runAsNodeBlocked, 'RUN_AS_NODE_STILL_ENABLED');
  check(!(await stat(local)), 'HELP_STARTED_RUNTIME');

  report.stage = 'window';
  nonce = randomUUID();
  const evidence = path.join(local, 'desktop', 'probe', nonce + '.json');
  const started = performance.now();
  const elapsed = () => Math.round(performance.now() - started);
  desktop = launch(['--cetvia-desktop-probe=' + nonce]);
  while (elapsed() < limits.window) {
    check(desktop.isRunning(), 'DESKTOP_EXITED_BEFORE_WINDOW');
    if ((await stat(evidence))?.isFile()) {
      const readyMs = elapsed();
      if (await queryWindow(desktop.child)) { report.windowMs = readyMs; break; }
    }
    await wait(100);
  }
  report.windowWithin15s = report.windowMs !== null && report.windowMs <= limits.window;
  check(report.windowWithin15s, 'WINDOW_NOT_READY_WITHIN_15S');
  const proof = JSON.parse(await readFile(evidence, 'utf8'));
  report.electron = /^\d+\.\d+\.\d+$/.test(proof.electron) ? proof.electron : null;
  report.processType = proof.processType === 'browser' ? 'browser' : null;
  report.packaged = proof.packaged === true;
  report.appAsarLoaded = samePath(proof.appPath, asar);
  report.mainWindowVisible = true;
  report.trayRegistered = typeof proof.trayReady === 'boolean' ? proof.trayReady : null;
  check(proof.product === 'Cetvia' && proof.version === report.version && /^\d+\.\d+\.\d+$/.test(report.electron) &&
    report.processType === 'browser' && report.packaged && report.appAsarLoaded &&
    samePath(proof.executable, exe) && proof.pid === desktop.child.pid, 'DESKTOP_MAIN_PROCESS_MISMATCH');

  report.stage = 'login';
  const receipt = path.join(local, 'dsh-url.txt');
  while (elapsed() < limits.login) {
    check(desktop.isRunning(), 'DESKTOP_EXITED_BEFORE_LOGIN');
    const remaining = limits.login - elapsed();
    if (remaining > 0 && (await stat(receipt))?.isFile()) {
      report.loginHttpStatus = await loginHttpStatus(receipt, Math.min(1500, remaining));
      if (report.loginHttpStatus === 200) { report.loginMs = elapsed(); break; }
    }
    await wait(250);
  }
  check(report.loginHttpStatus === 200, 'LOGIN_NOT_READY_WITHIN_180S');
  report.loginWithin120s = report.loginMs <= limits.loginTarget;
  check(report.loginWithin120s, 'LOGIN_OVER_120S_TARGET');
  check(report.trayRegistered === true, 'TRAY_REGISTRATION_FAILED');

  report.stage = 'closeToTray';
  await closeToTray(desktop);
  report.closeToTray = true;
  report.runtimePortsPreserved = true;

  report.stage = 'reopenFromTray';
  await signalExistingInstance([], 'REOPEN_DUPLICATE_DID_NOT_EXIT');
  await waitForWindow(desktop, true, 'ORIGINAL_WINDOW_DID_NOT_REOPEN');
  report.samePrimaryReopened = true;
  await closeToTray(desktop);

  report.stage = 'shutdown';
} catch (error) {
  report.failure = error instanceof CheckFailure ? error.message : 'UNEXPECTED_' + (error.code ?? error.name ?? 'ERROR');
} finally {
  if (desktop) {
    try {
      check(desktop.isRunning(), 'PRIMARY_EXITED_BEFORE_TRAY_QUIT');
      await signalExistingInstance(['--cetvia-desktop-probe-quit=' + nonce], 'TRAY_QUIT_DUPLICATE_DID_NOT_EXIT');
      const closed = await finishWithin(desktop, limits.shutdown);
      report.cleanShutdown = closed?.code === 0;
      report.trayQuitCallbackVerified = report.cleanShutdown;
      check(report.cleanShutdown, 'TRAY_QUIT_DID_NOT_STOP_PRIMARY');
    } catch (error) {
      report.failure ??= error instanceof CheckFailure ? error.message : 'SHUTDOWN_ERROR';
    } finally {
      if (desktop.isRunning()) desktop.child.kill();
      const closed = await finishWithin(desktop, 5000);
      report.appExitCode = closed?.code ?? null;
      report.appWindowsFailure = windowsFailureCode(report.appExitCode);
    }
  }
  if (cleanPreflight) {
    try {
      const deadline = performance.now() + 8000;
      do {
        const state = await scanIsolation();
        report.portsReleased = state.portsFree;
        report.remainingPackageProcesses = state.processes;
        if (state.portsFree && state.processes === 0) break;
        await wait(150);
      } while (performance.now() < deadline);
      if (!report.cleanShutdown || !report.portsReleased || report.remainingPackageProcesses !== 0) {
        report.failure ??= 'CLEAN_SHUTDOWN_FAILED';
      }
    } catch {
      report.failure ??= 'CLEANUP_CHECK_FAILED';
    }
  }
}

if (!report.failure) {
  report.status = 'passed';
  report.stage = 'complete';
}
console.log(JSON.stringify(report));
process.exitCode = report.failure ? 1 : 0;
