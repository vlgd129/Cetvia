import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const verify = fileURLToPath(new URL('../scripts/verify-qq-release.mjs', import.meta.url));
const drill = fileURLToPath(new URL('../scripts/drill-qq-state.mjs', import.meta.url));
const tar = process.platform === 'win32' ? 'tar.exe' : 'bsdtar';
const missingTar = spawnSync(tar, ['--version'], { windowsHide: true }).error?.code === 'ENOENT';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const payloadPath = 'src/example.js';
const before = 'fixture-before';
const after = 'fixture-after';
const newPath = 'scripts/new.mjs';
const unchangedPath = 'docs/unchanged.md';

function makeRoot(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'whale-release-test-'));
  t.after(() => {
    assert.match(path.relative(parent, fs.realpathSync.native(root)), /^whale-release-test-[a-zA-Z0-9]+$/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function write(root, relative, value) {
  const file = path.join(root, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, value);
  return file;
}

function recordHash(archive) {
  write(path.dirname(archive), path.basename(archive) + '.sha256',
    hash(fs.readFileSync(archive)) + '  ' + path.basename(archive) + '\n');
}

function packageFiles(root, staging, name, payloads) {
  const directory = path.join(root, staging);
  for (const [entry, data] of Object.entries(payloads)) write(directory, entry, data);
  const archive = path.join(root, name);
  const result = spawnSync(tar, ['-a', '-cf', archive, ...Object.keys(payloads)], {
    cwd: directory, encoding: 'utf8', windowsHide: true, timeout: 10_000
  });
  assert.equal(result.status, 0, result.stderr);
  recordHash(archive);
  return archive;
}

function makePackages(root, { brokenPayload = false, extraFile = false } = {}) {
  const name = 'whale-framework';
  const version = '1.2.3-rc.9';
  const pkg = { name, version, dependencies: { ws: '8.23.0' } };
  const lock = { name, version, lockfileVersion: 3, packages: { '': pkg } };
  const framework = packageFiles(root, 'framework', name + '-' + version + '.zip', {
    'README.md': 'fixture-framework',
    'docs/qq-gateway-release.md': 'fixture-doc',
    'package-lock.json': JSON.stringify(lock),
    'package.json': JSON.stringify(pkg),
    'scripts/start-qq-read-http.mjs': 'fixture-start',
    'src/gateway/read-http.mjs': 'fixture-gateway',
    ...Object.fromEntries(Array.from({ length: 36 }, (_, index) => ['test/fixture-' + index + '.mjs', 'fixture'])),
    ...(extraFile ? { 'data/private.json': '{}' } : {})
  });
  const bridgeVersion = '1.2.3-rc.7';
  const entries = [
    { path: payloadPath, before: hash(before), after: hash(after) },
    { path: newPath, before: null, after: hash('fixture-new') },
    { path: unchangedPath, before: hash('fixture-unchanged'), after: hash('fixture-unchanged') }
  ];
  const manifest = { kind: 'candidate-bridge-overlay', version: bridgeVersion, fileCount: entries.length, files: entries };
  const bridge = packageFiles(root, 'bridge', 'whale-bridge-update-' + bridgeVersion + '.zip', {
    'BRIDGE-UPDATE.md': 'fixture-guide',
    'bridge-overlay-manifest.json': JSON.stringify(manifest),
    [payloadPath]: brokenPayload ? 'fixture-drift' : after,
    [newPath]: 'fixture-new',
    [unchangedPath]: 'fixture-unchanged'
  });
  return ['--framework', framework, '--bridge', bridge];
}

function run(root, script, ...args) {
  return spawnSync(process.execPath, [script, ...args], {
    cwd: root, env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root },
    encoding: 'utf8', windowsHide: true, timeout: 20_000
  });
}

test('checks different release versions and detects partial deployment without writing to the target', { skip: missingTar }, t => {
  const root = makeRoot(t);
  const releases = makePackages(root);
  const target = path.join(root, 'target with a space');
  const installed = write(target, payloadPath, before);
  write(target, unchangedPath, 'fixture-unchanged');
  const checked = run(root, verify, ...releases, '--target', target);
  assert.equal(checked.status, 0, checked.stderr);
  const report = JSON.parse(checked.stdout);
  assert.equal(report.framework.version, '1.2.3-rc.9');
  assert.equal(report.framework.files, 42);
  assert.equal(report.bridge.version, '1.2.3-rc.7');
  assert.deepEqual(report.deployment, { status: 'ready', counts: { ready: 2, applied: 0, unchanged: 1, drifted: 0 } });
  assert.equal(fs.readFileSync(installed, 'utf8'), before);
  assert.equal(fs.existsSync(path.join(target, newPath)), false);

  write(target, payloadPath, after);
  const partial = run(root, verify, ...releases, '--target', target);
  assert.equal(partial.status, 2, partial.stderr);
  assert.equal(JSON.parse(partial.stdout).deployment.code, 'TARGET_PARTIAL_UPDATE');
  assert.equal(fs.readFileSync(installed, 'utf8'), after);
  assert.equal(fs.existsSync(path.join(target, newPath)), false);
  assert.ok(!fs.readdirSync(root).some(entry => entry.startsWith('whale-release-check-')));
});

test('checks an overlay payload independently of the outer checksum', { skip: missingTar }, t => {
  const root = makeRoot(t);
  const releases = makePackages(root, { brokenPayload: true });
  const result = run(root, verify, ...releases);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stderr).code, 'BRIDGE_PAYLOAD_CHECKSUM_MISMATCH');
  assert.doesNotMatch(result.stderr, /fixture-drift|example\.js/);

  fs.appendFileSync(releases[1], 'fixture-altered');
  const invalidChecksum = run(root, verify, ...releases);
  assert.equal(invalidChecksum.status, 2, invalidChecksum.stderr);
  assert.equal(JSON.parse(invalidChecksum.stderr).code, 'ARCHIVE_CHECKSUM_MISMATCH');
});

test('rejects a release carrying unexpected data even if its checksum is valid', { skip: missingTar }, t => {
  const root = makeRoot(t);
  const releases = makePackages(root, { extraFile: true });
  const result = run(root, verify, ...releases);
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stderr).code, 'FRAMEWORK_LAYOUT_INVALID');
});

test('drills recovery on synthetic state and cleans temporary files', t => {
  const root = makeRoot(t);
  const sentinel = write(root, 'do-not-touch.db', 'private fixture');
  const passed = run(root, drill);
  assert.equal(passed.status, 0, passed.stderr);
  assert.deepEqual(JSON.parse(passed.stdout), { status: 'passed', environment: 'synthetic',
    checks: ['interrupted-send-and-handoff', 'online-backup', 'failed-backup-and-corruption', 'restore-state'] });
  const refused = run(root, drill, '--database', sentinel);
  assert.equal(refused.status, 1, refused.stderr);
  assert.equal(JSON.parse(refused.stderr).phase, 'arguments');
  assert.equal(fs.readFileSync(sentinel, 'utf8'), 'private fixture');
  assert.deepEqual(fs.readdirSync(root), ['do-not-touch.db']);
  assert.doesNotMatch(passed.stdout + refused.stderr, /81001|fixture-send|fixture-inbox|do-not-touch/);
});
