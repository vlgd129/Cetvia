import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
assert.deepEqual(process.argv.slice(2), ['--simulate'], 'Use --simulate; this command never contacts a real bridge.');
const tests = [path.join(root, 'tests/cetvia-console-access.test.cjs'),
  existsSync(path.join(root, 'tools/chat/dialogue.test.mjs')) ? path.join(root, 'tools/chat/dialogue.test.mjs')
    : path.resolve(root, '../whale-framework/portable/chat/dialogue.test.mjs')];
const parent = path.resolve(root, '..', 'cetvia-isolated-tests');
assert.match(parent, /^d:[\\/]/i, 'Keep acceptance fixtures on D:.');
await mkdir(parent, { recursive: true });
assert.equal(path.relative(parent, await realpath(parent)), '');
const temp = await mkdtemp(path.join(parent, 'delivery-024-'));
try {
  const result = spawnSync(process.execPath, ['--test', ...tests], {
    windowsHide: true, stdio: 'inherit', env: { ...process.env, TEMP: temp, TMP: temp, CETVIA_TEST_TEMP: temp }, timeout: 120000,
  });
  process.exitCode = result.status ?? 1;
} finally {
  assert.match(path.relative(parent, await realpath(temp)), /^delivery-024-[^\\/]+$/);
  await rm(temp, { recursive: true });
}
