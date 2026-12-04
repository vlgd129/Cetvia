import assert from 'node:assert/strict';
import { linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCetviaMemory, memoryLevels } from '../cetviabridge/memory.mjs';

const fixtureParent = realpathSync.native(path.dirname(fileURLToPath(import.meta.url)));

function fixture(t) {
  const root = mkdtempSync(path.join(fixtureParent, 'cetvia-memory-fixture-'));
  const local = path.join(root, 'local');
  mkdirSync(local);
  t.after(() => {
    const resolved = realpathSync.native(root);
    assert.equal(path.dirname(resolved), fixtureParent);
    assert.ok(path.basename(resolved).startsWith('cetvia-memory-fixture-'));
    rmSync(resolved, { recursive: true, force: true });
  });
  return { root, local, file: path.join(local, 'memory.db') };
}

test('bootstraps seven empty memory tables with an OFF switch', t => {
  const { local, file } = fixture(t);
  const memory = createCetviaMemory({ local });
  try {
    const { enabled, count, counts } = memory.status();
    assert.equal(enabled, false);
    assert.equal(count, 0);
    assert.deepEqual(Object.keys(counts), ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']);
    assert.ok(Object.values(counts).every(value => value === 0));
    assert.throws(() => memory.remember({ level: 'fact', content: 'Test fact' }), { code: 'CETVIA_MEMORY_DISABLED' });
    assert.ok(lstatSync(file).size > 0);
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      for (const level of memoryLevels) {
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ' + level).get().count, 0);
      }
    } finally { db.close(); }
  } finally { memory.close(); }
});

test('stores synthetic rows in their layers and disables access without deleting rows', t => {
  const { local } = fixture(t);
  const memory = createCetviaMemory({ local });
  try {
    assert.equal(memory.setEnabled(true).enabled, true);
    const item = memory.remember({ level: 'project', title: '   Test plan  ',
      content: 'Synthetic fixture\u0000\u202e', project: 'QA' });
    assert.equal(item.content, 'Synthetic fixture');
    assert.equal(item.title, 'Test plan');
    assert.deepEqual(memory.list({ query: 'synthetic', limit: 1 }).items, [item]);
    assert.deepEqual(memory.list({ level: 'project' }).layers.project, [item]);
    assert.equal(memory.list({ level: 'fact' }).total, 0);
    assert.equal(memory.list({ limit: 1, offset: 1 }).items.length, 0);
    assert.equal(memory.status().counts.project, 1);

    assert.equal(memory.setEnabled(false).count, 0);
    assert.deepEqual(memory.list().items, []);
    assert.throws(() => memory.remember({ level: 'fact', content: 'Guarded' }), { code: 'CETVIA_MEMORY_DISABLED' });
  } finally { memory.close(); }

  const reopened = createCetviaMemory({ local });
  try {
    assert.equal(reopened.status().enabled, false);
    assert.equal(reopened.setEnabled(true).count, 1);
    assert.equal(reopened.list().items[0].project, 'QA');
  } finally { reopened.close(); }
});

test('rejects invalid input and out-of-scope memory locations', t => {
  const { root, local } = fixture(t);
  assert.throws(() => createCetviaMemory({ local: root }), { code: 'CETVIA_MEMORY_PATH_INVALID' });
  const memory = createCetviaMemory({ local });
  try {
    assert.throws(() => memory.setEnabled('true'), { code: 'CETVIA_MEMORY_INPUT_INVALID' });
    assert.throws(() => memory.list({ limit: 101 }), { code: 'CETVIA_MEMORY_INPUT_INVALID' });
    assert.throws(() => memory.list({ level: 'sqlite_schema' }), { code: 'CETVIA_MEMORY_LEVEL_INVALID' });
    memory.setEnabled(true);
    assert.throws(() => memory.remember({ level: 'project', content: 'Missing project name' }),
      { code: 'CETVIA_MEMORY_INPUT_INVALID' });
    assert.equal(memory.status().count, 0);
  } finally { memory.close(); }
  assert.throws(() => memory.status(), { code: 'CETVIA_MEMORY_CLOSED' });
});

test('will not modify an unrelated database or follow a hard link to one', t => {
  const { root, local, file } = fixture(t);
  const db = new DatabaseSync(file);
  try { db.exec('CREATE TABLE fixture (id INTEGER PRIMARY KEY)'); }
  finally { db.close(); }
  const before = readFileSync(file);
  assert.throws(() => createCetviaMemory({ local }), { code: 'CETVIA_MEMORY_DATABASE_INCOMPATIBLE' });
  assert.deepEqual(readFileSync(file), before);
  const hardlink = path.join(root, 'alias.db');
  linkSync(file, hardlink);
  assert.throws(() => createCetviaMemory({ local }), { code: 'CETVIA_MEMORY_PATH_INVALID' });
  assert.deepEqual(readFileSync(hardlink), before);
});
