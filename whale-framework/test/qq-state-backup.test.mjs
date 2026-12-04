import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { openMessageDatabase } from '../src/storage/message-database.mjs';

const script = fileURLToPath(new URL('../scripts/backup-qq-state.mjs', import.meta.url));

function run(operation, database, ...options) {
  const result = spawnSync(process.execPath, [script, operation, '--database', database, ...options],
    { encoding: 'utf8', windowsHide: true, timeout: 10000 });
  const output = result.stdout.trim() || result.stderr.trim();
  assert.ok(!output.includes(database));
  return { code: result.status, body: JSON.parse(output) };
}

test('backs up a live Whale WAL database and restores only to a new copy', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'whale-backup-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const database = path.join(root, 'live.db');
  const backup = path.join(root, 'saved.db');
  const restored = path.join(root, 'restored.db');

  const live = openMessageDatabase(database);
  try {
    live.exec('CREATE TABLE receipts (id INTEGER PRIMARY KEY) STRICT; INSERT INTO receipts VALUES (1)');
    const saved = run('backup', database, '--output', backup);
    assert.equal(saved.code, 0);
    assert.equal(saved.body.status, 'backed-up');
    assert.match(saved.body.sha256, /^[0-9a-f]{64}$/);
    live.exec('INSERT INTO receipts VALUES (2)');
    assert.equal(run('verify', backup, '--sha256', saved.body.sha256).body.status, 'verified');
    const recovered = run('restore-copy', backup, '--sha256', saved.body.sha256, '--output', restored);
    assert.equal(recovered.code, 0, JSON.stringify(recovered.body));
    assert.equal(recovered.body.status, 'restored-copy');
    assert.equal(run('restore-copy', backup, '--sha256', saved.body.sha256, '--output', database).body.code, 'OUTPUT_ALREADY_EXISTS');
    assert.equal(run('restore-copy', backup, '--sha256', '0'.repeat(64), '--output', restored).body.code, 'DATABASE_CHECKSUM_MISMATCH');
    assert.equal(live.prepare('SELECT count(*) AS count FROM receipts').get().count, 2);
    const copy = openMessageDatabase(restored, { readOnly: true });
    try { assert.deepEqual(copy.prepare('SELECT id FROM receipts').all().map(row => row.id), [1]); }
    finally { copy.close(); }
    assert.ok(!(await readdir(root)).some(name => name.startsWith('.whale-qq-state-')));
    const bytes = await readFile(backup);
    bytes[0] = 0;
    await writeFile(backup, bytes);
    assert.equal(run('verify', backup, '--sha256', saved.body.sha256).body.code, 'DATABASE_CHECKSUM_MISMATCH');
  } finally { live.close(); }
});
