import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { buildWindowsDesktop } from './build-cetvia-windows-desktop.mjs';

const source = fileURLToPath(new URL('../', import.meta.url));
const frameworkSource = path.resolve(source, '../whale-framework');
const portable = path.join(frameworkSource, 'portable');
const require = createRequire(import.meta.url);
const productVersion = require('../package.json').version;
assert.match(productVersion, /^\d+\.\d+\.\d+$/);
const [coreInput, runtimeInput, archiveInput, stageInput, outputInput, action, ...extra] = process.argv.slice(2);
const windowsAbsolute = value => typeof value === 'string' && /^[a-z]:[\\/]/i.test(value) && path.isAbsolute(value);
assert.ok(!extra.length && [coreInput, runtimeInput, archiveInput, stageInput, outputInput].every(windowsAbsolute) &&
  ['--prepare', '--prepare-shell-only', '--seal-release', '--seal-development'].includes(action), 'Expected core, prepared runtime, Electron ZIP, stage, ZIP and action');
const [core, compactRuntime, electronArchive, stage, output] =
  [coreInput, runtimeInput, archiveInput, stageInput, outputInput].map(value => path.resolve(value));
const layerSha = '44f8c0783914f85facdbd04e040d6212c414b3fd1f9899406c0bb19291362cab';
const runtimeRelative = 'runtime/dsh-runtime-' + layerSha.slice(0, 16);
const certificate = 'Cetvia-' + productVersion + '-test-publisher.cer';
const edition = action === '--seal-development' ? 'development' : 'release';
const installGuide = 'Cetvia-' + productVersion + ' 给别人的安装说明.md';
const companionDocs = ['Cetvia-0.2.12 个性化.md', 'Cetvia-0.2.13 记忆星图.md', 'Cetvia-0.2.13 验收范围.md',
  'Cetvia-0.2.15 背景与星图.md'];
const uiFiles = ['build/icon.ico', ...fs.readdirSync(path.join(source, 'electron'), { withFileTypes: true })
  .filter(item => item.isFile() && /^[a-z0-9-]+\.(?:cjs|html)$/i.test(item.name))
  .map(item => 'electron/' + item.name)];
function toolRuntimeFile(relative, item) {
  if (relative === 'capture.ps1' || relative === 'notify.ps1') return false;
  if (/(?:^|\/)(?:node_modules|tests?|fixtures?|__tests__|[.][^/]+)(?:\/|$)|\.(?:map|test\.[cm]?js|bak|old|orig)$/i.test(relative)) return false;
  if (relative.includes('/')) return /^(?:modules|vendor)\//.test(relative);
  return item.isDirectory() ? ['modules', 'vendor'].includes(relative) : /\.(?:cjs|mjs|ps1)$/i.test(relative);
}
const run = (exe, args, options = {}) => {
  const { timeout = 1200000, ...rest } = options;
  const label = path.basename(exe);
  const started = performance.now();
  console.log(JSON.stringify({ status: 'subprocess-started', executable: label, timeoutMs: timeout }));
  const result = spawnSync(exe, args, { windowsHide: true, encoding: 'utf8', killSignal: 'SIGTERM', ...rest, timeout });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout || label + ' failed');
  console.log(JSON.stringify({ status: 'subprocess-completed', executable: label, elapsedMs: Math.round(performance.now() - started) }));
  return result.stdout;
};
function plain(file) {
  const stat = fs.lstatSync(file);
  assert.ok(!stat.isSymbolicLink() && path.relative(file, fs.realpathSync.native(file)) === '' && (stat.isDirectory() || stat.isFile() && stat.nlink === 1), file);
  return stat;
}
function copy(from, to, exclusive = true) {
  assert.ok(plain(from).isFile()); fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, exclusive ? fs.constants.COPYFILE_EXCL : 0);
}
function copyTree(from, to, filter = () => true, prefix = '') {
  for (const item of fs.readdirSync(from, { withFileTypes: true })) {
    const relative = prefix + item.name;
    if (!filter(relative, item)) continue;
    const input = path.join(from, item.name); const target = path.join(to, item.name);
    plain(input);
    if (item.isDirectory()) { fs.mkdirSync(target, { recursive: true }); copyTree(input, target, filter, relative + '/'); }
    else copy(input, target);
  }
}
function listFiles(directory, filter = () => true, prefix = '') {
  const files = [];
  for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
    const relative = prefix + item.name;
    if (!filter(relative, item)) continue;
    const file = path.join(directory, item.name);
    if (plain(file).isDirectory()) files.push(...listFiles(file, filter, relative + '/'));
    else files.push(relative);
  }
  return files.sort();
}
async function hash(file) { const sum = createHash('sha256'); for await (const bytes of fs.createReadStream(file)) sum.update(bytes); return sum.digest('hex'); }
async function verifyShell() {
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
  const { FuseState } = require('@electron/fuses/dist/constants');
  const shell = path.join(stage, 'Cetvia.exe');
  const resources = path.join(stage, 'resources');
  const wire = await getCurrentFuseWire(shell);
  for (const name of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments']) assert.equal(wire[FuseV1Options[name]], FuseState.DISABLE);
  for (const name of ['EnableEmbeddedAsarIntegrityValidation', 'OnlyLoadAppFromAsar']) assert.equal(wire[FuseV1Options[name]], FuseState.ENABLE);
  const asar = require('@electron/asar');
  const archive = path.join(resources, 'app.asar');
  assert.equal(JSON.parse(asar.extractFile(archive, 'package.json')).version, productVersion);
  for (const file of uiFiles) assert.deepEqual(asar.extractFile(archive, file), fs.readFileSync(path.join(source, file)), file);
  const dist = path.join(source, 'dist');
  for (const file of listFiles(dist)) assert.deepEqual(asar.extractFile(archive, path.join('dist', file)), fs.readFileSync(path.join(dist, file)), file);
  const toolsDir = path.join(resources, 'tools');
  const toolsSource = path.join(source, 'tools');
  const toolsFiles = listFiles(toolsSource, toolRuntimeFile);
  assert.deepEqual(listFiles(toolsDir), [...toolsFiles, 'windows-desktop.exe'].sort(), 'packaged tool file list');
  for (const file of toolsFiles) assert.equal(await hash(path.join(toolsDir, file)), await hash(path.join(toolsSource, file)), 'packaged tool ' + file);
  const desktopHelper = path.join(toolsDir, 'windows-desktop.exe');
  assert.ok(plain(desktopHelper).isFile() && fs.readFileSync(desktopHelper).subarray(0, 2).toString() === 'MZ', 'packaged Windows desktop helper');
  if (action !== '--prepare-shell-only') {
    for (const name of ['gateway.cjs', 'worker.cjs', 'catalog.cjs', 'capabilities.cjs', 'vendor/quickjs.cjs',
      'vendor/emscripten-module.wasm', 'vendor/LICENSE']) assert.ok(plain(path.join(toolsDir, name)).isFile(), name);
    assert.ok(fs.readdirSync(path.join(toolsDir, 'modules')).length > 0, 'Expected bundled modules');
  }
  assert.ok(!fs.existsSync(path.join(toolsDir, 'node_modules')));
  const expected = fs.readdirSync(resources).filter(name => name.endsWith('.asar')).sort().map(name => ({
    file: path.win32.join('resources', name),
    alg: 'SHA256',
    value: createHash('sha256').update(asar.getRawHeader(path.join(resources, name)).headerString).digest('hex'),
  }));
  const { NtExecutable, NtExecutableResource } = require('resedit');
  const executable = NtExecutable.from(fs.readFileSync(shell), { ignoreCert: true });
  const integrity = NtExecutableResource.from(executable).entries.find(entry =>
    entry.type === 'INTEGRITY' && entry.id === 'ELECTRONASAR');
  assert.ok(integrity, 'The Electron executable must contain its ASAR integrity table');
  assert.deepEqual(JSON.parse(Buffer.from(integrity.bin).toString('utf8')), expected);
}
assert.ok(plain(stage).isDirectory() && path.relative(path.parse(stage).root, stage) &&
  path.basename(stage).toLowerCase() !== 'cetvia', 'Use a dedicated stage directory');
assert.ok(plain(path.dirname(output)).isDirectory());
if (action === '--prepare' || action === '--prepare-shell-only') {
  assert.deepEqual(fs.readdirSync(stage), []);
  assert.ok(plain(core).isDirectory());
  assert.ok(plain(compactRuntime).isDirectory());
  assert.ok(plain(electronArchive).isFile());
  assert.equal(await hash(electronArchive), '20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd');
  const buildRoot = fs.mkdtempSync(path.join(path.dirname(stage), 'cetvia-builder-'));
  const app = path.join(buildRoot, 'app');
  for (const name of uiFiles) copy(path.join(source, name), path.join(app, name));
  copyTree(path.join(source, 'dist'), path.join(app, 'dist'));
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ name: 'cetvia', productName: 'Cetvia', description: 'Cetvia Desktop',
    author: 'Cetvia', version: productVersion, main: 'electron/main.cjs' }, null, 2));
  const { build, Platform, Arch } = require('electron-builder');
  let outputDirectory;
  await build({ projectDir: app, targets: Platform.WINDOWS.createTarget('dir', Arch.x64), publish: 'never', config: {
    appId: 'io.cetvia.desktop', productName: 'Cetvia', electronVersion: '45.5.0', electronDist: electronArchive,
    directories: { output: path.join(buildRoot, 'build') }, asar: true, files: ['dist/**/*', ...uiFiles],
    extraResources: [{ from: path.join(source, 'build/icon.ico'), to: 'cetvia.ico' }], npmRebuild: false,
    win: { icon: path.join(source, 'build/icon.ico'), signExecutable: false },
    electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false,
      enableEmbeddedAsarIntegrityValidation: true, onlyLoadAppFromAsar: true },
    afterPack(context) { outputDirectory = context.appOutDir; },
  } });
  for (const name of fs.readdirSync(outputDirectory)) fs.renameSync(path.join(outputDirectory, name), path.join(stage, name));
  copyTree(path.join(source, 'tools'), path.join(stage, 'resources/tools'), toolRuntimeFile);
  buildWindowsDesktop(path.join(stage, 'resources/tools/windows-desktop.exe'));
  await verifyShell();
  if (action === '--prepare-shell-only') {
    console.log(JSON.stringify({ status: 'prepared-shell', version: productVersion, stage }));
    process.exit(0);
  }
  // Preserve only actual framework runtime and the synthetic read-only self-check entry point.
  const companionFiles = ['chat/conversation.mjs', 'chat/prompt.mjs', 'chat/server.mjs',
    'chat/public/app.js', 'chat/public/index.html', 'gateway/public/index.html'];
  copyTree(path.join(core, 'framework/src'), path.join(stage, 'framework/src'), relative => !companionFiles.includes(relative));
  for (const relative of companionFiles) copy(path.join(frameworkSource, 'src', relative), path.join(stage, 'framework/src', relative));
  copyTree(path.join(core, 'framework/node_modules'), path.join(stage, 'framework/node_modules'));
  copy(path.join(frameworkSource, 'package.json'), path.join(stage, 'framework/package.json'));
  copy(path.join(core, 'framework/scripts/start-qq-read-http.mjs'), path.join(stage, 'framework/scripts/start-qq-read-http.mjs'));
  copy(path.join(core, 'runtime/node.exe'), path.join(stage, 'runtime/node.exe'));
  copy(path.join(core, 'runtime/LICENSE.txt'), path.join(stage, 'runtime/LICENSE.txt'));
  copyTree(compactRuntime, path.join(stage, runtimeRelative), relative => !/(?:^|\/)(?:test|tests|__tests__)(?:\/|$)/i.test(relative));
  copy(path.join(path.dirname(compactRuntime), 'runtime-profile.json'), path.join(stage, 'runtime/runtime-profile.json'));
  fs.writeFileSync(path.join(stage, 'runtime/dsh-layer.json'), JSON.stringify({ version: '0.2.2-rc.5', sha256: layerSha, layout: 'expanded', profile: 'compact-027' }) + '\n');
  const portableSources = ['integrated/tool-guard.mjs', 'integrated/dsh.mjs', 'integrated/dialogue.mjs',
    'chat/tool-receipts.cjs', 'chat/public/app.js', 'chat/public/style.css', 'chat/dialogue.mjs', 'chat/server.mjs']
  copyTree(path.join(core, 'app-core'), path.join(stage, 'app-core'), relative =>
    relative !== 'verify.mjs' && !portableSources.includes(relative));
  for (const relative of portableSources) copy(path.join(portable, relative), path.join(stage, 'app-core', relative));
  const verifier = fs.readFileSync(path.join(source, 'scripts/verify-desktop-release.mjs'), 'utf8');
  assert.ok(verifier.includes("'@@CETVIA_VERSION@@'"));
  fs.writeFileSync(path.join(stage, 'app-core/verify.mjs'), verifier.replace("'@@CETVIA_VERSION@@'", JSON.stringify(productVersion)), { flag: 'wx' });
  copyTree(path.join(source, 'cetviabridge'), path.join(stage, 'cetviabridge'), relative =>
    !/(?:^|\/)(?:roles|\.bin|test|tests|__tests__|fixtures)(?:\/|$)|\.test\.[cm]?js$|\.(?:bak|backup|old|orig)(?:[-.]|$)/i.test(relative));
  for (const name of ['README.md', 'NOTICE.md', 'LICENSE']) copy(path.join(source, name), path.join(stage, name));
  copy(path.join(source, 'docs/安装与升级.md'), path.join(stage, 'docs/安装与升级.md'));
  for (const name of companionDocs) copy(path.join(source, 'docs', name), path.join(stage, 'docs', name));
  copy(path.join(source, 'docs/SnowLuma自行安装.md'), path.join(stage, 'snowluma/README.md'));
  for (const name of ['cetvia-config.example.json', 'cetvia-existing-bridge.example.json']) copy(path.join(portable, name), path.join(stage, name));
  fs.writeFileSync(path.join(stage, 'Cetvia.cmd'), '@echo off\r\nstart "" "%~dp0Cetvia.exe"\r\n');
  fs.writeFileSync(path.join(stage, 'Verify.cmd'), '@echo off\r\nsetlocal\r\nset "NODE_OPTIONS="\r\nset "NODE_PATH="\r\nset "NODE_V8_COVERAGE="\r\nset "NODE_COMPILE_CACHE="\r\nset "NODE_DISABLE_COMPILE_CACHE=1"\r\n"%~dp0runtime\\node.exe" "%~dp0app-core\\verify.mjs"\r\nexit /b %errorlevel%\r\n');
  console.log(JSON.stringify({ status: 'prepared', version: productVersion, stage }));
  process.exit(0);
}

assert.ok(!fs.existsSync(output) && !fs.existsSync(output + '.sha256'));
assert.ok(!fs.existsSync(path.join(stage, 'local')));
for (const name of ['README.md', 'NOTICE.md', 'LICENSE']) copy(path.join(source, name), path.join(stage, name), false);
copy(path.join(source, 'docs/安装与升级.md'), path.join(stage, 'docs/安装与升级.md'), false);
copy(path.join(source, 'docs', installGuide), path.join(stage, '给别人的安装说明.md'), false);
copy(path.join(source, 'docs', installGuide), path.join(stage, 'docs', installGuide), false);
copy(path.join(source, 'docs/SnowLuma自行安装.md'), path.join(stage, 'docs/SnowLuma自行安装.md'), false);
for (const name of companionDocs) copy(path.join(source, 'docs', name), path.join(stage, 'docs', name), false);
await verifyShell();
const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
const signature = JSON.parse(run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
  "$ErrorActionPreference='Stop'; Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1'); $s=Get-AuthenticodeSignature -LiteralPath $env:CETVIA_SEAL_EXE; [pscustomobject]@{subject=$s.SignerCertificate.Subject;thumbprint=$s.SignerCertificate.Thumbprint;type=[string]$s.SignatureType;status=[string]$s.Status}|ConvertTo-Json -Compress"],
{ timeout: 20000, env: { ...process.env, CETVIA_SEAL_EXE: path.join(stage, 'Cetvia.exe') } }));
assert.equal(signature.subject, 'CN=Cetvia Test Publisher'); assert.equal(signature.type, 'Authenticode');
assert.ok(['Valid', 'NotTrusted', 'UnknownError'].includes(signature.status));
assert.ok(plain(path.join(stage, certificate)).isFile());

if (edition === 'development') {
  assert.ok(fs.existsSync(path.join(stage, 'manifest.json')), 'Seal release first, then add development-only files to the same isolated stage.');
  copyTree(path.join(source, 'electron'), path.join(stage, 'electron'), relative => /\.(?:cjs|html)$/.test(relative));
  copyTree(path.join(source, 'tests'), path.join(stage, 'tests'), relative => /\.test\.[cm]?js$/.test(relative));
  const scripts = ['test-cetvia-027.mjs', 'verify-cetvia-027.mjs', 'verify-cetvia-onboarding-027.mjs', 'verify-cetvia-native-027.mjs',
    'verify-cetvia-local-026.mjs', 'verify-cetvia-chat-026.mjs', 'verify-cetvia-navigation.mjs', 'verify-cetvia-chat-resume.mjs',
    'verify-cetvia-native-0221.mjs', 'verify-cetvia-ocean.mjs'];
  for (const name of scripts) copy(path.join(source, 'scripts', name), path.join(stage, 'scripts', name));
  for (const dir of ['chat', 'integrated']) copyTree(path.join(portable, dir), path.join(stage, 'app-core', dir),
    (relative, item) => item.isDirectory() || /(?:\.test\.[cm]?js|package-smoke\.mjs)$/.test(relative));
  copy(path.join(source, 'cetviabridge/starmap/starmap-serve.test.mjs'), path.join(stage, 'cetviabridge/starmap/starmap-serve.test.mjs'));
  copyTree(path.join(source, 'dist'), path.join(stage, 'verification-ui/dist'));
  fs.writeFileSync(path.join(stage, 'DEVELOPMENT.md'), '# Cetvia ' + productVersion + ' development package\n\nThis is the complete application plus isolated synthetic acceptance scripts.\n\nRun `runtime\\node.exe scripts\\test-cetvia-027.mjs --simulate` or `runtime\\node.exe scripts\\verify-cetvia-027.mjs --no-browser-sandbox`.\n\nDo not distribute your local folder. The ordinary release omits development files.\n');
  fs.unlinkSync(path.join(stage, 'manifest.json'));
}
assert.ok(!fs.existsSync(path.join(stage, 'manifest.json')));
async function inventory(directory, prefix = '', excludeRuntime = false) {
  const result = [];
  const items = [];
  function walk(dir, prefix) {
    for (const name of fs.readdirSync(dir).sort()) {
      const relative = prefix + name; const file = path.join(dir, name);
      const info = plain(file);
      assert.ok(!/(?:^|\/)local(?:\/|$)/i.test(relative), 'Release archive must not contain instance directories');
      if (info.isDirectory()) { if (!(excludeRuntime && relative === runtimeRelative)) walk(file, relative + '/'); }
      else items.push({ relative, file, size: info.size });
    }
  }
  walk(directory, prefix);
  for (let index = 0; index < items.length; index += 32) {
    if (index % 2048 === 0) console.log(JSON.stringify({ status: 'hashing', directory: path.basename(directory), completed: index, total: items.length }));
    result.push(...await Promise.all(items.slice(index, index + 32).map(async item => ({ path: item.relative, size: item.size, sha256: await hash(item.file) }))));
  }
  return result;
}
const dshFiles = await inventory(path.join(stage, runtimeRelative), runtimeRelative + '/');
fs.writeFileSync(path.join(stage, 'runtime/dsh-files.json'), JSON.stringify({ format: 1, files: dshFiles }));
const files = await inventory(stage, '', true);
if (edition === 'release') {
  assert.ok(!files.some(file => /^(tests?|tools|scripts|electron|verification-[^/]*)(?:\/|$)|\.test\.[cm]?js$/i.test(file.path)));
  assert.ok(!files.some(file => !file.path.startsWith('runtime/') &&
    /(?:^|\/)(?:persona\.md|chat\.jsonl|console-token|cetvia-profile\.json|(?:memory|starmap)\.(?:db|sqlite)(?:-shm|-wal|-journal)?|credentials\.json|roles\/[^/]+\.md)$/i.test(file.path)),
  'Release archive must not contain personal profiles, role cards, chat logs, tokens or memory databases');
}
fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify({ format: 1, product: 'Cetvia', productVersion, version: productVersion, edition,
  desktop: { electron: '45.5.0', builder: 'electron-builder@26.18.0', catalogue: 'runtime/dsh-files.json' }, files }, null, 2) + '\n');
run(path.join(stage, 'runtime/node.exe'), [path.join(stage, 'app-core/verify.mjs')], { stdio: 'inherit' });
const vendor = path.join(path.dirname(require.resolve('electron-winstaller/package.json')), 'vendor');
const compressor = fs.mkdtempSync(path.join(path.dirname(stage), 'cetvia-zip-'));
const sevenZip = path.join(compressor, '7z.exe');
try {
  // The upstream binary looks for 7z.dll beside itself. Its npm package adds architecture suffixes to both files.
  copy(path.join(vendor, '7z-x64.exe'), sevenZip);
  copy(path.join(vendor, '7z-x64.dll'), path.join(compressor, '7z.dll'));
  run(sevenZip, ['a', '-tzip', '-mcu=on', '-mx=1', '-bsp0', output, ...fs.readdirSync(stage).sort()], { cwd: stage, stdio: 'inherit' });
  run(sevenZip, ['t', output, '-bsp0'], { stdio: 'inherit' });
} finally {
  for (const name of ['7z.exe', '7z.dll']) fs.rmSync(path.join(compressor, name), { force: true });
  fs.rmdirSync(compressor);
}
const sha256 = await hash(output);
fs.writeFileSync(output + '.sha256', sha256 + '  ' + path.basename(output) + '\n');
console.log(JSON.stringify({ status: 'packaged', productVersion, edition, files: files.length + dshFiles.length,
  bytes: fs.statSync(output).size, sha256, stage, signature }));
