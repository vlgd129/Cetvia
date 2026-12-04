import { randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { normalizeOneBotSend } from '../channels/onebot-delivery.mjs';
import { isOneBotInteraction } from '../channels/onebot-interactions.mjs';
import { openMessageDatabase, withWriteTransaction } from './message-database.mjs';
import { readQqSendRunner } from './qq-send-control.mjs';

const STATES = new Set(['pending', 'dispatching', 'confirmed', 'rejected', 'unknown']);

export class OutboxError extends Error {
  constructor(code) {
    super(`Outbox: ${code}`);
    this.name = 'OutboxError';
    this.code = code;
  }
}

function checkedString(value, pattern, code) {
  if (typeof value !== 'string' || !pattern.test(value)) throw new OutboxError(code);
  return value;
}

function checkedKey(key) {
  return checkedString(key, /^[a-zA-Z0-9_.:/-]{1,200}$/, 'INVALID_REQUEST_KEY');
}

function checkedOwner(owner) {
  return checkedString(owner, /^[a-zA-Z0-9_.:-]{1,100}$/, 'INVALID_SENDER');
}

function qqId(value) {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 1)) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const id = String(value);
  return /^[1-9]\d{0,31}$/.test(id) ? id : null;
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  return value;
}

function request(action, params, maxBytes) {
  try {
    const normalized = normalizeOneBotSend(action, params, { maxBytes });
    return { action: normalized.action, json: JSON.stringify(canonical(normalized.params)) };
  } catch (failure) {
    const code = ['INVALID_SEND_ACTION', 'REQUEST_TOO_LARGE'].includes(failure?.code) ? failure.code : 'INVALID_SEND_PARAMS';
    throw new OutboxError(code);
  }
}

function decode(row) {
  if (!row) return null;
  return {
    key: row.idempotency_key,
    provider: row.provider,
    accountId: row.account_id,
    action: row.action,
    params: JSON.parse(row.params_json),
    status: row.status,
    createdAt: row.created_at,
    dispatchedAt: row.dispatched_at,
    finishedAt: row.finished_at,
    reconciledAt: row.reconciled_at,
    generation: row.sender_generation,
    messageId: row.message_id,
    code: row.outcome_code,
    priorUnknownCode: row.prior_unknown_code
  };
}

function safeCode(value, fallback) {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : fallback;
}

function confirmedMessageId(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) return null;
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const id = String(value);
  return /^-?[1-9]\d{0,31}$/.test(id) ? id : null;
}

function resultOf(result, action) {
  switch (result?.status) {
    case 'confirmed': {
      if (isOneBotInteraction(action) && result.applied === true && result.messageId === undefined) {
        return { status: 'confirmed', id: null, code: null };
      }
      const id = confirmedMessageId(result.messageId);
      return id && !isOneBotInteraction(action)
        ? { status: 'confirmed', id, code: null }
        : { status: 'unknown', id: null, code: 'INVALID_CONFIRMATION' };
    }
    case 'rejected':
      return { status: 'rejected', id: null, code: safeCode(result.code, 'SEND_REJECTED') };
    case 'unknown':
      return { status: 'unknown', id: null, code: safeCode(result.code, 'SEND_OUTCOME_UNKNOWN') };
    default:
      return { status: 'unknown', id: null, code: 'INVALID_TRANSPORT_RESULT' };
  }
}

function processIsAbsent(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (failure) {
    // An inaccessible process or a reused PID blocks recovery.
    return failure.code === 'ESRCH';
  }
}

// All senders for a QQ account must use the same local database and call the
// injected transport only through dispatch. Claims have no time-based expiry.
// Recovery applies only on the original host after its previous process exits.
// An account registered with QqSendControl also gates new-runner dispatch in
// this transaction. Isolated ledgers continue to support standalone callers.
export class Outbox {
  #db;
  #provider;
  #accountId;
  #host = hostname();
  #inFlight = 0;
  #requireRunner;
  #maxBytes;

  constructor({ file, provider, accountId, requireRunner = false, maxBytes } = {}) {
    this.#provider = checkedString(provider, /^[a-z][a-z0-9-]{0,63}$/, 'INVALID_PROVIDER');
    this.#accountId = qqId(accountId);
    if (!this.#accountId) throw new OutboxError('INVALID_ACCOUNT');
    if (typeof requireRunner !== 'boolean') throw new OutboxError('INVALID_RUNNER_OPTIONS');
    this.#requireRunner = requireRunner;
    this.#maxBytes = maxBytes;
    this.#db = openMessageDatabase(file);
    try {
      if (requireRunner && !readQqSendRunner(this.#db, this.#accountId)) throw new OutboxError('RUNNER_NOT_INITIALIZED');
      withWriteTransaction(this.#db, () => this.#db.exec(`
        CREATE TABLE IF NOT EXISTS whale_outbox_owners (
          account_id TEXT PRIMARY KEY,
          generation INTEGER NOT NULL,
          provider TEXT,
          owner TEXT,
          owner_token TEXT,
          owner_pid INTEGER,
          owner_host TEXT,
          claimed_at INTEGER
        ) STRICT;
        CREATE TABLE IF NOT EXISTS whale_outbox_records (
          account_id TEXT NOT NULL,
          idempotency_key TEXT NOT NULL,
          provider TEXT NOT NULL,
          action TEXT NOT NULL,
          params_json TEXT NOT NULL,
          status TEXT NOT NULL CHECK(status IN ('pending','dispatching','confirmed','rejected','unknown')),
          created_at INTEGER NOT NULL,
          dispatched_at INTEGER,
          finished_at INTEGER,
          reconciled_at INTEGER,
          sender_generation INTEGER,
          message_id TEXT,
          outcome_code TEXT,
          prior_unknown_code TEXT,
          PRIMARY KEY (account_id, idempotency_key)
        ) STRICT;
        CREATE UNIQUE INDEX IF NOT EXISTS whale_outbox_single_dispatch
          ON whale_outbox_records(account_id) WHERE status = 'dispatching';
        CREATE INDEX IF NOT EXISTS whale_outbox_account_status
          ON whale_outbox_records(account_id, status);
      `));
    } catch (failure) {
      this.#db.close();
      throw failure;
    }
  }

  #owner() {
    return this.#db.prepare('SELECT * FROM whale_outbox_owners WHERE account_id = ?').get(this.#accountId);
  }

  #record(key) {
    return this.#db.prepare('SELECT * FROM whale_outbox_records WHERE account_id = ? AND idempotency_key = ?')
      .get(this.#accountId, key);
  }

  #newRunnerGeneration() {
    const selection = readQqSendRunner(this.#db, this.#accountId);
    if (this.#requireRunner && !selection) throw new OutboxError('RUNNER_NOT_INITIALIZED');
    if (selection && selection.runner !== 'new') throw new OutboxError('RUNNER_INACTIVE');
    return selection?.generation ?? null;
  }

  #assertSender(handle) {
    const current = this.#owner();
    if (!current?.owner_token || !handle || current.owner_token !== handle.token ||
        current.generation !== handle.generation || handle.accountId !== this.#accountId ||
        current.provider !== this.#provider || handle.provider !== this.#provider ||
        current.owner_pid !== process.pid || current.owner_host !== this.#host) {
      throw new OutboxError('STALE_SENDER');
    }
    return current;
  }

  #claim(owner, generation, runnerGeneration) {
    if (!Number.isSafeInteger(generation)) throw new OutboxError('GENERATION_EXHAUSTED');
    const token = randomUUID();
    this.#db.prepare(`
      INSERT INTO whale_outbox_owners
        (account_id, generation, provider, owner, owner_token, owner_pid, owner_host, claimed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id) DO UPDATE SET
        generation = excluded.generation, provider = excluded.provider, owner = excluded.owner,
        owner_token = excluded.owner_token, owner_pid = excluded.owner_pid,
        owner_host = excluded.owner_host, claimed_at = excluded.claimed_at
    `).run(this.#accountId, generation, this.#provider, owner, token, process.pid, this.#host, Date.now());
    return Object.freeze({ accountId: this.#accountId, provider: this.#provider, owner, generation, token, runnerGeneration });
  }

  senderState() {
    const row = this.#owner();
    return {
      claimed: Boolean(row?.owner_token),
      generation: row?.generation ?? 0,
      provider: row?.provider ?? null,
      owner: row?.owner ?? null,
      pid: row?.owner_pid ?? null,
      claimedAt: row?.claimed_at ?? null
    };
  }

  claimSender({ owner } = {}) {
    checkedOwner(owner);
    return withWriteTransaction(this.#db, () => {
      const current = this.#owner();
      if (current?.owner_token) throw new OutboxError('SENDER_ALREADY_CLAIMED');
      return this.#claim(owner, (current?.generation ?? 0) + 1, this.#newRunnerGeneration());
    });
  }

  releaseSender(handle) {
    return withWriteTransaction(this.#db, () => {
      this.#assertSender(handle);
      if (this.#hasDispatch()) throw new OutboxError('SEND_IN_PROGRESS');
      this.#db.prepare(`UPDATE whale_outbox_owners SET
        provider = NULL, owner = NULL, owner_token = NULL, owner_pid = NULL,
        owner_host = NULL, claimed_at = NULL WHERE account_id = ?`).run(this.#accountId);
    });
  }

  recoverSender({ owner, expectedGeneration } = {}) {
    checkedOwner(owner);
    if (!Number.isSafeInteger(expectedGeneration) || expectedGeneration < 1) {
      throw new OutboxError('INVALID_GENERATION');
    }
    return withWriteTransaction(this.#db, () => {
      const current = this.#owner();
      if (!current?.owner_token || current.generation !== expectedGeneration) throw new OutboxError('STALE_SENDER');
      if (current.owner_host !== this.#host || !processIsAbsent(current.owner_pid)) {
        throw new OutboxError('SENDER_EXIT_UNVERIFIED');
      }
      this.#db.prepare(`UPDATE whale_outbox_records SET
        status = 'unknown', finished_at = ?, outcome_code = 'INTERRUPTED_DISPATCH'
        WHERE account_id = ? AND status = 'dispatching'`).run(Date.now(), this.#accountId);
      return this.#claim(owner, expectedGeneration + 1, this.#newRunnerGeneration());
    });
  }

  enqueue({ key, action, params } = {}) {
    checkedKey(key);
    const { action: canonicalAction, json } = request(action, params, this.#maxBytes);
    return withWriteTransaction(this.#db, () => {
      this.#newRunnerGeneration();
      const previous = this.#record(key);
      if (previous) {
        if (previous.action !== canonicalAction || previous.params_json !== json) throw new OutboxError('REQUEST_KEY_CONFLICT');
        return decode(previous);
      }
      this.#db.prepare(`INSERT INTO whale_outbox_records
        (account_id, idempotency_key, provider, action, params_json, status, created_at)
        VALUES (?, ?, ?, ?, ?, 'pending', ?)`).run(this.#accountId, key, this.#provider, canonicalAction, json, Date.now());
      return decode(this.#record(key));
    });
  }

  get(key) {
    return decode(this.#record(checkedKey(key)));
  }

  list({ status, limit = 50 } = {}) {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new OutboxError('INVALID_LIMIT');
    if (!STATES.has(status)) throw new OutboxError('INVALID_STATUS');
    return this.#db.prepare(`SELECT * FROM whale_outbox_records
      WHERE account_id = ? AND status = ? ORDER BY created_at, idempotency_key LIMIT ?`)
      .all(this.#accountId, status, limit).map(decode);
  }

  stats() {
    const result = { pending: 0, dispatching: 0, confirmed: 0, rejected: 0, unknown: 0 };
    const counts = this.#db.prepare(`SELECT status, count(*) AS count FROM whale_outbox_records
      WHERE account_id = ? GROUP BY status`).all(this.#accountId);
    for (const row of counts) result[row.status] = row.count;
    return result;
  }

  #hasDispatch() {
    return Boolean(this.#db.prepare(`SELECT 1 FROM whale_outbox_records
      WHERE account_id = ? AND status = 'dispatching'`).get(this.#accountId));
  }

  async dispatch(handle, key, send) {
    checkedKey(key);
    if (typeof send !== 'function') throw new OutboxError('INVALID_TRANSPORT');
    const request = withWriteTransaction(this.#db, () => {
      const owner = this.#assertSender(handle);
      if (this.#newRunnerGeneration() !== (handle.runnerGeneration ?? null)) throw new OutboxError('RUNNER_CHANGED');
      const row = this.#record(key);
      if (!row) throw new OutboxError('REQUEST_NOT_FOUND');
      if (row.status !== 'pending') return { record: decode(row), started: false };
      if (row.provider !== this.#provider) throw new OutboxError('REQUEST_PROVIDER_MISMATCH');
      if (this.#hasDispatch()) throw new OutboxError('SEND_IN_PROGRESS');
      this.#db.prepare(`UPDATE whale_outbox_records SET
        status = 'dispatching', dispatched_at = ?, sender_generation = ?
        WHERE account_id = ? AND idempotency_key = ?`).run(Date.now(), owner.generation, this.#accountId, key);
      return { record: decode(this.#record(key)), started: true };
    });
    if (!request.started) return request.record;

    this.#inFlight++;
    try {
      const { action, params, provider, accountId, generation } = request.record;
      let disposition;
      try {
        disposition = resultOf(await send({ key, action, params, provider, accountId, generation }), action);
      } catch {
        // A transport can throw after the gateway accepts the send.
        disposition = { status: 'unknown', id: null, code: 'TRANSPORT_FAILED' };
      }
      return withWriteTransaction(this.#db, () => {
        this.#assertSender(handle);
        this.#db.prepare(`UPDATE whale_outbox_records SET
          status = ?, finished_at = ?, message_id = ?, outcome_code = ?
          WHERE account_id = ? AND idempotency_key = ? AND status = 'dispatching'`)
          .run(disposition.status, Date.now(), disposition.id, disposition.code, this.#accountId, key);
        return decode(this.#record(key));
      });
    } finally {
      this.#inFlight--;
    }
  }

  reconcileUnknown(handle, key, evidence) {
    checkedKey(key);
    return withWriteTransaction(this.#db, () => {
      this.#assertSender(handle);
      const row = this.#record(key);
      if (row?.status !== 'unknown') throw new OutboxError('REQUEST_NOT_UNKNOWN');
      const disposition = resultOf(evidence, row.action);
      if (!['confirmed', 'rejected'].includes(disposition.status)) throw new OutboxError('INVALID_RECONCILIATION');
      this.#db.prepare(`UPDATE whale_outbox_records SET
        status = ?, reconciled_at = ?, message_id = ?, prior_unknown_code = outcome_code, outcome_code = ?
        WHERE account_id = ? AND idempotency_key = ?`)
        .run(disposition.status, Date.now(), disposition.id, disposition.code, this.#accountId, key);
      return decode(this.#record(key));
    });
  }

  close() {
    if (this.#inFlight) throw new OutboxError('SEND_IN_PROGRESS');
    this.#db.close();
  }
}
