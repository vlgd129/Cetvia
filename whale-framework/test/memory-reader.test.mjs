import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { snapshotAssets } from '../src/legacy-assets.mjs';
import { MemoryReader } from '../src/memory-reader.mjs';

async function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-reader-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const source = path.join(base, 'source'); fs.mkdirSync(source);
  const meowFile = path.join(source, 'meow.db'), starFile = path.join(source, 'star.db');
  const db = new DatabaseSync(meowFile);
  for (const name of ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']) db.exec(`CREATE TABLE ${name}(id INTEGER PRIMARY KEY, content TEXT,status TEXT,importance INTEGER)`);
  db.exec("INSERT INTO fact VALUES(1,'约定一起看海','active',4),(2,'旧地址已经失效','archived',4)"); db.close();
  const star = new DatabaseSync(starFile);
  star.exec("CREATE TABLE memories(id INTEGER PRIMARY KEY,scope TEXT,content TEXT,importance INTEGER); INSERT INTO memories VALUES(8,'owner','约定一起看海',4),(9,'owner','旧地址已经失效',4),(10,'group:123','群里的秘密约定',4),(11,'self','小鲸想看星星',2)"); star.close();
  const persona = '# 小鲸\r\n' + '人格不能截断。'.repeat(1000), notebook = '答应过的事不能省略。';
  fs.writeFileSync(path.join(source, 'persona.md'), persona); fs.writeFileSync(path.join(source, 'note.md'), notebook);
  const directory = path.join(base, 'snapshot');
  await snapshotAssets({ destination: directory, sourceRoots: [source], configuration: { activeRole: '小鲸' }, assets: [
    { source: meowFile, name: 'memory/meow.db', kind: 'sqlite' },
    { source: starFile, name: 'memory/starmap.db', kind: 'sqlite' },
    { source: path.join(source, 'persona.md'), name: 'personas/小鲸.md', kind: 'text' },
    { source: path.join(source, 'note.md'), name: 'memory/notebook.md', kind: 'text' }
  ] });
  return { directory, persona, notebook };
}
test('keeps full persona and notebook, rebuilds keyword recall, deduplicates and preserves source IDs', async t => {
  const f = await fixture(t), reader = new MemoryReader({ directory: f.directory, audience: 'owner' });
  try {
    assert.equal(reader.identity.persona, f.persona); assert.equal(reader.identity.notebook, f.notebook);
    const rows = reader.search('看海');
    assert.equal(rows.length, 1); assert.deepEqual(rows[0].sources, ['meow:fact:1', 'starmap:memories:8']);
    assert.equal(reader.stats.missingIndexRows, 0); assert.equal(reader.stats.indexedMemories, 2);
  } finally { reader.close(); }
});
test('excludes archived copies and group/private scopes; treats unverified star-only rows as evidence', async t => {
  const f = await fixture(t), reader = new MemoryReader({ directory: f.directory, audience: 'owner' });
  try {
    assert.deepEqual(reader.search('旧地址'), []); assert.deepEqual(reader.search('秘密'), []);
    assert.equal(reader.stats.skippedArchivedCopies, 1); assert.equal(reader.stats.skippedOtherScopes, 1);
    assert.equal(reader.search('星星')[0].evidence, 'legacy-evidence-needs-review');
  } finally { reader.close(); }
  assert.throws(() => new MemoryReader({ directory: f.directory, audience: 'group' }), /私人预览/);
});
test('treats FTS syntax as query data, validates limits, and handles empty queries', async t => {
  const f = await fixture(t), reader = new MemoryReader({ directory: f.directory, audience: 'owner' });
  try {
    assert.doesNotThrow(() => reader.search('" OR * - ) SELECT 看海'));
    assert.deepEqual(reader.search(''), []); assert.throws(() => reader.search('海', -1));
    assert.throws(() => reader.search('海'.repeat(2001)));
  } finally { reader.close(); }
});
test('detects changed identity files before using the snapshot', async t => {
  const f = await fixture(t);
  fs.appendFileSync(path.join(f.directory, 'personas/小鲸.md'), '改过');
  assert.throws(() => new MemoryReader({ directory: f.directory, audience: 'owner' }), /与清单不符/);
});
