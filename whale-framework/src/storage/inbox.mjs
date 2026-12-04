import { createHash } from 'node:crypto';
import { openMessageDatabase, withWriteTransaction } from './message-database.mjs';

const MAX_PAYLOAD_BYTES = 4 * 1024 * 1024;
const SLUG = /^[a-z][a-z0-9-]{0,63}$/;
const CURSOR_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/;
const CONVERSATION = /^(private|group):[1-9]\d{0,31}$/;

function fail(code, message) {
  throw Object.assign(new Error(message), { code });
}

function qqId(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
  }
  return typeof value === 'string' && /^[1-9]\d{0,31}$/.test(value) ? value : null;
}

function providerMessageId(value) {
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value !== 0 ? String(value) : null;
  }
  return typeof value === 'string' && value.length > 0 && value.length <= 128 &&
    value !== '0' && !/[\s\u0000-\u001f\u007f]/u.test(value) ? value : null;
}

export function oneBotInboxScope(event) {
  if (!event || !['message', 'message_sent'].includes(event.post_type)) {
    fail('INVALID_EVENT', 'Expected a OneBot message event');
  }
  const accountId = qqId(event.self_id);
  const senderId = qqId(event.user_id ?? event.sender?.user_id);
  const messageId = providerMessageId(event.message_id);
  const kind = event.message_type;
  const outbound = event.post_type === 'message_sent' || senderId === accountId;
  const peer = kind === 'group' ? qqId(event.group_id) : outbound ? qqId(event.target_id) : senderId;
  if (!accountId || !senderId || !messageId || !['private', 'group'].includes(kind) || !peer ||
      (event.post_type === 'message_sent' && senderId !== accountId) ||
      !(typeof event.message === 'string' || Array.isArray(event.message) || typeof event.raw_message === 'string')) {
    fail('INVALID_EVENT', 'Invalid OneBot message identity or payload');
  }
  return { accountId, scope: `${kind}:${peer}`, messageId, eventType: event.post_type,
    direction: outbound ? 'outbound' : 'inbound' };
}

function orderedJson(value) {
  if (Array.isArray(value)) return '[' + value.map(orderedJson).join(',') + ']';
  if (!value || typeof value !== 'object') return JSON.stringify(value);
  const entries = Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${orderedJson(value[key])}`);
  return '{' + entries.join(',') + '}';
}

function messageDigest(payload, identity) {
  const event = JSON.parse(payload);
  // The original packet remains intact. Only ID representation and the two
  // equivalent outbound event labels are normalized for duplicate comparison.
  event.message_id = identity.messageId;
  event.self_id = identity.accountId;
  if (identity.direction === 'outbound') event.post_type = 'message_sent';
  for (const key of ['user_id', 'group_id', 'target_id']) {
    if (qqId(event[key])) event[key] = String(event[key]);
  }
  if (qqId(event.sender?.user_id)) event.sender.user_id = String(event.sender.user_id);
  return createHash('sha256').update(orderedJson(event)).digest('hex');
}

function position(value) {
  if (!Number.isSafeInteger(value) || value < 0) fail('INVALID_SEQUENCE', 'Invalid message sequence');
  return value;
}

function pageSize(value) {
  if (!Number.isInteger(value) || value < 1 || value > 500) fail('INVALID_LIMIT', 'Invalid page size');
  return value;
}

function consumerName(value) {
  if (typeof value !== 'string' || !CURSOR_NAME.test(value)) fail('INVALID_CONSUMER', 'Invalid consumer name');
  return value;
}

const schema = `
  CREATE TABLE IF NOT EXISTS whale_inbox_messages (
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    account_id TEXT NOT NULL,
    conversation TEXT NOT NULL,
    direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
    message_id TEXT NOT NULL,
    event_type TEXT NOT NULL CHECK (event_type IN ('message','message_sent')),
    received_at INTEGER NOT NULL,
    digest TEXT NOT NULL,
    payload TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('live','history')),
    UNIQUE (provider, account_id, conversation, direction, message_id)
  ) STRICT;
  CREATE INDEX IF NOT EXISTS whale_inbox_messages_scope_seq
    ON whale_inbox_messages (provider, account_id, sequence);
  CREATE INDEX IF NOT EXISTS whale_inbox_messages_conversation_seq
    ON whale_inbox_messages (provider, account_id, conversation, sequence);
  CREATE TABLE IF NOT EXISTS whale_inbox_conflicts (
    message_sequence INTEGER NOT NULL REFERENCES whale_inbox_messages(sequence),
    digest TEXT NOT NULL,
    payload TEXT NOT NULL,
    received_at INTEGER NOT NULL,
    PRIMARY KEY (message_sequence, digest)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS whale_inbox_gaps (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    provider TEXT NOT NULL,
    account_id TEXT NOT NULL,
    after_sequence INTEGER NOT NULL,
    reason TEXT NOT NULL,
    marked_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS whale_inbox_gaps_scope_id
    ON whale_inbox_gaps (provider, account_id, id);
  CREATE TABLE IF NOT EXISTS whale_inbox_cursors (
    provider TEXT NOT NULL,
    account_id TEXT NOT NULL,
    consumer TEXT NOT NULL,
    sequence INTEGER NOT NULL,
    PRIMARY KEY (provider, account_id, consumer)
  ) STRICT;
`;

export class Inbox {
  #db;
  #scope;

  constructor({ file, provider, accountId, readOnly = false } = {}) {
    const identity = qqId(accountId);
    if (typeof provider !== 'string' || !SLUG.test(provider) || !identity) {
      fail('INVALID_INBOX_SCOPE', 'An inbox requires a provider and a QQ account');
    }
    this.#scope = [provider, identity];
    this.#db = openMessageDatabase(file, { readOnly });
    try {
      if (!readOnly) withWriteTransaction(this.#db, () => this.#db.exec(schema));
    }
    catch (error) { this.#db.close(); throw error; }
  }

  #prepare(event) {
    const identity = oneBotInboxScope(event);
    if (identity.accountId !== this.#scope[1]) fail('ACCOUNT_MISMATCH', 'Message belongs to a different account');
    let payload;
    let digest;
    try {
      payload = JSON.stringify(event);
      if (Buffer.byteLength(payload, 'utf8') > MAX_PAYLOAD_BYTES) {
        fail('PAYLOAD_TOO_LARGE', 'Message exceeds the inbox size limit');
      }
      digest = messageDigest(payload, identity);
    } catch (error) {
      if (error.code === 'PAYLOAD_TOO_LARGE') throw error;
      fail('INVALID_EVENT', 'Message could not be serialized');
    }
    return { identity, payload, digest };
  }

  #store({ identity, payload, digest }, source) {
    const parts = [...this.#scope, identity.scope, identity.direction, identity.messageId];
    const previous = this.#db.prepare(`SELECT sequence, digest, source FROM whale_inbox_messages
      WHERE provider = ? AND account_id = ? AND conversation = ? AND direction = ? AND message_id = ?`).get(...parts);
    if (!previous) {
      const result = this.#db.prepare(`INSERT INTO whale_inbox_messages
        (provider, account_id, conversation, direction, message_id, event_type, received_at, digest, payload, source)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...parts, identity.eventType, Date.now(), digest, payload, source);
      return { status: 'inserted', sequence: Number(result.lastInsertRowid) };
    }
    // History endpoints may return fewer fields than live events. Retain the
    // same sequence and replace the history view when a live packet arrives.
    if (source === 'live' && previous.source === 'history') {
      this.#db.prepare(`UPDATE whale_inbox_messages SET source = 'live', event_type = ?, digest = ?, payload = ?
        WHERE sequence = ?`).run(identity.eventType, digest, payload, previous.sequence);
    }
    if (source === 'history' || previous.source === 'history' || previous.digest === digest) {
      return { status: 'duplicate', sequence: previous.sequence };
    }
    const result = this.#db.prepare(`INSERT INTO whale_inbox_conflicts
      (message_sequence, digest, payload, received_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (message_sequence, digest) DO NOTHING`).run(previous.sequence, digest, payload, Date.now());
    if (result.changes) this.#writeGap('message-conflict', previous.sequence);
    return { status: 'conflict', sequence: previous.sequence };
  }

  record(event) {
    const packet = this.#prepare(event);
    return withWriteTransaction(this.#db, () => this.#store(packet, 'live'));
  }

  recordHistory(events) {
    if (!Array.isArray(events) || events.length > 100) fail('INVALID_HISTORY_PAGE', 'Invalid history page');
    const packets = events.map(event => this.#prepare(event));
    return withWriteTransaction(this.#db, () => {
      const counts = { inserted: 0, duplicate: 0 };
      for (const packet of packets) counts[this.#store(packet, 'history').status]++;
      return counts;
    });
  }

  latestSequence() {
    return this.#db.prepare(`SELECT coalesce(max(sequence), 0) AS latest FROM whale_inbox_messages
      WHERE provider = ? AND account_id = ?`).get(...this.#scope).latest;
  }

  #hasSequence(sequence) {
    if (!sequence) return true;
    return Boolean(this.#db.prepare(`SELECT 1 FROM whale_inbox_messages
      WHERE provider = ? AND account_id = ? AND sequence = ?`).get(...this.#scope, sequence));
  }

  #writeGap(reason, afterSequence) {
    return Number(this.#db.prepare(`INSERT INTO whale_inbox_gaps
      (provider, account_id, after_sequence, reason, marked_at) VALUES (?, ?, ?, ?, ?)`)
      .run(...this.#scope, afterSequence, reason, Date.now()).lastInsertRowid);
  }

  markGap({ reason, afterSequence } = {}) {
    if (typeof reason !== 'string' || !SLUG.test(reason)) fail('INVALID_GAP_REASON', 'Invalid gap reason');
    return withWriteTransaction(this.#db, () => {
      const sequence = afterSequence === undefined ? this.latestSequence() : position(afterSequence);
      if (!this.#hasSequence(sequence)) fail('INVALID_SEQUENCE', 'Gap anchor is outside this inbox');
      return this.#writeGap(reason, sequence);
    });
  }

  read({ afterSequence = 0, limit = 100 } = {}) {
    const rows = this.#db.prepare(`SELECT m.sequence, m.conversation AS scope, m.direction, m.message_id AS messageId,
      m.event_type AS eventType, m.received_at AS receivedAt, m.payload, m.source,
      EXISTS (SELECT 1 FROM whale_inbox_conflicts AS c WHERE c.message_sequence = m.sequence) AS conflicted
      FROM whale_inbox_messages AS m WHERE m.provider = ? AND m.account_id = ? AND m.sequence > ?
      ORDER BY m.sequence LIMIT ?`)
      .all(...this.#scope, position(afterSequence), pageSize(limit));
    return rows.map(({ payload, conflicted, ...row }) => ({ ...row, conflicted: Boolean(conflicted), event: JSON.parse(payload) }));
  }

  gaps({ afterId = 0, limit = 100 } = {}) {
    const rows = this.#db.prepare(`SELECT id, after_sequence AS afterSequence, reason, marked_at AS markedAt
      FROM whale_inbox_gaps WHERE provider = ? AND account_id = ? AND id > ? ORDER BY id LIMIT ?`)
      .all(...this.#scope, position(afterId), pageSize(limit));
    return rows.map(row => ({ ...row }));
  }

  latestInConversation({ scope, throughSequence } = {}) {
    if (typeof scope !== 'string' || !CONVERSATION.test(scope)) fail('INVALID_CONVERSATION', 'Invalid conversation');
    const row = this.#db.prepare(`SELECT sequence, message_id AS messageId, direction FROM whale_inbox_messages
      WHERE provider = ? AND account_id = ? AND conversation = ? AND sequence <= ?
      ORDER BY sequence DESC LIMIT 1`)
      .get(...this.#scope, scope, position(throughSequence));
    return row ? { ...row } : null;
  }

  cursor(consumer) {
    return this.#db.prepare(`SELECT sequence FROM whale_inbox_cursors
      WHERE provider = ? AND account_id = ? AND consumer = ?`).get(...this.#scope, consumerName(consumer))?.sequence ?? 0;
  }

  // Persist only after processing the whole page. A stale worker cannot move
  // another worker's cursor, and a crash before commit keeps the page readable.
  advanceCursor({ consumer, expectedSequence, throughSequence } = {}) {
    const name = consumerName(consumer);
    const expected = position(expectedSequence);
    const through = position(throughSequence);
    return withWriteTransaction(this.#db, () => {
      const current = this.cursor(name);
      if (current !== expected) return { advanced: false, sequence: current };
      if (through < current || !this.#hasSequence(through)) fail('INVALID_SEQUENCE', 'Invalid cursor target');
      if (through === current) return { advanced: false, sequence: current };
      this.#db.prepare(`INSERT INTO whale_inbox_cursors (provider, account_id, consumer, sequence)
        VALUES (?, ?, ?, ?) ON CONFLICT (provider, account_id, consumer) DO UPDATE SET sequence = excluded.sequence`)
        .run(...this.#scope, name, through);
      return { advanced: true, sequence: through };
    });
  }

  stats() {
    const scope = this.#scope;
    const count = (statement) => this.#db.prepare(statement).get(...scope).total;
    return {
      messages: count('SELECT count(*) AS total FROM whale_inbox_messages WHERE provider = ? AND account_id = ?'),
      conflicts: count(`SELECT count(*) AS total FROM whale_inbox_conflicts AS c
        JOIN whale_inbox_messages AS m ON m.sequence = c.message_sequence WHERE m.provider = ? AND m.account_id = ?`),
      gaps: count('SELECT count(*) AS total FROM whale_inbox_gaps WHERE provider = ? AND account_id = ?'),
      latestSequence: this.latestSequence()
    };
  }

  close() { this.#db.close(); }
}
