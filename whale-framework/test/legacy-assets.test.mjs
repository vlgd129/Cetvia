import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspectDatabase, snapshotAssets } from '../src/legacy-assets.mjs';

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-assets-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const source = path.join(base, 'legacy'); fs.mkdirSync(source);
  return { base, source, destination: path.join(base, 'snapshot') };
}
test('online backup includes committed WAL rows and preserves archived records, IDs and exact persona bytes', async t => {
  const f = fixture(t), dbPath = path.join(f.source, 'memory.db');
  const writer = new DatabaseSync(dbPath);
  try {
    writer.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; CREATE TABLE fact(id INTEGER PRIMARY KEY, content TEXT, status TEXT); INSERT INTO fact VALUES(1,'约定','active'),(9,'旧版本','archived')");
    const raw = Buffer.from('\uFEFF# 小鲸\r\n完整人格不能静默截断。\r\n');
    fs.writeFileSync(path.join(f.source, 'persona.md'), raw);
    const before = fs.readFileSync(dbPath + '-wal');
    const manifest = await snapshotAssets({ ...f, sourceRoots: [f.source], assets: [
      { name: 'memory.db', source: dbPath, kind: 'sqlite' },
      { name: 'persona.md', source: path.join(f.source, 'persona.md'), kind: 'text' }
    ] });
    assert.equal(manifest.status, 'complete');
    assert.deepEqual(fs.readFileSync(path.join(f.destination, 'persona.md')), raw);
    assert.deepEqual(fs.readFileSync(dbPath + '-wal'), before);
    const copy = new DatabaseSync(path.join(f.destination, 'memory.db'), { readOnly: true });
    try { assert.deepEqual(copy.prepare('SELECT id,status FROM fact ORDER BY id').all().map(r => ({ ...r })), [{ id: 1, status: 'active' }, { id: 9, status: 'archived' }]); } finally { copy.close(); }
    assert.equal(fs.existsSync(path.join(f.destination, 'INCOMPLETE')), false);
  } finally { writer.close(); }
});
test('inspection neither creates a missing database nor modifies existing content', t => {
  const f = fixture(t), missing = path.join(f.source, 'missing.db');
  assert.throws(() => inspectDatabase(missing));
  assert.equal(fs.existsSync(missing), false);
});
test('refuses overwrites, in-place snapshots, traversal and duplicate output names before writing', async t => {
  const f = fixture(t), source = path.join(f.source, 'persona.md'); fs.writeFileSync(source, '小鲸');
  const opts = { sourceRoots: [f.source], assets: [{ source, name: 'persona.md', kind: 'text' }] };
  await assert.rejects(snapshotAssets({ ...opts, destination: f.source }), /已存在/);
  await assert.rejects(snapshotAssets({ ...opts, destination: path.join(f.source, 'snapshot') }), /以外/);
  await assert.rejects(snapshotAssets({ ...opts, destination: f.destination, assets: [{ source, name: '../escape.md', kind: 'text' }] }), /不安全/);
  await assert.rejects(snapshotAssets({ ...opts, destination: f.destination, assets: [...opts.assets, { ...opts.assets[0], name: 'PERSONA.md' }] }), /冲突/);
  assert.equal(fs.existsSync(f.destination), false);
});
test('corrupt SQLite stops migration and leaves an explicit incomplete marker', async t => {
  const f = fixture(t), source = path.join(f.source, 'bad.db'); fs.writeFileSync(source, 'not sqlite');
  await assert.rejects(snapshotAssets({ destination: f.destination, sourceRoots: [f.source], assets: [{ source, name: 'memory.db', kind: 'sqlite' }] }));
  assert.equal(fs.existsSync(path.join(f.destination, 'INCOMPLETE')), true);
  assert.equal(fs.existsSync(path.join(f.destination, 'manifest.json')), false);
  assert.equal(fs.readFileSync(source, 'utf8'), 'not sqlite');
});
