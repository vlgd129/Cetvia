import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const electronVersion = '45.5.0';
const electronHash = '20155c8b8aa5b1f575f3757bdf21490e0bac2f19a65a26ce9ba99bcf9f2c69bd';
const builderVersion = '26.18.0';
const source = fileURLToPath(new URL('../', import.meta.url));
const require = createRequire(import.meta.url);
const { version: productVersion } = require('../package.json');
const publisherFile = 'Cetvia-' + productVersion + '-test-publisher.cer';
const acceptanceFile = 'test-cetvia-desktop.mjs';
const [core, electronArchive, stage, output, option, ...extra] = process.argv.slice(2);
const localDrive = value => /^d:[\\/]/i.test(value ?? '');
const preparing = option === '--prepare-only';
assert.ok(!extra.length && [core, electronArchive, stage, output].every(value => localDrive(value) && path.isAbsolute(value)) &&
  (preparing || option === '--seal-prepared-stage'),
  'Usage: node build-cetvia-desktop.mjs <prepared core> <verified Electron archive> <stage> <new zip> <--prepare-only|--seal-prepared-stage>');
if (preparing) assert.deepEqual(fs.readdirSync(stage), []);
assert.ok(!fs.existsSync(path.join(stage, 'manifest.json')));
assert.ok(!fs.existsSync(output) && !fs.existsSync(output + '.sha256'));

async function hash(file, size = fs.statSync(file).size) {
  if (size <= 128 * 1024) return createHash('sha256').update(await fs.promises.readFile(file)).digest('hex');
  const digest = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) digest.update(chunk);
  return digest.digest('hex');
}

function run(executable, args, options = {}) {
  const result = spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, timeout: 1200000, ...options });
  assert.equal(result.status, 0, result.error?.message ?? result.stderr ?? result.stdout);
  return result.stdout;
}

function plain(file) {
  const stat = fs.lstatSync(file);
  assert.ok(!stat.isSymbolicLink() && path.relative(file, fs.realpathSync.native(file)) === '', file);
  return stat;
}

function copy(from, to) {
  const stat = plain(from);
  assert.ok(stat.isFile() && stat.nlink === 1, from);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
}

const coreManifest = JSON.parse(fs.readFileSync(path.join(core, 'manifest.json'), 'utf8'));
assert.ok(coreManifest.format === 1 && coreManifest.product === 'Cetvia' && coreManifest.productVersion === productVersion);
assert.ok(Array.isArray(coreManifest.files) && coreManifest.files.length > 0 && coreManifest.files.length < 512);
assert.equal(await hash(electronArchive), electronHash);
const layer = JSON.parse(fs.readFileSync(path.join(core, 'runtime', 'dsh-layer.json'), 'utf8'));
assert.equal(layer.version, '0.2.2-rc.5');
assert.match(layer.sha256, /^[a-f0-9]{64}$/);
assert.equal(layer.sha256, coreManifest.files.find(file => file.path === 'runtime/dsh-win-x64.tar.gz')?.sha256);
const runtimeDir = path.join(stage, 'runtime', 'dsh-runtime-' + layer.sha256.slice(0, 16));
if (preparing) {
  await prepareDesktop();
  await verifyFuses();
  console.log(JSON.stringify({ status: 'prepared', product: 'Cetvia', productVersion, electron: electronVersion, builderVersion }));
  process.exit(0);
}
assert.equal(fs.readFileSync(path.join(runtimeDir, '.cetvia-layer-sha256'), 'utf8'), layer.sha256);
assert.equal(fs.readFileSync(path.join(stage, 'version'), 'utf8').trim(), electronVersion);
for (const file of ['Cetvia.exe', 'resources/app.asar', 'resources/cetvia.ico', publisherFile]) assert.ok(plain(path.join(stage, file)).isFile());
await verifyFuses();
verifyTestSignature();
copy(path.join(source, 'scripts', acceptanceFile), path.join(stage, acceptanceFile));

async function prepareElectron() {
  const workspace = fs.mkdtempSync(path.join(path.dirname(stage), 'cetvia-builder-'));
  const app = path.join(workspace, 'app');
  const outputDirectory = path.join(workspace, 'build');
  const icon = path.join(source, 'build', 'icon.ico');
  const uiFiles = [
    'electron/main.cjs', 'electron/preload.cjs', 'electron/cetvia-local-paths.cjs',
    'electron/cetvia-launcher.cjs', 'electron/cetvia-chat-window.cjs', 'electron/cetvia-tray.cjs',
    'electron/cetvia-signature.cjs', 'electron/indicator.html', 'electron/danmaku.html', 'build/icon.ico',
    'electron/cetvia-qq-manager.cjs', 'electron/cetvia-qq-status.cjs',
    'electron/cetvia-external-send.cjs', 'electron/cetvia-external-controller.cjs', 'electron/cetvia-console-access.cjs',
    'electron/cetvia-starmap-manager.cjs', 'electron/cetvia-workspace.cjs',
  ];
  for (const file of uiFiles) copy(path.join(source, file), path.join(app, file));
  assert.ok(plain(path.join(source, 'dist', 'index.html')).isFile());
  fs.cpSync(path.join(source, 'dist'), path.join(app, 'dist'), { recursive: true, errorOnExist: true, force: false });
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({
    name: 'cetvia', description: 'Cetvia Desktop', author: 'Cetvia',
    version: productVersion, main: 'electron/main.cjs',
  }, null, 2) + '\n', { flag: 'wx' });

  assert.equal(require('electron-builder/package.json').version, builderVersion);
  const { build, Platform, Arch } = require('electron-builder');
  let packagedDirectory;
  await build({
    projectDir: app,
    targets: Platform.WINDOWS.createTarget('dir', Arch.x64),
    publish: 'never',
    config: {
      appId: 'io.cetvia.desktop',
      productName: 'Cetvia',
      electronVersion,
      electronDist: electronArchive,
      directories: { output: outputDirectory },
      asar: true,
      files: ['dist/**/*', ...uiFiles],
      extraResources: [{ from: icon, to: 'cetvia.ico' }],
      npmRebuild: false,
      win: { icon, signExecutable: false },
      electronFuses: {
        runAsNode: false,
        enableNodeOptionsEnvironmentVariable: false,
        enableNodeCliInspectArguments: false,
        enableEmbeddedAsarIntegrityValidation: true,
        onlyLoadAppFromAsar: true,
      },
      afterPack(context) { packagedDirectory = context.appOutDir; },
    },
  });
  assert.ok(packagedDirectory && path.dirname(packagedDirectory) === outputDirectory);
  for (const entry of fs.readdirSync(packagedDirectory)) {
    fs.renameSync(path.join(packagedDirectory, entry), path.join(stage, entry));
  }
  const asarPath = path.join(stage, 'resources', 'app.asar');
  const { extractFile } = require('@electron/asar');
  const appPackage = JSON.parse(extractFile(asarPath, 'package.json').toString('utf8'));
  assert.equal(appPackage.version, productVersion);
  assert.equal(appPackage.main, 'electron/main.cjs');
  assert.ok(extractFile(asarPath, appPackage.main).length && extractFile(asarPath, 'dist/index.html').length);
}

async function verifyFuses() {
  const { getCurrentFuseWire, FuseV1Options } = require('@electron/fuses');
  const { FuseState } = require('@electron/fuses/dist/constants');
  const wire = await getCurrentFuseWire(path.join(stage, 'Cetvia.exe'));
  for (const option of ['RunAsNode', 'EnableNodeOptionsEnvironmentVariable', 'EnableNodeCliInspectArguments']) {
    assert.equal(wire[FuseV1Options[option]], FuseState.DISABLE, option);
  }
  for (const option of ['EnableEmbeddedAsarIntegrityValidation', 'OnlyLoadAppFromAsar']) {
    assert.equal(wire[FuseV1Options[option]], FuseState.ENABLE, option);
  }
}

function verifyTestSignature() {
  const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
  run(powershell, ['-NoProfile', '-NonInteractive', '-Command',
    "$ErrorActionPreference='Stop'; " +
    "Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1'); " +
    "$signature=Get-AuthenticodeSignature -LiteralPath $env:CETVIA_SEAL_EXE; " +
    "$cert=[System.Security.Cryptography.X509Certificates.X509Certificate2]::new($env:CETVIA_SEAL_CERT); " +
    "if ($signature.SignatureType -ne 'Authenticode' -or $signature.Status -notin @('Valid','UnknownError','NotTrusted') " +
    "-or $signature.SignerCertificate.Thumbprint -ne $cert.Thumbprint -or $cert.Subject -ne 'CN=Cetvia Test Publisher') { exit 1 }"],
  { env: { ...process.env, CETVIA_SEAL_EXE: path.join(stage, 'Cetvia.exe'), CETVIA_SEAL_CERT: path.join(stage, publisherFile) } });
}

async function prepareDesktop() {
  await prepareElectron();
  for (const entry of coreManifest.files) {
    const relative = entry.path;
    assert.ok(typeof relative === 'string' && relative.split('/').every(part =>
      part && part !== '.' && part !== '..' && !/[\\:\x00-\x1f]/.test(part)) && !relative.startsWith('local/'));
    const input = path.join(core, relative);
    assert.equal(await hash(input), entry.sha256, relative);
    if (relative === 'runtime/dsh-win-x64.tar.gz' || relative === 'runtime/dsh-layer.json') continue;
    copy(input, path.join(stage, relative));
  }

  fs.mkdirSync(runtimeDir);
  run('tar.exe', ['-xf', path.join(core, 'runtime', 'dsh-win-x64.tar.gz'), '-C', runtimeDir]);
  assert.ok(plain(path.join(runtimeDir, 'node_modules/@deepseek-ai/dsh/lib/bin.js')).isFile());
  fs.writeFileSync(path.join(runtimeDir, '.cetvia-layer-sha256'), layer.sha256, { flag: 'wx' });
  fs.writeFileSync(path.join(stage, 'runtime', 'dsh-layer.json'), JSON.stringify({ ...layer, layout: 'expanded' }) + '\n', { flag: 'wx' });

  copy(path.join(source, 'docs', 'Cetvia桌面版使用说明.md'), path.join(stage, 'Cetvia桌面版使用说明.md'));
  for (const file of ['NOTICE.md', 'cetviabridge/cetviabridge.mjs', 'cetviabridge/qq-dialogue.mjs', 'cetviabridge/memory.mjs',
    'cetviabridge/qq-actions.mjs', 'cetviabridge/qq-local-state.mjs', 'cetviabridge/media-library.mjs', 'cetviabridge/local-tools.mjs',
    'cetviabridge/MEOW-MEMORY-LICENSE.txt', 'cetviabridge/roles/默认角色.md', 'scripts/test-cetvia-021.mjs',
    'scripts/test-cetvia-022.mjs', 'scripts/test-cetvia-023.mjs', 'scripts/test-cetvia-024.mjs', 'scripts/test-cetvia-025.mjs',
    'scripts/test-cetvia-026.mjs', 'electron/cetvia-starmap-manager.cjs', 'tests/cetvia-starmap-manager.test.cjs',
    'electron/cetvia-workspace.cjs', 'electron/cetvia-local-paths.cjs', 'tests/cetvia-workspace.test.cjs',
    'cetviabridge/starmap/starmap.js', 'cetviabridge/starmap/starmap-page.js',
    'cetviabridge/starmap/starmap-star-page.js', 'cetviabridge/starmap/starmap-galaxy-page.js',
    'cetviabridge/starmap/starmap-cluster-page.js', 'cetviabridge/starmap/embed.js',
    'cetviabridge/starmap/starmap-serve.mjs', 'cetviabridge/starmap/starmap-memory.mjs',
    'cetviabridge/starmap/starmap-serve.test.mjs',
    'scripts/verify-cetvia-navigation.mjs', 'scripts/verify-cetvia-chat-resume.mjs',
    'scripts/verify-cetvia-chat-026.mjs', 'scripts/verify-cetvia-local-026.mjs',
    'electron/cetvia-chat-window.cjs', 'electron/cetvia-launcher.cjs', 'tests/cetvia-chat-window.test.cjs', 'electron/cetvia-console-access.cjs',
    'tests/cetvia-console-access.test.cjs', 'electron/cetvia-external-send.cjs', 'tests/cetvia-external-send.test.cjs']) {
    copy(path.join(source, file), path.join(stage, file));
  }
  for (const file of ['QQ-连接和-cetviabridge.md', '本机记忆与星图.md', 'Cetvia-' + productVersion + ' 验收与复跑.md']) {
    copy(path.join(source, 'docs', file), path.join(stage, file));
  }
  copy(path.join(source, 'docs', 'Cetvia-0.2.3 验收与复跑.md'), path.join(stage, 'Cetvia-0.2.3 验收与复跑.md'));
  copy(path.join(source, 'docs', 'Cetvia-0.2.4 验收与复跑.md'), path.join(stage, 'Cetvia-0.2.4 验收与复跑.md'));
  copy(path.join(source, 'docs', 'Cetvia-0.2.5 验收与复跑.md'), path.join(stage, 'Cetvia-0.2.5 验收与复跑.md'));
  for (const file of ['dialogue.test.mjs', 'tail.test.mjs', 'server.test.mjs', 'public.test.mjs']) {
    const destination = path.join(stage, 'tools/chat', file);
    if (!fs.existsSync(destination)) copy(path.resolve(source, '../whale-framework/portable/chat', file), destination);
  }
  const existingTest = 'tools/integrated/existing-bridge.test.mjs';
  if (!fs.existsSync(path.join(stage, existingTest))) {
    copy(path.resolve(source, '../whale-framework/portable/integrated/existing-bridge.test.mjs'), path.join(stage, existingTest));
  }
  fs.mkdirSync(path.join(stage, 'verification-ui'));
  fs.cpSync(path.join(source, 'dist'), path.join(stage, 'verification-ui/dist'), { recursive: true, errorOnExist: true, force: false });
  fs.mkdirSync(path.join(stage, 'snowluma'));
  copy(path.join(source, 'docs', 'SnowLuma自行安装.md'), path.join(stage, 'snowluma', 'README.md'));
}

const runtimeRelative = 'runtime/' + path.basename(runtimeDir);
function* inventoryPaths(dir, prefix, skipDirectory) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  entries.sort((first, second) => first.name < second.name ? -1 : Number(first.name > second.name));
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    const relative = prefix + entry.name;
    assert.ok(!/^local(?:\/|$)/i.test(relative) && !/(?:^|\/)\.credentials|\.bak(?:-|$)/i.test(relative), relative);
    if (entry.isDirectory()) {
      assert.ok(plain(file).isDirectory(), relative);
      if (relative !== skipDirectory) yield* inventoryPaths(file, relative + '/', skipDirectory);
    } else {
      yield { file, relative };
    }
  }
}
async function inventoryFile({ file, relative }) {
  const [stat, resolved] = await Promise.all([fs.promises.lstat(file), fs.promises.realpath(file)]);
  assert.ok(stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && path.relative(file, resolved) === '', relative);
  return { path: relative, size: stat.size, sha256: await hash(file, stat.size) };
}
async function inventory(dir, prefix, skipDirectory) {
  const files = [];
  const batch = [];
  for (const entry of inventoryPaths(dir, prefix, skipDirectory)) {
    batch.push(entry);
    if (batch.length === 24) {
      files.push(...await Promise.all(batch.map(inventoryFile)));
      batch.length = 0;
    }
  }
  files.push(...await Promise.all(batch.map(inventoryFile)));
  return files;
}
const catalogue = 'runtime/dsh-files.json';
const dshFiles = await inventory(runtimeDir, runtimeRelative + '/');
fs.writeFileSync(path.join(stage, catalogue), JSON.stringify({ format: 1, files: dshFiles }) + '\n', { flag: 'wx' });
const files = await inventory(stage, '', runtimeRelative);
fs.writeFileSync(path.join(stage, 'manifest.json'), JSON.stringify({ format: 1, version: coreManifest.version,
  product: 'Cetvia', productVersion, desktop: { electron: electronVersion, builder: 'electron-builder@' + builderVersion, catalogue },
  files }, null, 2) + '\n', { flag: 'wx' });
const sevenZip = path.join(path.dirname(require.resolve('electron-winstaller/package.json')), 'vendor', '7z.exe');
run(sevenZip, ['a', '-tzip', '-mcu=on', '-mx=3', '-bsp0', output, ...fs.readdirSync(stage).sort()], { cwd: stage, stdio: 'inherit' });
const sha256 = await hash(output);
fs.writeFileSync(output + '.sha256', sha256 + '  ' + path.basename(output) + '\n', { flag: 'wx' });
console.log(JSON.stringify({ product: 'Cetvia', productVersion, electron: electronVersion,
  files: files.length + dshFiles.length, bytes: fs.statSync(output).size, sha256 }));
