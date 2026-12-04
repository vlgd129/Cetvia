import { spawn } from 'node:child_process';
import { lstat, mkdir, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';

const HOST = '127.0.0.1';
const DSH_PACKAGE = '@deepseek-ai/dsh';
const DSH_VERSION = /^0\.2\.2(?:-rc\.\d+)?$/;
const ABORTED = Symbol('aborted');
const BASE_ENV = new Set([
  'COMMONPROGRAMFILES', 'COMSPEC', 'LANG', 'LOGNAME', 'NUMBER_OF_PROCESSORS',
  'OS', 'PATH', 'PATHEXT',
  'PROCESSOR_ARCHITECTURE', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'SYSTEMDRIVE', 'SYSTEMROOT', 'USER', 'USERNAME', 'WINDIR'
]);

function assertAbsolute(value, reason) {
  if (typeof value !== 'string' || !isAbsolute(value)) throw new Error(reason);
  return resolve(value);
}

function isInside(directory, file) {
  const child = relative(directory, file);
  return child !== '' && child !== '..' && !child.startsWith('..' + sep) && !isAbsolute(child);
}

async function verifyRuntime(nodePath, dshBin) {
  const node = assertAbsolute(nodePath, '需要提供 Node 运行程序的绝对路径。');
  const cli = assertAbsolute(dshBin, '需要提供 DeepSeek Harness CLI 的绝对路径。');
  try {
    if (!(await stat(node)).isFile()) throw new Error();
    const resolvedCli = await realpath(cli);
    const packageDirectory = dirname(dirname(resolvedCli));
    const manifest = JSON.parse(await readFile(join(packageDirectory, 'package.json'), 'utf8'));
    const declaredBin = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.dsh;
    if (manifest.name !== DSH_PACKAGE || typeof manifest.version !== 'string' ||
      !DSH_VERSION.test(manifest.version) || typeof declaredBin !== 'string' ||
      !isInside(packageDirectory, resolve(packageDirectory, declaredBin)) ||
      await realpath(resolve(packageDirectory, declaredBin)) !== resolvedCli ||
      !(await stat(resolvedCli)).isFile()) {
      throw new Error();
    }
    return { node, cli: resolvedCli, version: manifest.version };
  } catch {
    throw new Error('找不到兼容的 Node 与 DeepSeek Harness CLI 0.2.2 安装。');
  }
}

async function privateDirectory(directory) {
  await mkdir(directory, { recursive: true });
  const resolved = await realpath(directory);
  if (!(await lstat(directory)).isDirectory() || relative(directory, resolved) !== '') {
    throw new Error('Cetvia 的运行目录必须是本地独立目录。');
  }
  return resolved;
}

async function preparePrivatePaths(localDirectory, patchPath) {
  const location = assertAbsolute(localDirectory, '需要提供 Cetvia 的独立运行目录。');
  if (basename(location).toLowerCase() !== 'local') {
    throw new Error('Cetvia 的独立运行目录必须位于软件自己的 local 文件夹。');
  }
  const packageDirectory = dirname(location);
  if (relative(packageDirectory, await realpath(packageDirectory)) !== '') {
    throw new Error('Cetvia 的运行目录必须是本地独立目录。');
  }
  const local = await privateDirectory(location);
  const home = await privateDirectory(join(local, 'dsh-home'));
  const workspaceDirectory = await privateDirectory(join(local, 'dsh-workspace'));
  const agentsHome = await privateDirectory(join(local, 'agents-home'));
  const osHome = await privateDirectory(join(local, 'runtime-user'));
  const appDataRoot = await privateDirectory(join(osHome, 'AppData'));
  const appData = await privateDirectory(join(appDataRoot, 'Roaming'));
  const localAppData = await privateDirectory(join(appDataRoot, 'Local'));
  const temp = await privateDirectory(join(local, 'temp'));
  let patch;
  if (patchPath !== undefined) {
    patch = await realpath(assertAbsolute(patchPath, '需要提供 Cetvia 自带配置的绝对路径。'));
    if (!isInside(packageDirectory, patch) || !(await stat(patch)).isFile()) {
      throw new Error('Cetvia 只能加载自己的 DSH 配置文件。');
    }
  }
  return { home, workspaceDirectory, agentsHome, osHome, appData, localAppData, temp, patch };
}

function runtimeEnvironment({ home, agentsHome, osHome, appData, localAppData, temp }) {
  const env = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (BASE_ENV.has(key.toUpperCase())) env[key] = value;
  }
  const { root } = parse(osHome);
  return {
    ...env, DSH_HOME: home, AGENTS_HOME: agentsHome, HOME: osHome, USERPROFILE: osHome,
    HOMEDRIVE: root.slice(0, -1), HOMEPATH: sep + relative(root, osHome),
    APPDATA: appData, LOCALAPPDATA: localAppData, TEMP: temp, TMP: temp, TMPDIR: temp
  };
}

function findLaunchToken(line, origin) {
  const marker = 'dsh web: ';
  if (!line.startsWith(marker)) return null;
  try {
    const url = new URL(line.slice(marker.length));
    const tokens = url.searchParams.getAll('token');
    if (url.origin === origin && url.pathname === '/' && !url.username && !url.password &&
      !url.hash && tokens.length === 1 && /^[\w-]{32,128}$/.test(tokens[0])) {
      return tokens[0];
    }
  } catch {
    // A diagnostic may begin with the same marker.
  }
  return null;
}

function waitBounded(promise, timeoutMs) {
  let timer;
  return Promise.race([
    promise,
    new Promise(resolveTimeout => { timer = setTimeout(() => resolveTimeout(null), timeoutMs); })
  ]).finally(() => clearTimeout(timer));
}

function startupFailure(code, message) {
  return Object.assign(new Error(message), { code });
}

export async function startDshRuntime({
  dshBin, localDirectory, port, patchPath, nodePath = process.execPath,
  startupTimeoutMs = 60000, stopTimeoutMs = 6000, signal, spawnImpl = spawn
} = {}) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Cetvia 的 DSH 服务需要有效的本机端口。');
  }
  if (![startupTimeoutMs, stopTimeoutMs].every(ms => Number.isSafeInteger(ms) && ms > 0 && ms <= 180000)) {
    throw new Error('Cetvia 的 DSH 启停时间配置不正确。');
  }
  const { node, cli, version } = await verifyRuntime(nodePath, dshBin);
  const paths = await preparePrivatePaths(localDirectory, patchPath);
  signal?.throwIfAborted();
  const args = [cli, '--profile', 'web'];
  if (paths.patch) args.push('--patch', paths.patch);
  args.push('--no-open', '--host', HOST, '--port', String(port));
  const origin = `http://${HOST}:${port}`;

  const child = spawnImpl(node, args, {
    cwd: paths.workspaceDirectory,
    env: runtimeEnvironment(paths),
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
    shell: false
  });
  let ended = false;
  const exited = new Promise(resolveExit => {
    child.once('close', (code, signal) => {
      ended = true;
      resolveExit({ code, signal });
    });
    child.on('error', () => {});
  });
  let stopping;
  function close() {
    stopping ??= (async () => {
      if (ended) return exited;
      child.kill('SIGTERM');
      const stopped = await waitBounded(exited, stopTimeoutMs);
      if (stopped) return stopped;
      child.kill('SIGKILL');
      const killed = await waitBounded(exited, 2000);
      if (killed) return killed;
      throw new Error('Cetvia 的 DSH 进程未能正常停止。');
    })();
    return stopping;
  }

  let portConflict = false;
  child.stderr.on('data', chunk => {
    if (/EADDRINUSE/.test(String(chunk))) portConflict = true;
  });
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const announced = new Promise(resolveToken => {
    lines.on('line', line => {
      const token = findLaunchToken(line, origin);
      if (token) resolveToken(token);
    });
  });
  let onAbort;
  const cancelled = new Promise(resolveCancellation => {
    onAbort = () => resolveCancellation(ABORTED);
    signal?.addEventListener('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
  });
  let launchToken;
  try {
    launchToken = await waitBounded(Promise.race([announced, exited.then(() => ''), cancelled]), startupTimeoutMs);
    if (launchToken === ABORTED || signal?.aborted) {
      await close();
      signal.throwIfAborted();
    }
    if (!launchToken) {
      await close();
      if (portConflict) throw startupFailure('DSH_RUNTIME_PORT_IN_USE', 'Cetvia 的 DSH 端口已被其他程序使用。');
      if (launchToken === null) throw startupFailure('DSH_RUNTIME_START_TIMEOUT', '等待 Cetvia 的 DSH 服务启动超时。');
      throw startupFailure('DSH_RUNTIME_WORKER_EXITED', 'Cetvia 的 DSH 服务启动失败。');
    }
  } finally {
    signal?.removeEventListener('abort', onAbort);
    lines.close();
    child.stdout.resume();
  }

  const runtime = { origin, version, workspaceDirectory: paths.workspaceDirectory, close, exited };
  const loginUrl = new URL(origin);
  loginUrl.searchParams.set('token', launchToken);
  Object.defineProperties(runtime, {
    launchToken: { value: launchToken },
    loginUrl: { value: loginUrl.href }
  });
  return runtime;
}
