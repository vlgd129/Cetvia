import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('./', import.meta.url));
const frameworkSource = fileURLToPath(new URL('../', import.meta.url));
const version = '0.6.0-rc.10';
const prefix = 'whale-framework-' + version;
const bridge = 'whale-bridge-update-' + version + '.zip';
const hash = (value, algorithm = 'sha256', encoding = 'hex') => createHash(algorithm).update(value).digest(encoding);
const sourceOnly = [
  'scripts/import-chat-model.ps1',
  'scripts/Test-AdapterRelease.ps1',
  'scripts/prepare-adapter-release.mjs'
];
const relocated = ['README.md', 'scripts/inspect-installation.mjs'];

function run(...args) {
  const result = spawnSync('tar.exe', args, { encoding: 'utf8', windowsHide: true, timeout: 600000 });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr);
  return result.stdout;
}

function verifiedRelease(directory, filename) {
  const archive = path.join(directory, filename);
  const match = /^([a-f0-9]{64}) {2}(.+)$/.exec(fs.readFileSync(archive + '.sha256', 'utf8').trim());
  assert.equal(match?.[2], filename);
  assert.equal(hash(fs.readFileSync(archive)), match[1]);
  return archive;
}

function inventory(root, relative = '') {
  const files = [];
  for (const name of fs.readdirSync(path.join(root, relative)).sort()) {
    const file = relative + name;
    const location = path.join(root, file);
    const stat = fs.lstatSync(location);
    if (stat.isDirectory() && !stat.isSymbolicLink()) files.push(...inventory(root, file + '/'));
    else {
      assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1, file);
      const bytes = fs.readFileSync(location);
      files.push({ path: file, size: bytes.length, sha256: hash(bytes) });
    }
  }
  return files;
}

const [directory, emptyStage, cache, node, license, output, dshLayer, productVersion = '0.2.7', ...extra] = process.argv.slice(2);
assert.ok([directory, emptyStage, cache, node, license, output, ...(dshLayer ? [dshLayer] : [])]
  .every(value => /^d:[\\/]/i.test(value ?? '')) && !extra.length && /^0\.(?:1\.[6-8]|2\.[0-7])$/.test(productVersion),
  'Usage: node build-portable.mjs <release directory> <empty stage directory> <npm cache> <node.exe> <Node LICENSE> <output.zip> [dsh-layer.tar.gz] [Cetvia version] (D: paths)');
assert.deepEqual(fs.readdirSync(emptyStage), []);
assert.ok(!fs.existsSync(output) && !fs.existsSync(output + '.sha256'));
assert.equal(hash(fs.readFileSync(node)), 'ba4e6d110e8c1592a1ecd390f6b05f3da124b13871a5be62b341a07a853c6c32');

const includesLegacyBridge = !/^0\.2\.[2-7]$/.test(productVersion);
const directories = ['framework', 'runtime', 'tools', ...(includesLegacyBridge ? ['bridge-update'] : [])];
const dirs = {};
for (const name of directories) {
  dirs[name] = path.join(emptyStage, name);
  fs.mkdirSync(dirs[name]);
}
const frameworkArchive = verifiedRelease(directory, prefix + '.zip');
run('-xf', frameworkArchive, '-C', dirs.framework, ...[...sourceOnly, ...relocated].map(file => '--exclude=' + file));
for (const file of relocated) fs.copyFileSync(path.join(frameworkSource, file), path.join(dirs.framework, file));
if (/^0\.2\.[1-7]$/.test(productVersion)) {
  for (const file of ['src/channels/onebot-delivery.mjs', 'src/storage/outbox.mjs']) {
    fs.copyFileSync(path.join(frameworkSource, file), path.join(dirs.framework, file));
  }
}
for (const file of sourceOnly) assert.ok(!fs.existsSync(path.join(dirs.framework, file)), file);
const lock = JSON.parse(fs.readFileSync(path.join(dirs.framework, 'package-lock.json'), 'utf8'));
assert.equal(lock.version, version);
const dependency = lock.packages['node_modules/ws'];
assert.equal(dependency.version, '8.23.0');
const integrity = Buffer.from(dependency.integrity.replace(/^sha512-/, ''), 'base64').toString('hex');
assert.match(integrity, /^[a-f0-9]{128}$/);
const cacheEntry = path.join(cache, '_cacache/content-v2/sha512', integrity.slice(0, 2), integrity.slice(2, 4), integrity.slice(4));
assert.equal(hash(fs.readFileSync(cacheEntry), 'sha512'), integrity);
const expectedWs = /^(?:package\/(?:LICENSE|README\.md|browser\.js|index\.js|package\.json|wrapper\.mjs|lib\/[a-z-]+\.js))$/;
const wsFiles = run('-tf', cacheEntry).trim().split(/\r?\n/);
const wsTypes = run('-tvf', cacheEntry).trim().split(/\r?\n/);
assert.equal(wsFiles.length, 19);
assert.ok(wsFiles.every(name => expectedWs.test(name)) && new Set(wsFiles).size === wsFiles.length &&
  wsTypes.length === wsFiles.length && wsTypes.every(row => row.startsWith('-')));
const ws = path.join(dirs.framework, 'node_modules/ws');
fs.mkdirSync(ws, { recursive: true });
run('-xf', cacheEntry, '-C', ws, '--strip-components=1');
assert.equal(JSON.parse(fs.readFileSync(path.join(ws, 'package.json'), 'utf8')).version, dependency.version);

fs.copyFileSync(node, path.join(dirs.runtime, 'node.exe'));
fs.copyFileSync(license, path.join(dirs.runtime, 'LICENSE.txt'));
if (includesLegacyBridge) {
  const overlay = verifiedRelease(directory, bridge);
  for (const file of [overlay, overlay + '.sha256']) {
    fs.copyFileSync(file, path.join(dirs['bridge-update'], path.basename(file)));
  }
}
for (const file of ['verify.mjs', 'control.mjs', 'gateway-worker.mjs', 'capability-window.mjs']) {
  fs.copyFileSync(path.join(source, file), path.join(dirs.tools, file));
}
const chat = path.join(dirs.tools, 'chat');
fs.mkdirSync(path.join(chat, 'public'), { recursive: true });
for (const file of ['server.mjs', 'tool-receipts.cjs', 'dialogue.mjs', 'tail.mjs', 'worker.mjs', 'contract.md', 'stickers.mjs', 'sticker-delivery.mjs',
  'stickers.test.mjs', 'sticker-delivery.test.mjs', 'tail.test.mjs', 'server.test.mjs', 'public.test.mjs', 'dialogue.test.mjs',
  'public/index.html', 'public/app.js', 'public/stickers.js', 'public/style.css', 'public/avatar-default.png']) {
  fs.copyFileSync(path.join(source, 'chat', file), path.join(chat, file));
}
const entries = ['Start.cmd', 'Stop.cmd', 'Status.cmd', 'Verify.cmd', 'Chat.cmd', 'chat-config.example.json', 'test-config.example.json',
  '便携包使用说明.md', 'C1-C11-三分钟测试窗口.md'];
if (dshLayer) {
  const integrated = path.join(dirs.tools, 'integrated');
  fs.mkdirSync(integrated);
  const integratedFiles = ['dialogue.mjs', 'dsh.mjs', 'profile.mjs', 'runtime.mjs', 'runtime-install.mjs', 'usage.mjs',
    'tool-guard.mjs', 'worker.mjs', 'settings.mjs', 'login-receipt.mjs',
    'existing-bridge.mjs', 'test-cetvia-existing-bridge.mjs', 'existing-bridge.test.mjs'];
  for (const file of integratedFiles) {
    fs.copyFileSync(path.join(source, 'integrated', file), path.join(integrated, file));
  }
  const layer = path.join(dirs.runtime, 'dsh-win-x64.tar.gz');
  fs.copyFileSync(dshLayer, layer);
  fs.writeFileSync(path.join(dirs.runtime, 'dsh-layer.json'), JSON.stringify({ version: '0.2.2-rc.5',
    sha256: hash(fs.readFileSync(layer)) }) + '\n', { flag: 'wx' });
  entries.push('Cetvia.cmd', 'Login-DeepSeek.cmd', 'cetvia-config.example.json', 'cetvia-existing-bridge.example.json', 'Cetvia 使用说明.md');
}
for (const file of entries) {
  const target = path.join(emptyStage, file);
  if (dshLayer && file === 'Cetvia 使用说明.md') {
    fs.writeFileSync(target, fs.readFileSync(path.join(source, file), 'utf8').replace(/^# Cetvia \S+/, '# Cetvia ' + productVersion));
  } else fs.copyFileSync(path.join(source, file), target);
}
const files = inventory(emptyStage);
for (const { path: file } of files) {
  if (/^framework\/(?:test|node_modules)\//.test(file) || !/\.(?:cmd|js|json|md|mjs|ps1)$/i.test(file)) continue;
  const content = fs.readFileSync(path.join(emptyStage, file), 'utf8');
  assert.ok(!/(?<![\w])\b[a-z]:[\\/]+(?=[\p{L}\p{N}._-])/iu.test(content),
    'Machine-specific installation path: ' + file);
}
const edition = dshLayer ? { product: 'Cetvia', productVersion } : {};
fs.writeFileSync(path.join(emptyStage, 'manifest.json'), JSON.stringify({ format: 1, version, ...edition, files }, null, 2) + '\n', { flag: 'wx' });
run('-a', '-cf', output, '-C', emptyStage, ...directories, ...entries, 'manifest.json');
const sha256 = hash(fs.readFileSync(output));
fs.writeFileSync(output + '.sha256', sha256 + '  ' + path.basename(output) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ status: 'packaged', version, ...edition, files: files.length, bytes: fs.statSync(output).size, sha256 }));
