import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Inbox, oneBotInboxScope } from '../src/storage/inbox.mjs';

function fixture(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'whale-inbox-'));
  const file = path.join(root, 'messages.db');
  const open = (scope = {}) => new Inbox({ file, provider: 'onebot', accountId: '9000', ...scope });
  t.after(() => {
    assert.match(path.relative(parent, fs.realpathSync.native(root)), /^whale-inbox-[^/\\]+$/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { root, file, open };
}

function message(id, extra = {}) {
  return { self_id: 9000, user_id: 123, message_id: id, post_type: 'message', message_type: 'private',
    time: 1795600000, message: [{ type: 'text', data: { text: '测试' } }], ...extra };
}

test('reopening a SQLite inbox preserves raw media and stable local sequences', t => {
  const { open } = fixture(t);
  const raw = message('-9007199254740993', { message: [
    { type: 'reply', data: { id: '-52' } },
    { type: 'image', data: { file: 'fixture.jpg', summary: '图片', future: { kept: true } } },
    { type: 'record', data: { file: 'fixture.silk' } }, { type: 'forward', data: { id: 'fixture-forward' } }
  ] });
  let inbox = open();
  let first;
  try { first = inbox.record(raw); } finally { inbox.close(); }
  inbox = open();
  try {
    assert.equal(first.status, 'inserted');
    assert.deepEqual(inbox.record(structuredClone(raw)), { status: 'duplicate', sequence: first.sequence });
    const second = inbox.record(message(-2));
    assert.ok(second.sequence > first.sequence);
    const [row] = inbox.read({ limit: 1 });
    assert.deepEqual(row.event, raw);
    assert.equal(row.messageId, '-9007199254740993');
    assert.deepEqual(inbox.read({ afterSequence: first.sequence }).map(item => item.sequence), [second.sequence]);
  } finally { inbox.close(); }
});

test('duplicate reserialization is equivalent while conflicting versions are retained and flagged', t => {
  const { open } = fixture(t);
  const inbox = open();
  try {
    const original = message(-41);
    const first = inbox.record(original).sequence;
    const reordered = Object.fromEntries(Object.entries(message('-41', { self_id: '9000', user_id: '123' })).reverse());
    assert.deepEqual(inbox.record(reordered), { status: 'duplicate', sequence: first });
    const changed = message('-41', { message: 'changed fixture' });
    assert.equal(inbox.record(changed).status, 'conflict');
    assert.equal(inbox.record(changed).status, 'conflict');
    assert.deepEqual(inbox.stats(), { messages: 1, conflicts: 1, gaps: 1, latestSequence: first });
    assert.equal(inbox.gaps()[0].reason, 'message-conflict');
    assert.equal(inbox.read()[0].conflicted, true);
    assert.deepEqual(inbox.read()[0].event, original);
  } finally { inbox.close(); }
});

test('same provider ID in different conversations or directions stays distinct', t => {
  const { open } = fixture(t);
  const inbox = open();
  try {
    const inbound = inbox.record(message(-41));
    const group = inbox.record(message(-41, { message_type: 'group', group_id: 456 }));
    const sent = message(-41, { user_id: 9000, target_id: 123, post_type: 'message_sent' });
    const outbound = inbox.record(sent);
    assert.equal(new Set([inbound.sequence, group.sequence, outbound.sequence]).size, 3);
    assert.deepEqual(inbox.record({ ...sent, post_type: 'message' }), { status: 'duplicate', sequence: outbound.sequence });
    assert.deepEqual(inbox.read().map(({ scope, direction }) => [scope, direction]), [
      ['private:123', 'inbound'], ['group:456', 'inbound'], ['private:123', 'outbound']
    ]);
  } finally { inbox.close(); }
});

test('scoped cursors persist, reject foreign sequence anchors and prevent stale commits', t => {
  const { open } = fixture(t);
  const first = open();
  const otherAccount = open({ accountId: '9001' });
  const otherProvider = open({ provider: 'other-onebot' });
  const secondWorker = open();
  try {
    const start = first.record(message(1)).sequence;
    const other = otherAccount.record(message(1, { self_id: 9001 })).sequence;
    const alternative = otherProvider.record(message(1)).sequence;
    const end = first.record(message(2)).sequence;
    assert.deepEqual(first.read().map(row => row.sequence), [start, end]);
    assert.equal(otherAccount.cursor('worker'), 0);
    assert.equal(otherProvider.cursor('worker'), 0);
    for (const throughSequence of [other, alternative, end + 1]) {
      assert.throws(() => first.advanceCursor({ consumer: 'worker', expectedSequence: 0, throughSequence }), { code: 'INVALID_SEQUENCE' });
    }
    assert.throws(() => first.markGap({ reason: 'transport-disconnect', afterSequence: other }), { code: 'INVALID_SEQUENCE' });
    assert.deepEqual(first.advanceCursor({ consumer: 'worker', expectedSequence: 0, throughSequence: start }), { advanced: true, sequence: start });
    assert.deepEqual(secondWorker.advanceCursor({ consumer: 'worker', expectedSequence: 0, throughSequence: end }), { advanced: false, sequence: start });
    assert.equal(secondWorker.cursor('another-worker'), 0);
    assert.equal(secondWorker.cursor('worker'), start);
    assert.throws(() => first.advanceCursor({ consumer: 'worker', expectedSequence: start, throughSequence: 0 }), { code: 'INVALID_SEQUENCE' });
    const gap = first.markGap({ reason: 'transport-disconnect' });
    assert.equal(secondWorker.gaps()[0].afterSequence, end);
    assert.equal(secondWorker.gaps()[0].id, gap);
  } finally { first.close(); otherAccount.close(); otherProvider.close(); secondWorker.close(); }
  const resumed = open();
  try { assert.equal(resumed.cursor('worker'), resumed.read()[0].sequence); }
  finally { resumed.close(); }
});

test('invalid identities and unsafe numeric IDs do not create inbox entries', t => {
  const { open } = fixture(t);
  const inbox = open();
  try {
    assert.throws(() => inbox.record(message(9007199254740992)), { code: 'INVALID_EVENT' });
    assert.throws(() => inbox.record(message(1, { self_id: 9999 })), { code: 'ACCOUNT_MISMATCH' });
    assert.throws(() => inbox.record(message(1, { user_id: 9000, post_type: 'message_sent' })), { code: 'INVALID_EVENT' });
    assert.throws(() => oneBotInboxScope({ post_type: 'notice' }), { code: 'INVALID_EVENT' });
    assert.throws(() => inbox.markGap({ reason: 'contains private fixture text!' }), { code: 'INVALID_GAP_REASON' });
    assert.equal(inbox.latestSequence(), 0);
  } finally { inbox.close(); }
});

test('an unrelated SQLite file is rejected before making changes', t => {
  const { root, open } = fixture(t);
  const foreign = path.join(root, 'foreign.db');
  const db = new DatabaseSync(foreign);
  db.exec('CREATE TABLE memory (content TEXT); INSERT INTO memory VALUES (\'original fixture\');');
  db.close();
  const before = fs.readFileSync(foreign);
  assert.throws(() => open({ file: foreign }), { code: 'FOREIGN_DATABASE' });
  assert.deepEqual(fs.readFileSync(foreign), before);
  assert.equal(fs.existsSync(foreign + '-wal'), false);
});

test('a read-only inbox can inspect gaps in a closed database with no write access', t => {
  const { file, open } = fixture(t);
  const writer = open();
  writer.record(message(1));
  writer.markGap({ reason: 'transport-disconnect' });
  writer.close();
  const before = fs.readFileSync(file);
  const reader = open({ readOnly: true });
  try {
    assert.deepEqual(reader.gaps().map(gap => gap.reason), ['transport-disconnect']);
    assert.throws(() => reader.markGap({ reason: 'manual-test' }));
  } finally { reader.close(); }
  assert.deepEqual(fs.readFileSync(file), before);
});
