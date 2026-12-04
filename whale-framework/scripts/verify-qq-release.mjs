import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const MANIFEST = 'bridge-overlay-manifest.json';
const BRIDGE_GUIDE = 'BRIDGE-UPDATE.md';
const SHA256 = /^[a-f0-9]{64}$/i;
const VERSION = /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?$/i;
const FILE_SIZE_LIMIT = 32 * 1024 * 1024;
const ENTRY_LIMIT = 500;
const FRAMEWORK_ROOT_FILES = new Set(['README.md', 'package.json', 'package-lock.json']);
const FRAMEWORK_DIRS = new Set(['src', 'scripts', 'docs', 'test', 'fixtures']);
const BRIDGE_ROOT_FILES = new Set(['.gitignore', 'package.json', 'package-lock.json', 'start.bat']);
const BRIDGE_DIRS = new Set(['docs', 'scripts', 'src']);
const FRAMEWORK_TYPES = new Set(['.mjs', '.js', '.ps1', '.json', '.md', '.html', '.css', '.png']);
const BRIDGE_TYPES = new Set(['.bat', '.css', '.html', '.js', '.json', '.md', '.mjs', '.ps1', '.ts']);
const DSH_MODE_PLUGIN = 'plugins/qq-mode-console/lib/index.js';
const WINDOWS_DEVICE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i;

class Refusal extends Error {
  constructor(code, check) {
    super(code);
    this.code = code;
    this.check = check;
  }
}

function requireCheck(condition, code, check) {
  if (!condition) throw new Refusal(code, check);
}

const hash = data => createHash('sha256').update(data).digest('hex');

function statOf(file, check) {
  try { return fs.lstatSync(file, { throwIfNoEntry: false }); }
  catch { throw new Refusal('FILE_UNREADABLE', check); }
}

function readFile(file, limit, check, stat = statOf(file, check)) {
  requireCheck(stat?.isFile() && !stat.isSymbolicLink(), 'PLAIN_FILE_REQUIRED', check);
  requireCheck(stat.size <= limit, 'FILE_TOO_LARGE', check);
  try {
    const bytes = fs.readFileSync(file);
    requireCheck(bytes.length === stat.size, 'FILE_CHANGED_DURING_CHECK', check);
    return bytes;
  } catch (error) {
    if (error instanceof Refusal) throw error;
    throw new Refusal('FILE_UNREADABLE', check);
  }
}

function parseJson(bytes, code, check) {
  try { return JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { throw new Refusal(code, check); }
}

function withZip(file, expectedStem, check, inspect) {
  const name = path.basename(file);
  const version = name.slice(expectedStem.length, -4);
  requireCheck(name.startsWith(expectedStem) && name.endsWith('.zip') && VERSION.test(version), 'RELEASE_NAME_INVALID', check);
  const sidecar = readFile(file + '.sha256', 1024, check).toString('utf8').replace(/^\uFEFF/, '').trim();
  const digest = /^([a-f0-9]{64}) +\*?([^/\\]+)$/i.exec(sidecar);
  requireCheck(digest?.[2] === name, 'CHECKSUM_FILE_INVALID', check);
  const bytes = readFile(file, FILE_SIZE_LIMIT, check);
  requireCheck(hash(bytes) === digest[1].toLowerCase(), 'ARCHIVE_CHECKSUM_MISMATCH', check);
  requireCheck(bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04])), 'ZIP_REQUIRED', check);
  // bsdtar needs a seekable ZIP to handle this release's first entries on Windows.
  // Verify a private copy of the checked bytes so tar never reopens the input path.
  const temporary = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'whale-release-check-'));
  const copy = path.join(temporary, 'payload.zip');
  try {
    fs.writeFileSync(copy, bytes, { flag: 'wx', mode: 0o600 });
    return inspect(zipContents(copy, version, check));
  } finally {
    if (fs.existsSync(copy)) fs.unlinkSync(copy);
    fs.rmdirSync(temporary);
  }
}

function zipContents(file, version, check) {
  const tar = process.platform === 'win32' ? 'tar.exe' : 'bsdtar';
  const archive = (...args) => {
    const result = spawnSync(tar, args, {
      maxBuffer: FILE_SIZE_LIMIT, timeout: 30_000, windowsHide: true
    });
    requireCheck(!result.error || result.error.code !== 'ENOENT', 'BSDTAR_REQUIRED', check);
    requireCheck(result.status === 0, 'ARCHIVE_READ_FAILED', check);
    return result.stdout;
  };
  const lines = output => output.toString('utf8').replace(/\r?\n$/, '').split(/\r?\n/);
  const names = lines(archive('-tf', file));
  const verbose = lines(archive('-tvf', file));
  requireCheck(names.length <= ENTRY_LIMIT + 2 && verbose.length === names.length &&
    verbose.every(line => line.startsWith('-')), 'ARCHIVE_ENTRY_TYPE_INVALID', check);
  requireCheck(names.every(safeName) && new Set(names.map(name => name.toLowerCase())).size === names.length,
    'ARCHIVE_ENTRY_PATH_INVALID', check);
  const fileNames = new Set(names.map(name => name.toLowerCase()));
  requireCheck(names.every(name => name.toLowerCase().split('/').slice(0, -1).every((_, i, parts) =>
    !fileNames.has(parts.slice(0, i + 1).join('/')))), 'ARCHIVE_ENTRY_PATH_COLLISION', check);
  return { version, names, extract: name => archive('-xOf', file, '--', name) };
}

function safeName(name) {
  return name.length <= 240 && name.split('/').every(part => /^[a-z0-9_.-]+$/i.test(part) &&
    !part.endsWith('.') && !WINDOWS_DEVICE.test(part));
}

function scopedPath(name, roots, dirs, extensions) {
  const slash = name.indexOf('/');
  return slash === -1 ? roots.has(name) : dirs.has(name.slice(0, slash)) && extensions.has(path.extname(name)) &&
    name.split('/').every(part => !part.startsWith('.') && part !== 'node_modules');
}

function verifyFramework(file) {
  const check = 'framework';
  return withZip(file, 'whale-framework-', check, inspectFramework);
}

function inspectFramework(archive) {
  const check = 'framework';
  requireCheck(archive.names.every(name => scopedPath(name, FRAMEWORK_ROOT_FILES, FRAMEWORK_DIRS, FRAMEWORK_TYPES)) &&
    [...FRAMEWORK_ROOT_FILES, 'scripts/start-qq-read-http.mjs', 'src/gateway/read-http.mjs', 'docs/qq-gateway-release.md']
      .every(name => archive.names.includes(name)), 'FRAMEWORK_LAYOUT_INVALID', check);
  const pkg = parseJson(archive.extract('package.json'), 'FRAMEWORK_PACKAGE_INVALID', check);
  const lock = parseJson(archive.extract('package-lock.json'), 'FRAMEWORK_LOCK_INVALID', check);
  const rootLock = lock?.packages?.[''];
  requireCheck(pkg?.name === 'whale-framework' && pkg.version === archive.version &&
    lock?.name === pkg.name && lock.version === pkg.version && lock.lockfileVersion === 3 &&
    rootLock?.name === pkg.name && rootLock.version === pkg.version, 'FRAMEWORK_VERSION_OR_LOCK_MISMATCH', check);
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']) {
    const pairs = value => JSON.stringify(Object.entries(value ?? {}).sort());
    requireCheck(pairs(pkg[field]) === pairs(rootLock[field]), 'FRAMEWORK_VERSION_OR_LOCK_MISMATCH', check);
  }
  return { status: 'verified', version: archive.version, files: archive.names.length };
}

function verifyBridge(file) {
  const check = 'bridge';
  return withZip(file, 'whale-bridge-update-', check, inspectBridge);
}

function inspectBridge(archive) {
  const check = 'bridge';
  requireCheck(archive.names.includes(MANIFEST) && archive.names.includes(BRIDGE_GUIDE), 'BRIDGE_LAYOUT_INVALID', check);
  const manifest = parseJson(archive.extract(MANIFEST), 'BRIDGE_MANIFEST_INVALID', check);
  requireCheck(manifest?.kind === 'candidate-bridge-overlay' && manifest.version === archive.version &&
    Array.isArray(manifest.files) && manifest.files.length > 0 && manifest.fileCount === manifest.files.length &&
    archive.names.length === manifest.files.length + 2, 'BRIDGE_MANIFEST_INVALID', check);
  const files = new Set(archive.names.filter(name => name !== MANIFEST && name !== BRIDGE_GUIDE));
  const entries = [];
  for (const item of manifest.files) {
    const filename = item?.path;
    requireCheck(typeof filename === 'string' && (filename === DSH_MODE_PLUGIN ||
      scopedPath(filename, BRIDGE_ROOT_FILES, BRIDGE_DIRS, BRIDGE_TYPES)) && files.delete(filename) &&
      (item.before === null || typeof item.before === 'string' && SHA256.test(item.before)) &&
      typeof item.after === 'string' && SHA256.test(item.after), 'BRIDGE_MANIFEST_INVALID', check);
    const after = item.after.toLowerCase();
    requireCheck(hash(archive.extract(filename)) === after, 'BRIDGE_PAYLOAD_CHECKSUM_MISMATCH', check);
    entries.push({ filename, before: item.before?.toLowerCase() ?? null, after });
  }
  return { entries, report: { status: 'verified', version: archive.version, files: entries.length } };
}

function targetFile(root, relative) {
  const check = 'deployment';
  let current = root;
  const parts = relative.split('/');
  for (const [index, name] of parts.entries()) {
    current = path.join(current, name);
    const stat = statOf(current, check);
    if (!stat) return null;
    requireCheck(!stat.isSymbolicLink(), 'TARGET_LINK_REFUSED', check);
    if (index === parts.length - 1) {
      requireCheck(stat.isFile() && stat.nlink === 1, 'TARGET_FILE_TYPE_INVALID', check);
      return hash(readFile(current, FILE_SIZE_LIMIT, check, stat));
    }
    requireCheck(stat.isDirectory(), 'TARGET_FILE_TYPE_INVALID', check);
  }
  return null;
}

function preflightTarget(target, entries) {
  const check = 'deployment';
  const stat = statOf(target, check);
  requireCheck(stat?.isDirectory() && !stat.isSymbolicLink(), 'PLAIN_TARGET_DIRECTORY_REQUIRED', check);
  requireCheck(path.relative(target, fs.realpathSync.native(target)) === '', 'TARGET_LINK_REFUSED', check);
  const counts = { ready: 0, applied: 0, unchanged: 0, drifted: 0 };
  for (const { filename, before, after } of entries) {
    const current = targetFile(target, filename);
    if (current === before && current === after) counts.unchanged++;
    else if (current === before) counts.ready++;
    else if (current === after) counts.applied++;
    else counts.drifted++;
  }
  if (counts.drifted) return { status: 'drifted', code: 'TARGET_BASELINE_DRIFT', counts };
  if (counts.applied && counts.ready) return { status: 'partially-applied', code: 'TARGET_PARTIAL_UPDATE', counts };
  return { status: counts.applied ? 'already-applied' : 'ready', counts };
}

try {
  const { values } = parseArgs({ options: {
    framework: { type: 'string' }, bridge: { type: 'string' }, target: { type: 'string' }
  } });
  requireCheck(values.framework && values.bridge && (values.target === undefined || values.target.trim()),
    'FRAMEWORK_AND_BRIDGE_ZIPS_REQUIRED', 'arguments');
  const framework = verifyFramework(path.resolve(values.framework));
  const bridge = verifyBridge(path.resolve(values.bridge));
  const deployment = values.target ? preflightTarget(path.resolve(values.target), bridge.entries) : { status: 'not-checked' };
  const blocked = deployment.code !== undefined;
  console.log(JSON.stringify({ status: blocked ? 'blocked' : 'verified', readOnly: true,
    framework, bridge: bridge.report, deployment }, null, 2));
  if (blocked) process.exitCode = 2;
} catch (error) {
  const refusal = error instanceof Refusal ? error : new Refusal('RELEASE_CHECK_FAILED', 'arguments-or-io');
  console.error(JSON.stringify({ status: 'failed', readOnly: true, code: refusal.code, check: refusal.check }));
  process.exitCode = refusal.check === 'arguments' || refusal.code === 'BSDTAR_REQUIRED' || !(error instanceof Refusal) ? 1 : 2;
}
