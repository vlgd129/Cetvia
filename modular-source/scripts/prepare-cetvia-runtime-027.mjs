import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { createRequire } from 'node:module';
import { mkdir, readFile, copyFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const [previousStage, emptyRuntime, reportFile, ...extra] = process.argv.slice(2);
assert.ok(!extra.length && [previousStage, emptyRuntime, reportFile].every(value => path.isAbsolute(value) && /^d:[\\/]/i.test(value)));
const previous = JSON.parse(await readFile(path.join(previousStage, 'runtime/dsh-files.json'), 'utf8'));
const layer = JSON.parse(await readFile(path.join(previousStage, 'runtime/dsh-layer.json'), 'utf8'));
assert.equal(layer.sha256, '44f8c0783914f85facdbd04e040d6212c414b3fd1f9899406c0bb19291362cab');
const prefix = 'runtime/dsh-runtime-' + layer.sha256.slice(0, 16) + '/';
const files = previous.files;
assert.ok(files.length > 90000 && files.every(file => file.path.startsWith(prefix)));
const topZod = prefix + 'node_modules/zod/';
const relativeTree = directory => files.filter(file => file.path.startsWith(directory)).map(file => ({
  path: file.path.slice(directory.length), size: file.size, sha256: file.sha256,
}));
const canonicalZod = relativeTree(topZod);
assert.ok(canonicalZod.length > 500);
const zodPackage = JSON.parse(await readFile(path.join(previousStage, topZod, 'package.json'), 'utf8'));
assert.equal(zodPackage.name, 'zod');
assert.equal(Object.keys(zodPackage.dependencies ?? {}).length, 0);
const zodDirectories = [...new Set(files.map(file => {
  const end = file.path.indexOf('/node_modules/zod/');
  return end < 0 ? null : file.path.slice(0, end + '/node_modules/zod/'.length);
}).filter(Boolean))].filter(directory => directory !== topZod);
const scopedZods = zodDirectories.filter(directory => new RegExp('^' + prefix + 'node_modules/@deepseek-ai/[^/]+/node_modules/zod/$').test(directory));
assert.ok(scopedZods.length > 50);
const scopedCanonical = scopedZods[0];
const scopedTree = relativeTree(scopedCanonical);
const scopedManifest = JSON.parse(await readFile(path.join(previousStage, scopedCanonical, 'package.json'), 'utf8'));
assert.equal(scopedManifest.version, '4.6.6');
assert.equal(Object.keys(scopedManifest.dependencies ?? {}).length, 0);
const deduplicated = scopedZods.filter(directory => JSON.stringify(relativeTree(directory)) === JSON.stringify(scopedTree));
assert.equal(deduplicated.length, scopedZods.length);
const omitted = [];
const selected = [];
for (const entry of files) {
  const relative = entry.path.slice(prefix.length);
  let reason;
  if (deduplicated.some(directory => entry.path.startsWith(directory))) reason = 'byte-identical-nested-zod-resolves-to-scope';
  else if (/\.map$|\.pdb$/i.test(relative)) reason = 'source-map-or-debug-symbol';
  else if (/\/(?:test|tests|__tests__)\/|(?:^|\/)[^/]+\.(?:test|spec)\.[^/]+$/i.test(relative)) reason = 'development-only-tests';
  else if (relative.startsWith('node_modules/node-pty/prebuilds/win32-arm64/')) reason = 'non-target-arm64-native';
  if (reason) omitted.push({ ...entry, reason });
  else selected.push({ entry, relative });
}
const scopedTarget = 'node_modules/@deepseek-ai/node_modules/zod/';
for (const file of files.filter(file => file.path.startsWith(scopedCanonical))) {
  const relative = scopedTarget + file.path.slice(scopedCanonical.length);
  if (!/\.map$|\.pdb$/i.test(relative) && !/\/(?:test|tests|__tests__)\/|(?:^|\/)[^/]+\.(?:test|spec)\.[^/]+$/i.test(relative)) selected.push({ entry: file, relative });
}
await mkdir(emptyRuntime, { recursive: false });
async function hash(file) { const sum = createHash('sha256'); for await (const bytes of createReadStream(file)) sum.update(bytes); return sum.digest('hex'); }
let copied = 0;
for (let offset = 0; offset < selected.length; offset += 32) {
  await Promise.all(selected.slice(offset, offset + 32).map(async ({ entry, relative }) => {
    const source = path.join(previousStage, entry.path);
    assert.equal((await stat(source)).size, entry.size);
    assert.equal(await hash(source), entry.sha256, entry.path);
    const target = path.join(emptyRuntime, relative);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(source, target);
    copied++;
  }));
  if (offset % 3200 === 0) console.log(JSON.stringify({ status: 'copying-runtime', copied, total: selected.length }));
}
const content = selected.map(({ entry, relative }) => ({ path: relative, size: entry.size, sha256: entry.sha256 }));
for (const directory of deduplicated) {
  const caller = path.join(emptyRuntime, directory.slice(prefix.length).split('/node_modules/zod/')[0], 'package.json');
  const resolved = createRequire(caller).resolve('zod/package.json');
  assert.equal(path.relative(path.join(emptyRuntime, scopedTarget, 'package.json'), resolved), '', 'Nested import must resolve to the byte-identical scoped copy');
  assert.equal(JSON.parse(await readFile(resolved, 'utf8')).version, scopedManifest.version);
}
const report = { format: 1, sourceLayerSha256: layer.sha256, sourceFiles: files.length,
  sourceBytes: files.reduce((sum, file) => sum + file.size, 0), files: content.length,
  bytes: content.reduce((sum, file) => sum + file.size, 0),
  deduplicatedZodDirectories: deduplicated.length, canonicalZodVersion: zodPackage.version, scopedZodVersion: scopedManifest.version,
  omittedByReason: Object.fromEntries([...new Set(omitted.map(file => file.reason))].map(reason => [reason, {
    files: omitted.filter(file => file.reason === reason).length,
    bytes: omitted.filter(file => file.reason === reason).reduce((sum, file) => sum + file.size, 0),
  }])),
  preserved: ['DSH CLI and all runtime modules', 'DeepSeek sign-in web frontend', 'LibreOffice native and WASM', 'image and speech native dependencies', 'licenses and type definitions'],
};
await writeFile(reportFile, JSON.stringify(report, null, 2));
await writeFile(path.join(path.dirname(reportFile), 'runtime-files-027.json'), JSON.stringify({ format: 1, files: content }));
console.log(JSON.stringify({ status: 'prepared', ...report }));
