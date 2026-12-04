import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
assert.deepEqual(process.argv.slice(2), ['--simulate'], 'Use --simulate; this command never contacts a real bridge.');
const installed = existsSync(path.join(root, 'tools/chat/server.mjs'));
const portable = installed ? path.join(root, 'tools') : path.resolve(root, '../whale-framework/portable');
const tests = [path.join(root, 'tests/cetvia-chat-window.test.cjs'),
  ...['tail', 'dialogue', 'server', 'public', 'stickers', 'sticker-delivery'].map(name => path.join(portable, 'chat', name + '.test.mjs')),
  path.join(portable, 'integrated/existing-bridge.test.mjs')];
assert.ok(tests.every(file => existsSync(file)), 'The release is missing its isolated chat acceptance tests.');
const parent = path.resolve(root, installed ? 'local/test-temp' : '../cetvia-isolated-tests');
assert.equal(path.relative(installed ? path.join(root, 'local') : path.resolve(root, '..'), parent),
  installed ? 'test-temp' : 'cetvia-isolated-tests', 'Keep fixtures in this installation or its development workspace.');
await mkdir(parent, { recursive: true });
assert.equal(path.relative(parent, await realpath(parent)), '');
const temp = await mkdtemp(path.join(parent, 'navigation-025-'));
try {
  const result = spawnSync(process.execPath, ['--test', ...tests], {
    windowsHide: true, stdio: 'inherit', env: { ...process.env, TEMP: temp, TMP: temp, CETVIA_TEST_TEMP: temp }, timeout: 120000,
  });
  process.exitCode = result.status ?? 1;
} finally {
  assert.match(path.relative(parent, await realpath(temp)), /^navigation-025-[^\\/]+$/);
  await rm(temp, { recursive: true });
}
