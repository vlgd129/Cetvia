import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

const version = '0.2.2-rc.5';
const [directory, output, provenance = 'lockfile', ...extra] = process.argv.slice(2);
assert.ok(!extra.length && ['lockfile', 'installed'].includes(provenance) &&
  [directory, output].every(value => /^d:[\\/]/i.test(value ?? '')),
  'Usage: node build-dsh-layer.mjs <Windows npm installation> <new .tar.gz> [lockfile|installed]');
assert.ok(!existsSync(output));
assert.equal(path.relative(directory, realpathSync(directory)), '');
const modules = 'node_modules';
const dsh = modules + '/@deepseek-ai/dsh';
const pkg = JSON.parse(readFileSync(path.join(directory, dsh, 'package.json'), 'utf8'));
assert.equal(pkg.name, '@deepseek-ai/dsh');
assert.equal(pkg.version, version);
assert.ok(existsSync(path.join(directory, dsh, 'LICENSE')));
if (provenance === 'lockfile') {
  const lock = JSON.parse(readFileSync(path.join(directory, 'package-lock.json'), 'utf8'));
  assert.equal(lock.packages[dsh]?.version, version);
  assert.ok(/^sha512-/.test(lock.packages[dsh].integrity));
}

let files = 0;
function inspect(relative) {
  const file = path.join(directory, relative);
  const stat = lstatSync(file);
  if (stat.isDirectory()) {
    for (const name of readdirSync(file)) {
      assert.ok(!/[\\/:\x00-\x1f]/.test(name) && !/[ .]$/.test(name), relative + '/' + name);
      inspect(relative + '/' + name);
    }
  } else {
    assert.ok(stat.isFile() && stat.nlink === 1, relative);
    files++;
  }
}
const entries = provenance === 'lockfile' ? ['package.json', 'package-lock.json', modules] : [dsh];
for (const entry of entries) inspect(entry);
const tar = spawnSync('tar.exe', ['--format', 'pax', '--options', 'gzip:compression-level=1', '-czf', output,
  '-C', directory, ...entries], { encoding: 'utf8', windowsHide: true, timeout: 600000 });
assert.equal(tar.status, 0, tar.error?.message ?? tar.stderr);
console.log(JSON.stringify({ status: 'packaged', version, provenance, files, bytes: statSync(output).size }));
