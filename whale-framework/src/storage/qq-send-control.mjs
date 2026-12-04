import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { openMessageDatabase, withWriteTransaction } from './message-database.mjs';

const RUNNERS = new Set(['snowluma', 'new']);

export class QqSendControlError extends Error {
  constructor(code) {
    super(`QQ send control: ${code}`);
    this.name = 'QqSendControlError';
    this.code = code;
  }
}

function fail(code) {
  throw new QqSendControlError(code);
}

function accountKey(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== 'string' || !/^[1-9]\d{0,31}$/.test(value)) fail('INVALID_ACCOUNT');
  return value;
}

function tableExists(db, name) {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?").get(name));
}

export function readQqSendRunner(db, accountId) {
  if (!tableExists(db, 'whale_qq_send_runner')) return null;
  const row = db.prepare('SELECT runner, generation FROM whale_qq_send_runner WHERE account_id = ?').get(accountId);
  return row ? { runner: row.runner, generation: row.generation } : null;
}

function processIsAbsent(pid) {
  try { process.kill(pid, 0); } catch (error) { return error.code === 'ESRCH'; }
  return false;
}

// Both transports use this local database. The legacy sender reserves a permit
// before network I/O. The new sender reserves its Outbox dispatch in the same
// database while checking the selected runner in that transaction.
export class QqSendControl {
  #db;
  #account;
  #host = hostname();
  #inFlight = 0;

  constructor({ file, accountId, readOnly = false, initialize = !readOnly } = {}) {
    if (file === ':memory:') fail('SHARED_DATABASE_REQUIRED');
    if (typeof initialize !== 'boolean' || typeof readOnly !== 'boolean' || (readOnly && initialize)) {
      fail('INVALID_SEND_CONTROL_OPTIONS');
    }
    this.#account = accountKey(accountId);
    if (readOnly) {
      const db = openMessageDatabase(file, { readOnly: true });
      try {
        if (!readQqSendRunner(db, this.#account)) fail('SEND_CONTROL_NOT_INITIALIZED');
        this.#db = db;
      } catch (error) { db.close(); throw error; }
      return;
    }
    if (!initialize) {
      let existing;
      try {
        existing = openMessageDatabase(file, { readOnly: true });
        if (!readQqSendRunner(existing, this.#account)) fail('SEND_CONTROL_NOT_INITIALIZED');
      } catch (error) {
        if (error instanceof QqSendControlError) throw error;
        fail('SEND_CONTROL_NOT_INITIALIZED');
      } finally { existing?.close(); }
    }
    this.#db = openMessageDatabase(file);
    try {
      if (!initialize) {
        if (!this.#selection()) fail('SEND_CONTROL_NOT_INITIALIZED');
        return;
      }
      withWriteTransaction(this.#db, () => {
        this.#db.exec(`
          CREATE TABLE IF NOT EXISTS whale_qq_send_runner (
            account_id TEXT PRIMARY KEY,
            runner TEXT NOT NULL CHECK(runner IN ('snowluma', 'new')),
            generation INTEGER NOT NULL CHECK(generation > 0)
          ) STRICT;
          CREATE TABLE IF NOT EXISTS whale_qq_legacy_send (
            account_id TEXT NOT NULL,
            permit_id TEXT NOT NULL,
            generation INTEGER NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('in_flight', 'unknown')),
            pid INTEGER NOT NULL,
            host TEXT NOT NULL,
            action TEXT,
            started_at INTEGER NOT NULL,
            PRIMARY KEY (account_id, permit_id)
          ) STRICT;
        `);
        if (!this.#selection()) {
          this.#checkOutbox();
          this.#db.prepare(`INSERT INTO whale_qq_send_runner (account_id, runner, generation)
            VALUES (?, 'snowluma', 1)`).run(this.#account);
        }
      });
    } catch (error) {
      this.#db.close();
      throw error;
    }
  }

  #selection() {
    return readQqSendRunner(this.#db, this.#account);
  }

  state() {
    const legacyAttempts = this.#db.prepare(`SELECT permit_id AS id, generation, status, action, started_at AS startedAt
      FROM whale_qq_legacy_send WHERE account_id = ? ORDER BY permit_id`).all(this.#account).map(row => ({ ...row }));
    return { ...this.#selection(), legacyAttempts, newOutbox: this.#outboxState() };
  }

  handoffPreflight({ runner, expectedRunner, expectedGeneration } = {}) {
    if (!RUNNERS.has(runner) || !RUNNERS.has(expectedRunner) || runner === expectedRunner ||
        !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1) fail('INVALID_RUNNER_SWITCH');
    // Use one SQLite read snapshot. This advisory result acquires no sender
    // handle; switchRunner still rechecks all transaction prerequisites.
    this.#db.exec('BEGIN');
    try {
      const state = this.state();
      const legacy = { inFlight: 0, unknown: 0 };
      for (const attempt of state.legacyAttempts) {
        if (attempt.status === 'in_flight') legacy.inFlight++;
        else legacy.unknown++;
      }
      const outbox = state.newOutbox;
      const blockers = [];
      if (state.runner !== expectedRunner || state.generation !== expectedGeneration) blockers.push('RUNNER_CHANGED');
      if (legacy.inFlight || outbox.dispatching) blockers.push('SEND_IN_PROGRESS');
      if (legacy.unknown || outbox.unknown) blockers.push('SEND_OUTCOME_UNKNOWN');
      if (outbox.claimed) blockers.push('NEW_SENDER_STILL_CLAIMED');
      if (outbox.pending) blockers.push('PENDING_SENDS');
      return { status: blockers.length ? 'blocked' : 'ready', runner: state.runner, generation: state.generation,
        target: runner, blockers, legacy, outbox };
    } finally { this.#db.exec('ROLLBACK'); }
  }

  #outboxState() {
    const result = { claimed: false, pending: 0, dispatching: 0, unknown: 0 };
    if (tableExists(this.#db, 'whale_outbox_records')) {
      const counts = this.#db.prepare(`SELECT status, count(*) AS count FROM whale_outbox_records
        WHERE account_id = ? AND status IN ('pending', 'dispatching', 'unknown') GROUP BY status`).all(this.#account);
      for (const row of counts) result[row.status] = row.count;
    }
    result.claimed = tableExists(this.#db, 'whale_outbox_owners') && Boolean(this.#db.prepare(`SELECT 1
      FROM whale_outbox_owners WHERE account_id = ? AND owner_token IS NOT NULL`).get(this.#account));
    return result;
  }

  #checkOutbox() {
    const outbox = this.#outboxState();
    if (outbox.dispatching) fail('SEND_IN_PROGRESS');
    if (outbox.unknown) fail('SEND_OUTCOME_UNKNOWN');
    if (outbox.claimed) fail('NEW_SENDER_STILL_CLAIMED');
  }

  switchRunner({ runner, expectedRunner, expectedGeneration } = {}) {
    if (!RUNNERS.has(runner) || !RUNNERS.has(expectedRunner) || runner === expectedRunner ||
        !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1) fail('INVALID_RUNNER_SWITCH');
    return withWriteTransaction(this.#db, () => {
      const current = this.#selection();
      if (current?.runner !== expectedRunner || current.generation !== expectedGeneration) fail('RUNNER_CHANGED');
      const pending = this.#db.prepare(`SELECT status FROM whale_qq_legacy_send
        WHERE account_id = ? LIMIT 1`).get(this.#account);
      if (pending) fail(pending.status === 'in_flight' ? 'SEND_IN_PROGRESS' : 'SEND_OUTCOME_UNKNOWN');
      this.#checkOutbox();
      const generation = expectedGeneration + 1;
      if (!Number.isSafeInteger(generation)) fail('GENERATION_EXHAUSTED');
      if (tableExists(this.#db, 'whale_outbox_records')) {
        // Old queued work needs a fresh decision on the receiving side of the
        // handoff. A rollback must not silently resume these pending sends.
        this.#db.prepare(`UPDATE whale_outbox_records SET status = 'rejected', finished_at = ?,
          outcome_code = 'RUNNER_CHANGED' WHERE account_id = ? AND status = 'pending'`).run(Date.now(), this.#account);
      }
      this.#db.prepare('UPDATE whale_qq_send_runner SET runner = ?, generation = ? WHERE account_id = ?')
        .run(runner, generation, this.#account);
      return { runner, generation };
    });
  }

  async runLegacySend(send, isDefinitive, { action = null } = {}) {
    if (typeof send !== 'function' || typeof isDefinitive !== 'function' ||
        (action !== null && (typeof action !== 'string' || !/^[a-zA-Z0-9_.]{1,80}$/.test(action)))) fail('INVALID_LEGACY_SEND');
    const permit = randomUUID();
    withWriteTransaction(this.#db, () => {
      const current = this.#selection();
      if (current?.runner !== 'snowluma') fail('RUNNER_INACTIVE');
      this.#db.prepare(`INSERT INTO whale_qq_legacy_send
        (account_id, permit_id, generation, status, pid, host, action, started_at)
        VALUES (?, ?, ?, 'in_flight', ?, ?, ?, ?)`)
        .run(this.#account, permit, current.generation, process.pid, this.#host, action, Date.now());
    });
    this.#inFlight++;
    let completed = false;
    try {
      const result = await send();
      try { completed = await isDefinitive(result) === true; } catch {}
      return result;
    } finally {
      try {
        if (completed) this.#db.prepare('DELETE FROM whale_qq_legacy_send WHERE account_id = ? AND permit_id = ?')
          .run(this.#account, permit);
        else this.#db.prepare("UPDATE whale_qq_legacy_send SET status = 'unknown' WHERE account_id = ? AND permit_id = ?")
          .run(this.#account, permit);
      } finally { this.#inFlight--; }
    }
  }

  // Invoke after checking the outcome in QQ. A crash may leave an in-flight
  // row, so also verify that its process has exited on this host.
  acknowledgeLegacyAttempt({ id, expectedGeneration } = {}) {
    if (typeof id !== 'string' || !/^[a-f0-9-]{36}$/.test(id) ||
        !Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1) fail('INVALID_LEGACY_ATTEMPT');
    return withWriteTransaction(this.#db, () => {
      const row = this.#db.prepare('SELECT * FROM whale_qq_legacy_send WHERE account_id = ? AND permit_id = ?')
        .get(this.#account, id);
      if (!row || row.generation !== expectedGeneration) fail('LEGACY_ATTEMPT_CHANGED');
      if (row.status === 'in_flight' && (row.host !== this.#host || !processIsAbsent(row.pid))) fail('SEND_IN_PROGRESS');
      this.#db.prepare('DELETE FROM whale_qq_legacy_send WHERE account_id = ? AND permit_id = ?')
        .run(this.#account, id);
    });
  }

  close() {
    if (this.#inFlight) fail('SEND_IN_PROGRESS');
    this.#db.close();
  }
}
