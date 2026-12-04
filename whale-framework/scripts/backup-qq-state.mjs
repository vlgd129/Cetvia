import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { link, lstat, mkdtemp, realpath, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';
import { openMessageDatabase } from '../src/storage/message-database.mjs';

const FILE_DIGEST = /^[a-f0-9]{64}$/i;
const NETWORK_PATH = /^(?:\\\\|\/\/)/;

function refuse(code) { throw Object.assign(new Error(code), { code }); }

function localAbsolute(value) {
  return typeof value === 'string' && path.isAbsolute(value) && !NETWORK_PATH.test(value);
}

async function sourceFile(value) {
  if (!localAbsolute(value) || !/\.db$/i.test(value)) refuse('LOCAL_DATABASE_PATH_REQUIRED');
  const resolved = await realpath(value);
  const expected = path.normalize(value);
  const info = await lstat(value);
  if (!info.isFile() || info.isSymbolicLink() || !localAbsolute(resolved) ||
      path.relative(expected, resolved) !== '') refuse('PLAIN_DATABASE_FILE_REQUIRED');
  return resolved;
}

async function destinationFile(value) {
  if (!localAbsolute(value) || !/\.db$/i.test(value)) refuse('LOCAL_DESTINATION_PATH_REQUIRED');
  const parent = path.dirname(path.normalize(value));
  const resolved = await realpath(parent);
  if (!localAbsolute(resolved) || path.relative(parent, resolved) !== '') refuse('PLAIN_DESTINATION_DIRECTORY_REQUIRED');
  return path.join(resolved, path.basename(value));
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest('hex');
}

function integrity(db) {
  const rows = db.prepare('PRAGMA integrity_check').all();
  if (rows.length !== 1 || rows[0].integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').all().length !== 0) refuse('DATABASE_INTEGRITY_FAILED');
}

function inspect(file) {
  const db = openMessageDatabase(file, { readOnly: true });
  try { integrity(db); } finally { db.close(); }
}

function sealSnapshot(file) {
  const db = new DatabaseSync(file);
  try {
    if (db.prepare('PRAGMA journal_mode = DELETE').get().journal_mode !== 'delete') {
      refuse('DATABASE_COULD_NOT_SEAL_SNAPSHOT');
    }
    integrity(db);
  } finally { db.close(); }
}

async function verify(input, expected) {
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const stat = await lstat(input + suffix).catch(error => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (stat) refuse('DATABASE_SNAPSHOT_HAS_SIDECARS');
  }
  const actual = await digest(input);
  if (expected !== undefined && actual !== expected.toLowerCase()) refuse('DATABASE_CHECKSUM_MISMATCH');
  inspect(input);
  if (await digest(input) !== actual) refuse('DATABASE_CHANGED_DURING_CHECK');
  return { status: 'verified', sha256: actual };
}

async function publish(input, output, { restore, expected } = {}) {
  // A restore stages a verified copy in a new location. It cannot replace
  // the source database or advance a live sender's receipt state.
  if (restore) await verify(input, expected);
  const staging = await mkdtemp(path.join(path.dirname(output), '.whale-qq-state-'));
  const file = path.join(staging, 'database.db');
  let db;
  try {
    db = openMessageDatabase(input, { readOnly: true });
    await backup(db, file, { rate: 128 });
    sealSnapshot(file);
    db.close();
    db = undefined;
    if (restore) await verify(input, expected);
    const sha256 = await digest(file);
    await link(file, output);
    return { status: restore ? 'restored-copy' : 'backed-up', sha256 };
  } finally {
    db?.close();
    for (const name of ['database.db', 'database.db-wal', 'database.db-shm', 'database.db-journal']) {
      await unlink(path.join(staging, name)).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    await rmdir(staging);
  }
}

try {
  const { positionals, values } = parseArgs({ allowPositionals: true,
    options: { database: { type: 'string' }, output: { type: 'string' }, sha256: { type: 'string' } } });
  const [operation] = positionals;
  if (positionals.length !== 1 || !['backup', 'verify', 'restore-copy'].includes(operation) ||
      (values.output === undefined) !== (operation === 'verify') ||
      (operation === 'restore-copy' && values.sha256 === undefined) ||
      (operation === 'backup' && values.sha256 !== undefined) ||
      (values.sha256 !== undefined && !FILE_DIGEST.test(values.sha256))) refuse('INVALID_STATE_BACKUP_ARGUMENTS');
  const input = await sourceFile(values.database);
  const result = operation === 'verify' ? await verify(input, values.sha256)
    : await publish(input, await destinationFile(values.output), { restore: operation === 'restore-copy', expected: values.sha256 });
  console.log(JSON.stringify(result));
} catch (error) {
  const code = error.code === 'EEXIST' ? 'OUTPUT_ALREADY_EXISTS'
    : typeof error.code === 'string' && /^(?:LOCAL_|PLAIN_|DATABASE_|INVALID_STATE_|FOREIGN_DATABASE$)[A-Z_]*$/.test(error.code)
      ? error.code : 'STATE_BACKUP_FAILED';
  console.error(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 1;
}
