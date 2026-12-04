import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const version = '0.6.0-rc.10';
const nodeVersion = '24.21.0';
const wsVersion = '8.23.0';
const entryLimit = 2048;
const fileLimit = 256 * 1024 * 1024;
const runtime = path.join(root, 'runtime', 'node.exe');
const sha256Pattern = /^[a-f0-9]{64}$/i;
const windowsDevice = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const requiredFiles = [
  'runtime/node.exe', 'tools/verify.mjs', 'framework/package.json',
  'framework/scripts/start-qq-read-http.mjs', 'framework/node_modules/ws/package.json',
  'framework/node_modules/ws/index.js', 'framework/node_modules/ws/wrapper.mjs'
];

class VerificationError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function check(value, code) {
  if (!value) throw new VerificationError(code);
}

function safePath(relative) {
  return typeof relative === 'string' && relative.length <= 512 && relative.split('/').every(part =>
    part && !/[\x00-\x1f<>:"\\|?*]/.test(part) && !/[. ]$/.test(part) && !windowsDevice.test(part));
}

function samePath(a, b) {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function plainStat(file) {
  const stat = lstatSync(file);
  check(!stat.isSymbolicLink() && samePath(realpathSync.native(file), file), 'IMMUTABLE_LINK_REFUSED');
  if (!stat.isDirectory()) check(stat.isFile() && stat.nlink === 1, 'IMMUTABLE_FILE_TYPE_INVALID');
  return stat;
}

function readJson(file, code, maxBytes = 2 * 1024 * 1024) {
  try {
    const stat = plainStat(file);
    check(stat.isFile() && stat.size <= maxBytes, code);
    return JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    throw new VerificationError(code);
  }
}

async function digest(file, expectedSize) {
  const handle = await open(file, 'r');
  try {
    const stat = await handle.stat();
    check(stat.isFile() && stat.nlink === 1, 'IMMUTABLE_FILE_TYPE_INVALID');
    check(stat.size === expectedSize, 'IMMUTABLE_HASH_MISMATCH');

    const hash = createHash('sha256');
    let size = 0;
    for await (const chunk of handle.createReadStream({ autoClose: false })) {
      size += chunk.length;
      check(size <= expectedSize, 'IMMUTABLE_FILE_CHANGED');
      hash.update(chunk);
    }
    const after = await handle.stat();
    check(size === expectedSize && after.size === stat.size && after.mtimeMs === stat.mtimeMs,
      'IMMUTABLE_FILE_CHANGED');
    return hash.digest('hex');
  } finally {
    await handle.close();
  }
}

function listImmutableFiles(limit) {
  const files = [];
  let count = 0;

  function visit(directory, prefix = '') {
    for (const name of readdirSync(directory)) {
      if (!prefix && (name === 'local' || name === 'manifest.json')) continue;
      const relative = prefix + name;
      check(++count <= limit && safePath(relative), 'IMMUTABLE_PATH_INVALID');
      const absolute = path.join(directory, name);
      const stat = plainStat(absolute);
      if (stat.isDirectory()) visit(absolute, relative + '/');
      else files.push(relative);
    }
  }

  visit(root);
  return files;
}

async function verifyManifest() {
  check(plainStat(root).isDirectory(), 'PACKAGE_ROOT_INVALID');
  const manifest = readJson(path.join(root, 'manifest.json'), 'MANIFEST_INVALID');
  const desktop = manifest?.desktop;
  const limit = desktop?.electron === '45.5.0' ? 160_000 : entryLimit;
  check(manifest?.format === 1 && manifest.version === version && Array.isArray(manifest.files) &&
    manifest.files.length > 0 && manifest.files.length <= entryLimit, 'MANIFEST_INVALID');
  let expandedFiles = [];
  if (desktop !== undefined) {
    check(desktop?.electron === '45.5.0' && desktop.catalogue === 'runtime/dsh-files.json', 'MANIFEST_INVALID');
    const catalogue = readJson(path.join(root, desktop.catalogue), 'MANIFEST_INVALID', 40 * 1024 * 1024);
    check(catalogue?.format === 1 && Array.isArray(catalogue.files) && catalogue.files.length > 0 &&
      manifest.files.length + catalogue.files.length <= limit && catalogue.files.every(file =>
        /^runtime\/dsh-runtime-[a-f0-9]{16}\//.test(file?.path ?? '')), 'MANIFEST_INVALID');
    expandedFiles = catalogue.files;
  }

  const byPath = new Map();
  for (const item of [...manifest.files, ...expandedFiles]) {
    check(safePath(item?.path), 'MANIFEST_PATH_INVALID');
    const key = item.path.toLowerCase();
    check(key !== 'manifest.json' && key !== 'local' && !key.startsWith('local/'), 'MANIFEST_PATH_INVALID');
    const limit = item.path === 'runtime/dsh-win-x64.tar.gz' ? 1024 * 1024 * 1024 : fileLimit;
    check(Number.isSafeInteger(item.size) && item.size >= 0 && item.size <= limit &&
      typeof item.sha256 === 'string' && sha256Pattern.test(item.sha256), 'MANIFEST_ENTRY_INVALID');
    check(!byPath.has(key), 'MANIFEST_PATH_COLLISION');
    byPath.set(key, item);
  }

  const files = listImmutableFiles(limit);
  const required = new Set(files);
  check(files.length === byPath.size && required.size === files.length &&
    requiredFiles.every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
  if (manifest.product !== undefined) {
    const usesExistingBridge = /^0\.(?:1\.[6-8]|2\.[0-6])$/.test(manifest.productVersion);
    check(manifest.product === 'Cetvia' && /^0\.(?:1\.[0-8]|2\.[0-6])$/.test(manifest.productVersion) &&
      ['Cetvia.cmd', 'runtime/dsh-layer.json',
        'tools/integrated/worker.mjs', 'tools/integrated/dsh.mjs'].every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
    if (/^0\.2\.[2-6]$/.test(manifest.productVersion)) {
      check(files.every(file => !/^bridge-update(?:\/|$)/i.test(file)), 'LEGACY_BRIDGE_PATCH_NOT_DISTRIBUTABLE');
    }
    if (usesExistingBridge) {
      check(['cetvia-existing-bridge.example.json', 'tools/integrated/existing-bridge.mjs',
        'tools/integrated/test-cetvia-existing-bridge.mjs'].every(file => required.has(file)) &&
        ['Set-CetviaIdentity.cmd', 'tools/integrated/identity-config.mjs', 'tools/integrated/identity.mjs']
          .every(file => !required.has(file)), 'MANIFEST_COVERAGE_INVALID');
    } else check(required.has('Set-CetviaIdentity.cmd'), 'MANIFEST_COVERAGE_INVALID');
    if (manifest.productVersion !== '0.1.0') check(required.has('Login-DeepSeek.cmd') &&
      required.has('tools/integrated/login-receipt.mjs'), 'MANIFEST_COVERAGE_INVALID');
    if (manifest.productVersion === '0.1.5') {
      check(required.has('tools/integrated/test-cetvia-identity.mjs'), 'MANIFEST_COVERAGE_INVALID');
    }
    if (manifest.desktop !== undefined) {
      check(/^0\.(?:1\.[2-8]|2\.[0-6])$/.test(manifest.productVersion) && manifest.desktop?.electron === '45.5.0' &&
        ['Cetvia.exe', 'resources/app.asar', 'resources/cetvia.ico'].every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      if (/^0\.2\.[0-6]$/.test(manifest.productVersion)) {
        check(['cetviabridge/cetviabridge.mjs', 'NOTICE.md', 'QQ-连接和-cetviabridge.md']
          .every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      }
      if (/^0\.2\.[1-6]$/.test(manifest.productVersion)) {
        check(['cetviabridge/qq-actions.mjs', 'cetviabridge/qq-local-state.mjs', 'cetviabridge/media-library.mjs',
          'cetviabridge/local-tools.mjs', 'tools/chat/public/avatar-default.png', 'scripts/test-cetvia-021.mjs']
          .every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      }
      if (manifest.productVersion === '0.2.2') {
        check(['scripts/test-cetvia-022.mjs', 'electron/cetvia-external-send.cjs',
          'tests/cetvia-external-send.test.cjs', 'Cetvia-0.2.2 验收与复跑.md']
          .every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      }
      if (/^0\.2\.[3-6]$/.test(manifest.productVersion)) {
        check(['tools/chat/stickers.mjs', 'tools/chat/sticker-delivery.mjs', 'tools/chat/public/stickers.js',
          'tools/chat/stickers.test.mjs', 'tools/chat/sticker-delivery.test.mjs', 'scripts/test-cetvia-023.mjs',
          'Cetvia-0.2.3 验收与复跑.md', 'snowluma/README.md'].every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      }
      if (/^0\.2\.[4-6]$/.test(manifest.productVersion)) {
        check(['electron/cetvia-console-access.cjs', 'tests/cetvia-console-access.test.cjs',
          'scripts/test-cetvia-024.mjs', 'tools/chat/dialogue.test.mjs',
          'Cetvia-0.2.4 验收与复跑.md'].every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      }
      if (/^0\.2\.[56]$/.test(manifest.productVersion)) {
        check(['scripts/test-cetvia-025.mjs', 'tests/cetvia-chat-window.test.cjs',
          'electron/cetvia-chat-window.cjs', 'electron/cetvia-launcher.cjs',
          'tools/chat/tail.test.mjs', 'tools/chat/server.test.mjs', 'tools/chat/public.test.mjs',
          'tools/integrated/existing-bridge.test.mjs', 'scripts/verify-cetvia-navigation.mjs',
          'scripts/verify-cetvia-chat-resume.mjs', 'verification-ui/dist/index.html', 'Cetvia-0.2.5 验收与复跑.md']
          .every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      }
      if (manifest.productVersion === '0.2.6') {
        check(['scripts/test-cetvia-026.mjs', 'scripts/verify-cetvia-chat-026.mjs', 'scripts/verify-cetvia-local-026.mjs',
          'electron/cetvia-workspace.cjs', 'electron/cetvia-local-paths.cjs', 'tests/cetvia-workspace.test.cjs',
          'electron/cetvia-starmap-manager.cjs', 'tests/cetvia-starmap-manager.test.cjs',
          'cetviabridge/starmap/starmap.js', 'cetviabridge/starmap/starmap-page.js',
          'cetviabridge/starmap/starmap-star-page.js', 'cetviabridge/starmap/starmap-galaxy-page.js',
          'cetviabridge/starmap/starmap-cluster-page.js', 'cetviabridge/starmap/embed.js',
          'cetviabridge/starmap/starmap-serve.mjs', 'cetviabridge/starmap/starmap-memory.mjs',
          'cetviabridge/starmap/starmap-serve.test.mjs', 'Cetvia-0.2.6 验收与复跑.md']
          .every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      }
      if (manifest.productVersion !== '0.1.2') {
        check(manifest.desktop.builder === 'electron-builder@26.18.0' &&
          ['test-cetvia-desktop.mjs', 'Cetvia-' + manifest.productVersion + '-test-publisher.cer'].every(file => required.has(file)), 'MANIFEST_COVERAGE_INVALID');
      }
    }
    const layer = readJson(path.join(root, 'runtime', 'dsh-layer.json'), 'MANIFEST_INVALID');
    check(layer.version === '0.2.2-rc.5' && sha256Pattern.test(layer.sha256 ?? ''), 'MANIFEST_COVERAGE_INVALID');
    if (layer.layout === 'expanded') {
      const runtime = 'runtime/dsh-runtime-' + layer.sha256.slice(0, 16);
      check(manifest.desktop && required.has(manifest.desktop.catalogue) && !required.has('runtime/dsh-win-x64.tar.gz') &&
        required.has(runtime + '/node_modules/@deepseek-ai/dsh/lib/bin.js') &&
        required.has(runtime + '/.cetvia-layer-sha256') &&
        byPath.get(runtime + '/.cetvia-layer-sha256')?.sha256 === createHash('sha256').update(layer.sha256).digest('hex'),
      'MANIFEST_COVERAGE_INVALID');
    } else {
      check(layer.layout === undefined && layer.sha256 === byPath.get('runtime/dsh-win-x64.tar.gz')?.sha256,
        'MANIFEST_COVERAGE_INVALID');
    }
  }

  for (let offset = 0; offset < files.length; offset += 24) {
    await Promise.all(files.slice(offset, offset + 24).map(async file => {
      const item = byPath.get(file.toLowerCase());
      check(item?.path === file, 'MANIFEST_COVERAGE_INVALID');
      byPath.delete(file.toLowerCase());
      check(await digest(path.join(root, ...file.split('/')), item.size) === item.sha256.toLowerCase(),
        'IMMUTABLE_HASH_MISMATCH');
    }));
  }
  check(byPath.size === 0, 'MANIFEST_COVERAGE_INVALID');
  return { verifiedFiles: files.length, ...(manifest.product ? { product: manifest.product, productVersion: manifest.productVersion } : {}) };
}

function verifyVersions() {
  check(samePath(process.execPath, runtime) && process.platform === 'win32' &&
    process.arch === 'x64' && process.versions.node === nodeVersion, 'BUNDLED_RUNTIME_REQUIRED');
  const framework = readJson(path.join(root, 'framework', 'package.json'), 'FRAMEWORK_PACKAGE_INVALID');
  check(framework.name === 'whale-framework' && framework.version === version && framework.dependencies?.ws === wsVersion,
    'FRAMEWORK_VERSION_MISMATCH');
  const ws = readJson(path.join(root, 'framework', 'node_modules', 'ws', 'package.json'), 'WS_PACKAGE_INVALID');
  check(ws.name === 'ws' && ws.version === wsVersion, 'WS_VERSION_MISMATCH');
  return { platform: process.platform, arch: process.arch, version: process.versions.node };
}

function watchGateway(child) {
  let output = '';
  let finished = false;
  const announcement = new Promise(resolve => {
    child.stdout.setEncoding('utf8').on('data', chunk => {
      if (finished) return;
      output += chunk;
      const lineEnd = output.indexOf('\n');
      if (lineEnd === -1 && output.length <= 8192) return;
      finished = true;
      try { resolve(lineEnd < 0 ? null : JSON.parse(output.slice(0, lineEnd))); }
      catch { resolve(null); }
    });
    child.once('error', () => resolve(null));
    child.once('close', () => resolve(null));
  });
  const closed = new Promise(resolve => child.once('close', () => resolve(true)));
  child.stderr.resume();
  return { announcement, closed };
}

async function fetchJson(url, route, options) {
  const response = await fetch(new URL(route, url), { ...options, redirect: 'error', signal: AbortSignal.timeout(1500) });
  return { status: response.status, body: await response.json() };
}

async function waitUntilVerified(url, headers) {
  const until = Date.now() + 5000;
  do {
    const health = await fetchJson(url, '/healthz', { headers });
    if (health.status === 200 && health.body.data?.upstreamConnected === true &&
        health.body.data.upstreamVerified === true && health.body.data.sendingConfigured !== true) return;
    await delay(50);
  } while (Date.now() < until);
  throw new VerificationError('SMOKE_IDENTITY_UNVERIFIED');
}

async function verifyGateway() {
  const moduleUrl = pathToFileURL(path.join(root, 'framework', 'node_modules', 'ws', 'wrapper.mjs'));
  const { WebSocketServer } = await import(moduleUrl.href);
  const actions = [];
  const upstreamToken = 'synthetic-upstream-token';
  const httpToken = 'synthetic-http-access-token';
  const account = '9000';
  const fake = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: 16 * 1024,
    verifyClient: ({ req }) => {
      const request = new URL(req.url, 'http://127.0.0.1');
      return request.pathname === '/onebot' && request.searchParams.get('access_token') === upstreamToken;
    }
  });
  let child, status;
  try {
    await once(fake, 'listening', { signal: AbortSignal.timeout(3000) });
    fake.on('connection', socket => {
      socket.on('error', () => {});
      socket.on('message', payload => {
        let packet;
        try { packet = JSON.parse(payload.toString()); } catch { socket.terminate(); return; }
        const { action, echo } = packet;
        actions.push(action);
        const replies = {
          get_version_info: { app_name: 'fixture', protocol_version: '11' },
          get_login_info: { user_id: Number(account) },
          get_friend_list: []
        };
        if (!Object.hasOwn(replies, action)) {
          socket.send(JSON.stringify({ status: 'failed', retcode: 1, data: null, echo }));
          return;
        }
        socket.send(JSON.stringify({ status: 'ok', retcode: 0, data: replies[action], echo }));
      });
    });
    child = spawn(runtime, [path.join(root, 'framework', 'scripts', 'start-qq-read-http.mjs')], {
      cwd: path.join(root, 'framework'), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
      env: { WHALE_ONEBOT_WS_URL: 'ws://127.0.0.1:' + fake.address().port + '/onebot',
        WHALE_ONEBOT_WS_TOKEN: upstreamToken, WHALE_ONEBOT_SELF_ID: account,
        WHALE_ONEBOT_EXPECT_APP: 'fixture', WHALE_ONEBOT_PROVIDER: 'fixture',
        WHALE_QQ_HTTP_TOKEN: httpToken, WHALE_QQ_HTTP_PORT: '0' }
    });
    status = watchGateway(child);
    const announcement = await Promise.race([status.announcement, delay(8000, null, { ref: false })]);
    check(['ready', 'listening'].includes(announcement?.status) && announcement.sendingConfigured === false &&
      /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(announcement.url), 'SMOKE_GATEWAY_NOT_READY');
    const { url } = announcement;
    const denied = await fetchJson(url, '/healthz');
    check(denied.status === 401 && denied.body.message === 'AUTH_REQUIRED', 'SMOKE_AUTH_FAILED');
    const headers = { authorization: 'Bearer ' + httpToken };
    await waitUntilVerified(url, headers);
    const identity = await fetchJson(url, '/get_login_info', { headers });
    check(identity.status === 200 && String(identity.body.data?.user_id) === account &&
      actions[0] === 'get_version_info' && actions[1] === 'get_login_info', 'SMOKE_IDENTITY_MISMATCH');
    const read = await fetchJson(url, '/get_friend_list', { headers });
    check(read.status === 200 && Array.isArray(read.body.data) && read.body.data.length === 0 &&
      actions.includes('get_friend_list'), 'SMOKE_READ_FAILED');
    const refused = await fetchJson(url, '/send_private_msg', { method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ user_id: 123, message: 'synthetic portable self-test' }) });
    check(refused.status === 404 && refused.body.message === 'ACTION_NOT_AVAILABLE' &&
      !actions.includes('send_private_msg'), 'SMOKE_READ_ONLY_FAILED');
    check(child.exitCode === null && child.signalCode === null, 'SMOKE_GATEWAY_EXITED');
  } finally {
    try {
      if (child && status) {
        if (child.exitCode === null && child.signalCode === null) child.kill();
        check(await Promise.race([status.closed, delay(4000, false, { ref: false })]), 'SMOKE_SHUTDOWN_TIMEOUT');
      }
    } finally {
      for (const socket of fake.clients) socket.terminate();
      await new Promise(resolve => fake.close(resolve));
    }
  }
  return { status: 'passed', authentication: true, identity: true, readOnly: true, shutdown: true };
}

try {
  check(process.argv.length === 2, 'UNEXPECTED_ARGUMENTS');
  const release = await verifyManifest();
  const bundledRuntime = verifyVersions();
  const smoke = await verifyGateway();
  console.log(JSON.stringify({ status: 'verified', version, ...release, runtime: bundledRuntime, ws: wsVersion, smoke }));
} catch (error) {
  console.error(JSON.stringify({ status: 'failed', code: error instanceof VerificationError ? error.code : 'VERIFY_FAILED' }));
  process.exitCode = 1;
}

