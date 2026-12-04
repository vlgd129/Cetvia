import { DatabaseSync } from 'node:sqlite';
import { closeSync, lstatSync, openSync, realpathSync } from 'node:fs';
import path from 'node:path';

const count = value => Number.isSafeInteger(value) && value >= 0;
const requestId = /^[A-Za-z0-9_-]{1,128}$/;
const DAY = 86400000;

function plainFile(file) {
  const info = lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || path.relative(file, realpathSync.native(file))) throw Error('CETVIA_USAGE_PATH');
  return info;
}

function openLedger(local) {
  if (!path.isAbsolute(local) || path.basename(local) !== 'local' || !lstatSync(local).isDirectory() ||
      path.relative(local, realpathSync.native(local))) throw Error('CETVIA_USAGE_PATH');
  const file = path.join(local, 'cetvia-usage.db');
  try { plainFile(file); } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    try { closeSync(openSync(file, 'wx', 0o600)); } catch (race) { if (race.code !== 'EEXIST') throw race; }
    plainFile(file);
  }
  for (const suffix of ['-journal','-wal','-shm']) {
    try { plainFile(file + suffix); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const db = new DatabaseSync(file, { allowExtension: false });
  try {
    db.exec('PRAGMA busy_timeout=3000; PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE');
    const { application_id: id } = db.prepare('PRAGMA application_id').get();
    if (id === 0 && !db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
      db.exec(`PRAGMA application_id=1129598293;
        CREATE TABLE cetvia_dsh_usage (request TEXT PRIMARY KEY, at INTEGER NOT NULL,
          input INTEGER NOT NULL, output INTEGER NOT NULL) STRICT;`);
    } else if (id !== 1129598293) throw Error('CETVIA_USAGE_DB_INCOMPATIBLE');
    db.exec('COMMIT');
    return db;
  } catch (error) { db.close(); throw error; }
}

export function recordDshUsage(local, { id, at, inputTokens, outputTokens } = {}) {
  if (!requestId.test(id ?? '') || !count(at) || !count(inputTokens) || !count(outputTokens)) return false;
  const db = openLedger(local);
  try {
    return db.prepare('INSERT OR IGNORE INTO cetvia_dsh_usage VALUES (?,?,?,?)').run(id, at, inputTokens, outputTokens).changes === 1;
  } finally { db.close(); }
}

export function readDshUsage(local, { days, now = Date.now() }) {
  if (!Number.isInteger(days) || days < 1 || days > 90 || !count(now)) throw Error('CETVIA_USAGE_INPUT');
  const db = openLedger(local);
  try {
    return db.prepare('SELECT SUM(input) AS inputTokens, SUM(output) AS outputTokens FROM cetvia_dsh_usage WHERE at >= ? AND at <= ?')
      .get(now - days * DAY, now);
  } finally { db.close(); }
}
