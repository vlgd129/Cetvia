import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// WHAL. The memory snapshots and production databases use different storage.
const APPLICATION_ID = 0x5748414c;

export function withWriteTransaction(db, run) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch {}
    throw error;
  }
}

function assertMessageDatabase(db) {
  if (db.prepare('PRAGMA application_id').get().application_id !== APPLICATION_ID) {
    throw Object.assign(new Error('The file is not a Whale message database'), { code: 'FOREIGN_DATABASE' });
  }
}

export function openMessageDatabase(file, { readOnly = false } = {}) {
  if (typeof file !== 'string' || (file !== ':memory:' && !path.isAbsolute(file))) {
    throw new TypeError('Message database path must be absolute');
  }
  const db = new DatabaseSync(file, { readOnly });
  try {
    db.exec('PRAGMA busy_timeout = 3000');
    if (readOnly) {
      assertMessageDatabase(db);
      db.exec('PRAGMA query_only = ON');
      return db;
    }
    if (db.prepare('PRAGMA application_id').get().application_id !== APPLICATION_ID) {
      withWriteTransaction(db, () => {
        const { application_id: applicationId } = db.prepare('PRAGMA application_id').get();
        if (applicationId === APPLICATION_ID) return;
        const { user_version: userVersion } = db.prepare('PRAGMA user_version').get();
        const hasObjects = db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get();
        if (applicationId !== 0 || userVersion !== 0 || hasObjects) {
          throw Object.assign(new Error('The file is not a Whale message database'), { code: 'FOREIGN_DATABASE' });
        }
        db.exec(`PRAGMA application_id = ${APPLICATION_ID}`);
      });
    }
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}
