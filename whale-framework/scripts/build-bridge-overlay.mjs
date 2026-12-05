import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const manifestName = 'bridge-overlay-manifest.json';
const version = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;
const rootFiles = new Set(['.gitignore', 'package.json', 'package-lock.json', 'start.bat']);
const codeRoots = new Set(['docs', 'scripts', 'src']);
const dshModePlugin = 'plugins/qq-mode-console/lib/index.js';
const fileTypes = new Set(['.bat', '.css', '.html', '.js', '.json', '.md', '.mjs', '.ps1', '.ts']);
const hash = bytes => createHash('sha256').update(bytes).digest('hex').toUpperCase();

function checkedPath(relative) {
  const parts = relative.split('/');
  const inScope = parts.length === 1 ? rootFiles.has(relative) :
    codeRoots.has(parts[0]) && fileTypes.has(path.extname(relative));
  assert.ok((inScope || relative === dshModePlugin) && parts.every(part => /^[a-zA-Z0-9_.-]+$/.test(part) && !part.endsWith('.') &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)), `Invalid bridge code path: ${relative}`);
  return relative;
}

function readCode(root, relative) {
  const parts = relative.split('/');
  let full = root;
  for (const [index, part] of parts.entries()) {
    full = path.join(full, part);
    const stat = fs.lstatSync(full, { throwIfNoEntry: false });
    if (!stat) return null;
    assert.ok(!stat.isSymbolicLink(), `Linked bridge code path: ${relative}`);
    if (index < parts.length - 1) assert.ok(stat.isDirectory(), `Invalid bridge code directory: ${relative}`);
    else assert.ok(stat.isFile() && stat.nlink === 1, `Invalid bridge code file: ${relative}`);
  }
  return fs.readFileSync(full);
}

function tar(args, cwd) {
  const binary = process.platform === 'win32' ? 'tar.exe' : 'bsdtar';
  const result = spawnSync(binary, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  assert.equal(result.status, 0, `ZIP operation failed (${result.error?.code ?? result.status})`);
  return result.stdout;
}

function build([candidateInput, baseManifest, baselineInput, outputInput, ...extraPaths]) {
  assert.ok(candidateInput && baseManifest && baselineInput && outputInput?.endsWith('.zip'),
    'Usage: node build-bridge-overlay.mjs <candidate-dir> <previous-manifest> <baseline-dir> <output.zip> [additional-code-path ...]');
  const candidate = fs.realpathSync.native(candidateInput);
  const baseline = fs.realpathSync.native(baselineInput);
  assert.notEqual(path.relative(candidate, baseline), '', 'Candidate and baseline must be different');
  const directory = fs.realpathSync.native(path.dirname(path.resolve(outputInput)));
  const output = path.join(directory, path.basename(outputInput));
  assert.ok(!fs.existsSync(output), 'Output already exists');

  const previous = JSON.parse(fs.readFileSync(baseManifest, 'utf8').replace(/^\uFEFF/, ''));
  assert.equal(previous.kind, 'candidate-bridge-overlay');
  assert.equal(previous.fileCount, previous.files.length);
  const previousFiles = new Map(previous.files.map(entry => [checkedPath(entry.path), entry.before]));
  const wanted = [...previousFiles.keys(), ...extraPaths.map(checkedPath)].sort();
  assert.ok(wanted.length > 0 && wanted.length <= 500 && previousFiles.size === previous.fileCount &&
    new Set(wanted.map(file => file.toLowerCase())).size === wanted.length, 'Invalid or duplicate bridge code paths');

  const staging = fs.mkdtempSync(path.join(directory, '.whale-bridge-build-'));
  try {
    const entries = wanted.map(relative => {
      const old = readCode(baseline, relative);
      const next = readCode(candidate, relative);
      const before = old ? hash(old) : null;
      if (previousFiles.has(relative)) assert.equal(before, previousFiles.get(relative)?.toUpperCase() ?? null,
        `Baseline code changed: ${relative}`);
      assert.ok(next, `Candidate code missing: ${relative}`);
      const destination = path.join(staging, relative);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, next, { flag: 'wx' });
      return { path: relative, before, after: hash(next) };
    });
    fs.writeFileSync(path.join(staging, manifestName), JSON.stringify({ version, kind: 'candidate-bridge-overlay',
      fileCount: entries.length, files: entries }, null, 2) + '\n', { flag: 'wx' });
    fs.writeFileSync(path.join(staging, 'BRIDGE-UPDATE.md'), `# Cetvia 桥接候选更新包 ${version}\n\n` +
      '更新现有 QQ 桥接代码。正式对话继续使用现有 DSH。先在隔离环境安装和验收。\n\n' +
      '解压后阅读 [固定 QQ 网关说明](docs/fixed-qq-gateway.md)。安装前可用 `node scripts/rehearse-bridge-overlay.mjs --preflight <解压目录> <桥接目录>` 检查清单中的安装前指纹。演练时省略 `--preflight` 并指定隔离桥接副本。\n', { flag: 'wx' });
    const archive = path.join(staging, 'payload.zip');
    const archiveEntries = [...wanted, manifestName, 'BRIDGE-UPDATE.md'].sort();
    tar(['-a', '-cf', archive, ...archiveEntries], staging);
    assert.deepEqual(tar(['-tf', archive], staging).trim().split(/\r?\n/).sort(), archiveEntries, 'Archive content mismatch');
    const sha256 = hash(fs.readFileSync(archive)).toLowerCase();
    fs.linkSync(archive, output);
    return { version, status: 'packaged', files: entries.length, sha256 };
  } finally {
    const relative = path.relative(directory, fs.realpathSync.native(staging));
    assert.match(relative, /^\.whale-bridge-build-[a-zA-Z0-9]+$/);
    fs.rmSync(staging, { recursive: true, force: true });
  }
}

try { console.log(JSON.stringify(build(process.argv.slice(2)))); }
catch (error) { console.error(error.message); process.exitCode = 1; }
