import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
assert.deepEqual(process.argv.slice(2), ['--simulate']);
const installed = existsSync(path.join(root, 'app-core/chat/server.mjs'));
const portable = installed ? path.join(root, 'app-core') : path.resolve(root, '../whale-framework/portable');
const tests = [
  ...['cetvia-chat-window', 'cetvia-starmap-manager', 'cetvia-workspace', 'cetvia-onboarding', 'cetvia-startup-services', 'cetvia-launcher'].map(name => path.join(root, 'tests', name + '.test.cjs')),
  path.join(root, 'cetviabridge/starmap/starmap-serve.test.mjs'),
  ...['tail', 'dialogue', 'server', 'public', 'stickers', 'sticker-delivery'].map(name => path.join(portable, 'chat', name + '.test.mjs')),
  ...['existing-bridge', 'dialogue', 'runtime'].map(name => path.join(portable, 'integrated', name + '.test.mjs')),
];
assert.ok(tests.every(file => existsSync(file)), 'Development acceptance files are incomplete');
const parent = path.resolve(root, installed ? 'local/test-temp' : '../cetvia-isolated-tests');
await mkdir(parent, { recursive: true });
assert.equal(path.relative(parent, await realpath(parent)), '');
const temp = await mkdtemp(path.join(parent, 'features-027-'));
try {
  const result = spawnSync(process.execPath, ['--test', ...tests], { windowsHide: true, stdio: 'inherit',
    env: { ...process.env, TEMP: temp, TMP: temp, CETVIA_TEST_TEMP: temp, CETVIA_TEST_NODE_EXE: installed ? path.join(root, 'runtime/node.exe') : process.execPath }, timeout: 180000 });
  process.exitCode = result.status ?? 1;
} finally {
  assert.match(path.relative(parent, await realpath(temp)), /^features-027-[^\\/]+$/);
  await rm(temp, { recursive: true, maxRetries: 3, retryDelay: 50 });
}
