import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';

const root = path.resolve(fileURLToPath(new URL('../', import.meta.url)));
const version = '@@CETVIA_VERSION@@';
assert.match(version, /^\d+\.\d+\.\d+$/);
const node = path.join(root, 'runtime/node.exe');
const device = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const safe = relative => typeof relative === 'string' && relative.length <= 512 && relative.split('/').every(part =>
  part && part !== '.' && part !== '..' && !/[\x00-\x1f<>:"\\|?*]/.test(part) && !/[. ]$/.test(part) && !device.test(part));
async function plain(file) {
  const info = await lstat(file);
  assert.ok(!info.isSymbolicLink() && path.relative(file, await realpath(file)) === '', 'REDIRECTED_FILE');
  assert.ok(info.isDirectory() || info.isFile() && info.nlink === 1, 'UNSAFE_FILE');
  return info;
}
async function hash(file) { const sum = createHash('sha256'); for await (const bytes of createReadStream(file)) sum.update(bytes); return sum.digest('hex'); }
async function json(relative, maximum = 32 * 1024 * 1024) {
  const file = path.join(root, relative);
  assert.ok((await plain(file)).size <= maximum);
  return JSON.parse(await readFile(file, 'utf8'));
}
async function inventory(directory = root, prefix = '') {
  const result = [];
  for (const name of (await readdir(directory)).sort()) {
    if (!prefix && (name === 'local' || name === 'manifest.json')) continue;
    const relative = prefix + name;
    assert.ok(safe(relative));
    const file = path.join(directory, name);
    const info = await plain(file);
    if (info.isDirectory()) result.push(...await inventory(file, relative + '/'));
    else result.push(relative);
    assert.ok(result.length < 100000);
  }
  return result;
}
async function manifest() {
  const release = await json('manifest.json', 2 * 1024 * 1024);
  assert.ok(release.format === 1 && release.product === 'Cetvia' && release.productVersion === version &&
    ['release', 'development'].includes(release.edition) && Array.isArray(release.files));
  const catalogue = await json('runtime/dsh-files.json');
  assert.ok(catalogue.format === 1 && catalogue.files.length > 1000 && catalogue.files.length < 50000);
  const all = [...release.files, ...catalogue.files];
  const entries = new Map();
  for (const file of all) {
    assert.ok(safe(file.path) && /^[a-f0-9]{64}$/.test(file.sha256) && Number.isSafeInteger(file.size) && file.size >= 0 && file.size < 300 * 1024 * 1024);
    assert.ok(!/(?:^|\/)local(?:\/|$)/i.test(file.path) && !entries.has(file.path.toLowerCase()));
    entries.set(file.path.toLowerCase(), file);
  }
  const disk = await inventory();
  assert.equal(disk.length, entries.size, 'MANIFEST_COVERAGE');
  const required = ['Cetvia.exe', 'Cetvia-' + version + '-test-publisher.cer', 'resources/app.asar', 'runtime/node.exe',
    'resources/tools/gateway.cjs', 'resources/tools/worker.cjs', 'resources/tools/catalog.cjs', 'resources/tools/capabilities.cjs',
    'resources/tools/external.cjs', 'resources/tools/windows-desktop.exe',
    'resources/tools/vendor/quickjs.cjs', 'resources/tools/vendor/ffi.cjs', 'resources/tools/vendor/ffi-types.cjs',
    'resources/tools/vendor/emscripten-module.cjs', 'resources/tools/vendor/emscripten-module.wasm', 'resources/tools/vendor/LICENSE',
    'app-core/control.mjs', 'app-core/verify.mjs',
    'app-core/chat/server.mjs', 'app-core/chat/stickers.mjs', 'app-core/integrated/worker.mjs',
    'app-core/integrated/tool-guard.mjs', 'cetviabridge/cetviabridge.mjs', 'cetviabridge/memory.mjs',
    'cetviabridge/memory-path.cjs', 'cetviabridge/companion-profile.mjs', 'cetviabridge/local-tools.mjs',
    'cetviabridge/abilities/snowluma.mjs', 'cetviabridge/abilities/native-tools.mjs',
    'cetviabridge/abilities/modules-def.json', 'cetviabridge/abilities/modules-map.json',
    'cetviabridge/starmap/starmap-serve.mjs', 'cetviabridge/starmap/starmap-cluster-page.js', 'cetviabridge/starmap/deep-sky.webp',
    'cetviabridge/starmap/starmap-memory.mjs', 'cetviabridge/starmap/bridge-catalog.mjs', 'cetviabridge/starmap/bridge-memory.mjs',
    'README.md', 'NOTICE.md', 'LICENSE', 'docs/安装与升级.md', '给别人的安装说明.md',
    'docs/Cetvia-0.2.12 个性化.md', 'docs/Cetvia-0.2.13 记忆星图.md', 'docs/Cetvia-0.2.13 验收范围.md',
    'docs/Cetvia-0.2.15 背景与星图.md', 'docs/Cetvia-' + version + ' 给别人的安装说明.md'];
  for (const file of required) assert.ok(entries.has(file.toLowerCase()), 'MISSING_FILE ' + file);
  for (const id of ['notes', 'screenshot', 'starmap']) {
    const directory = 'resources/tools/modules/' + id + '/';
    const module = await json(directory + 'manifest.json');
    assert.equal(module.id, id, 'BUILTIN_MODULE_ID ' + id);
    for (const name of [module.entry, ...(module.ui ? [module.ui] : [])]) {
      assert.ok(safe(name) && entries.has((directory + name).toLowerCase()), 'BUILTIN_MODULE_FILE ' + id + '/' + name);
    }
  }
  assert.ok(!disk.some(file => /^resources\/tools\/(?:node_modules|tests?|fixtures?|package(?:-lock)?\.json)(?:\/|$)/i.test(file)), 'TOOL_DEVELOPMENT_FILES');
  assert.ok(!disk.some(file => /^(tools|bridge-update)(?:\/|$)/i.test(file)));
  if (release.edition === 'release') {
    assert.ok(!disk.some(file => /^(tests?|scripts|electron|verification-[^/]*)(?:\/|$)/i.test(file)));
    assert.ok(!disk.some(file => /\.test\.[cm]?js$/i.test(file)));
    assert.ok(!disk.some(file => !file.startsWith('runtime/') &&
      /(?:^|\/)(?:persona\.md|chat\.jsonl|console-token|cetvia-profile\.json|(?:memory|starmap)\.(?:db|sqlite)(?:-shm|-wal|-journal)?|credentials\.json|roles\/[^/]+\.md)$/i.test(file)), 'PERSONAL_DATA_IN_RELEASE');
  }
  const chatSource = await readFile(path.join(root, 'app-core/chat/server.mjs'), 'utf8');
  assert.ok(chatSource.includes('/chat/api/profile') && chatSource.includes('cetvia-profile.json'), 'PROFILE_CHAT_ENDPOINT');
  const layer = await json('runtime/dsh-layer.json');
  assert.equal(layer.layout, 'expanded');
  assert.equal(layer.profile, 'compact-027');
  assert.equal(layer.sha256, '44f8c0783914f85facdbd04e040d6212c414b3fd1f9899406c0bb19291362cab');
  const runtime = 'runtime/dsh-runtime-' + layer.sha256.slice(0, 16);
  assert.ok(entries.has((runtime + '/node_modules/@deepseek-ai/dsh/lib/bin.js').toLowerCase()));
  assert.equal((await readFile(path.join(root, runtime, '.cetvia-layer-sha256'), 'utf8')), layer.sha256);
  for (let index = 0; index < disk.length; index += 32) {
    await Promise.all(disk.slice(index, index + 32).map(async file => {
      const entry = entries.get(file.toLowerCase());
      assert.equal(entry?.path, file);
      assert.equal((await plain(path.join(root, file))).size, entry.size);
      assert.equal(await hash(path.join(root, file)), entry.sha256, file);
    }));
  }
  return { edition: release.edition, verifiedFiles: disk.length };
}
async function smoke() {
  // This is a fixed, synthetic, read-only loopback gateway. It cannot log in or send a real message.
  const { WebSocketServer } = await import(pathToFileURL(path.join(root, 'framework/node_modules/ws/wrapper.mjs')).href);
  const actions = [];
  const upstreamToken = 'synthetic-upstream-access-token';
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^WHALE_/i.test(name)));
  const fake = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(fake, 'listening');
  const upstreamAuthentication = [];
  fake.on('connection', (socket, request) => {
    const target = new URL(request.url, 'http://127.0.0.1');
    const authenticated = target.pathname === '/onebot' && target.searchParams.get('access_token') === upstreamToken;
    upstreamAuthentication.push(authenticated);
    if (!authenticated) { socket.close(1008, 'fixture authentication required'); return; }
    socket.on('message', bytes => {
    const packet = JSON.parse(bytes.toString()); actions.push(packet.action);
    const responses = { get_version_info: { app_name: 'fixture', protocol_version: '11' }, get_login_info: { user_id: 9000 }, get_friend_list: [] };
    socket.send(JSON.stringify({ echo: packet.echo, status: Object.hasOwn(responses, packet.action) ? 'ok' : 'failed',
      retcode: Object.hasOwn(responses, packet.action) ? 0 : 1, data: responses[packet.action] ?? null }));
    });
  });
  let child;
  try {
    child = spawn(node, [path.join(root, 'framework/scripts/start-qq-read-http.mjs')], { cwd: path.join(root, 'framework'), windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'], env: { ...environment,
        WHALE_ONEBOT_WS_URL: 'ws://127.0.0.1:' + fake.address().port + '/onebot', WHALE_ONEBOT_WS_TOKEN: upstreamToken,
        WHALE_ONEBOT_SELF_ID: '9000', WHALE_ONEBOT_EXPECT_APP: 'fixture', WHALE_ONEBOT_PROVIDER: 'fixture',
        WHALE_QQ_HTTP_TOKEN: 'synthetic-http-access-token', WHALE_QQ_HTTP_PORT: '0' } });
    child.stderr.resume();
    const closed = once(child, 'close');
    let text = '';
    const announcement = new Promise(resolve => {
      child.stdout.setEncoding('utf8').on('data', bytes => { text += bytes; if (text.includes('\n')) { try { resolve(JSON.parse(text.split('\n')[0])); } catch { resolve(null); } } });
      child.once('error', () => resolve(null)); child.once('close', () => resolve(null));
    });
    const ready = await Promise.race([announcement, delay(8000, null, { ref: false })]);
    assert.ok(ready?.url && ready.sendingConfigured === false && ready.reverseWebSocketConfigured === false &&
      ready.httpEventReportConfigured === false && ready.inboxConfigured === false);
    const request = async (route, init = {}) => {
      const response = await fetch(ready.url + route, { ...init, redirect: 'error', signal: AbortSignal.timeout(1500) });
      return { status: response.status, body: await response.json() };
    };
    assert.equal((await request('/healthz')).status, 401);
    const headers = { authorization: 'Bearer synthetic-http-access-token' };
    let verified = false;
    for (let index = 0; index < 100; index++) {
      const health = await request('/healthz', { headers });
      if (health.status === 200 && health.body.data?.upstreamConnected === true && health.body.data.upstreamVerified === true) { verified = true; break; }
      await delay(50);
    }
    assert.ok(verified, 'SYNTHETIC_UPSTREAM_NOT_VERIFIED');
    assert.equal(String((await request('/get_login_info', { headers })).body.data?.user_id), '9000');
    assert.equal((await request('/get_friend_list', { headers })).status, 200);
    assert.equal((await request('/send_private_msg', { method: 'POST', headers: { ...headers, 'content-type': 'application/json' }, body: '{}' })).status, 404);
    assert.ok(upstreamAuthentication.length > 0 && upstreamAuthentication.every(Boolean));
    assert.ok(!actions.some(action => action.startsWith('send_')));
    child.kill();
    await Promise.race([closed, delay(5000, undefined, { ref: false }).then(() => { throw Error('CHILD_SHUTDOWN'); })]);
    child = null;
  } finally {
    child?.kill();
    for (const socket of fake.clients) socket.terminate();
    await new Promise(resolve => fake.close(resolve));
  }
  return { status: 'passed', authentication: true, identity: true, readOnly: true, shutdown: true };
}
try {
  assert.equal(process.argv.length, 2);
  assert.equal(path.relative(node, process.execPath), '');
  assert.equal(process.versions.node, '24.21.0');
  const release = await manifest();
  const checked = await smoke();
  console.log(JSON.stringify({ status: 'verified', product: 'Cetvia', productVersion: version, ...release,
    runtime: { platform: process.platform, arch: process.arch, version: process.versions.node }, smoke: checked }));
} catch (error) { console.error(JSON.stringify({ status: 'failed', code: 'VERIFY_FAILED', check: String(error.message).slice(0, 180),
  ...(process.env.CETVIA_VERIFY_DIAGNOSTIC === '1' ? { detail: error.stack } : {}) })); process.exitCode = 1; }
