import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, rm, rmdir, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../scripts/validate-qq-entry-profiles.mjs', import.meta.url));

function profiles() {
  return {
    schemaVersion: 1,
    dsh: { baseUrl: 'http://127.0.0.1:3080', memoryPath: 'D:\\fixture-memory\\memory.db' },
    entries: [
      { id: 'main-entry', accountId: '948231', oneBotPort: 3001, gatewayPort: 3222, consolePort: 3100,
        stateDir: 'D:\\fixture-whale\\primary', sessionNamespace: 'primary-session', routeNamespace: 'primary-tools' },
      { id: 'second-entry', accountId: '948232', oneBotPort: 3002, gatewayPort: 3223, consolePort: 3101,
        stateDir: 'D:\\fixture-whale\\secondary', sessionNamespace: 'secondary-session', routeNamespace: 'secondary-tools' }
    ]
  };
}

async function manifestFile(t, manifest) {
  const directory = path.resolve(os.tmpdir(), 'whale-qq-entry-profiles-' + randomUUID());
  await mkdir(directory);
  const file = path.join(directory, 'profiles.json');
  t.after(async () => {
    await rm(file, { force: true });
    await rmdir(directory);
  });
  await writeFile(file, JSON.stringify(manifest), { flag: 'wx' });
  return file;
}

async function expectInvalid(t, manifest, code) {
  const file = await manifestFile(t, manifest);
  await assert.rejects(run(process.execPath, [cli, '--manifest', file]), error => {
    assert.equal(error.code, 1);
    assert.equal(error.stdout, '');
    assert.deepEqual(JSON.parse(error.stderr), { status: 'invalid', configurationOnly: true, code });
    return true;
  });
}

test('checks two planned entries sharing DSH without contacting services or reading configured paths', async t => {
  const file = await manifestFile(t, profiles());
  const { stdout, stderr } = await run(process.execPath, [cli, '--manifest', file]);
  assert.equal(stderr, '');
  assert.deepEqual(JSON.parse(stdout), { status: 'valid', configurationOnly: true, entryCount: 2, sharedDsh: true });
});

test('rejects shared entry identity, account, session and tool routing', async t => {
  const cases = [
    ['id', 'DUPLICATE_QQ_ENTRY_ID'],
    ['accountId', 'DUPLICATE_QQ_ENTRY_ACCOUNT'],
    ['sessionNamespace', 'DUPLICATE_QQ_SESSION_NAMESPACE'],
    ['routeNamespace', 'DUPLICATE_QQ_ROUTE_NAMESPACE']
  ];
  for (const [field, code] of cases) {
    const manifest = profiles();
    manifest.entries[1][field] = manifest.entries[0][field];
    await expectInvalid(t, manifest, code);
  }
});

test('detects port collisions across HTTP, OneBot, console and DSH roles', async t => {
  const manifest = profiles();
  manifest.entries[1].oneBotPort = manifest.entries[0].consolePort;
  await expectInvalid(t, manifest, 'QQ_ENTRY_PORT_CONFLICT');
  manifest.entries[1].oneBotPort = 3080;
  await expectInvalid(t, manifest, 'QQ_ENTRY_PORT_CONFLICT');
});

test('checks Windows paths for case-insensitive overlap and protects shared memory placement', async t => {
  const manifest = profiles();
  manifest.entries[1].stateDir = 'd:/fixture-whale/PRIMARY/another';
  await expectInvalid(t, manifest, 'QQ_ENTRY_STATE_PATH_CONFLICT');
  manifest.entries[1].stateDir = 'D:\\fixture-memory';
  await expectInvalid(t, manifest, 'QQ_ENTRY_STATE_PATH_CONFLICT');
  manifest.entries[1].stateDir = 'D:\\fixture-whale\\..\\secondary';
  await expectInvalid(t, manifest, 'INVALID_QQ_ENTRY_STATE_PATH');
});

test('refuses unexpected fields and unsafe DSH descriptors', async t => {
  const manifest = profiles();
  manifest.entries[0].token = 'private-placeholder';
  await expectInvalid(t, manifest, 'INVALID_QQ_ENTRY_PROFILE');
  delete manifest.entries[0].token;
  manifest.dsh.baseUrl = 'http://not-local.invalid:3080';
  await expectInvalid(t, manifest, 'INVALID_DSH_ENDPOINT');
  manifest.dsh.baseUrl = 'http://127.0.0.1:3080';
  manifest.dsh.memoryPath = '\\\\remote\\data\\memory.db';
  await expectInvalid(t, manifest, 'INVALID_DSH_MEMORY_PATH');
});
