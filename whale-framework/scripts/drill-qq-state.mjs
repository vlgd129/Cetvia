import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { backup } from 'node:sqlite';
import { Inbox } from '../src/storage/inbox.mjs';
import { openMessageDatabase } from '../src/storage/message-database.mjs';
import { Outbox } from '../src/storage/outbox.mjs';
import { QqSendControl } from '../src/storage/qq-send-control.mjs';

const accountId = '81001';
const provider = 'fixture';
const consumer = 'fixture-consumer';
const promote = { runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 };
const rollback = { runner: 'snowluma', expectedRunner: 'new', expectedGeneration: 2 };
const request = key => ({ key, action: 'send_private_msg', params: { user_id: 81002, message: 'fixture-send' } });
const welcome = { post_type: 'message', self_id: accountId, user_id: '81002',
  message_id: '101', message_type: 'private', message: 'fixture-inbox' };

function checkIntegrity(file) {
  const db = openMessageDatabase(file, { readOnly: true });
  try {
    const integrity = db.prepare('PRAGMA integrity_check').all();
    assert.deepEqual(integrity.map(row => row.integrity_check), ['ok']);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
}

async function backupFile(file, destination) {
  const db = openMessageDatabase(file, { readOnly: true });
  try { await backup(db, destination); }
  finally { db.close(); }
}

function startInterruptedSender(file) {
  const module = new URL('../src/storage/outbox.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', [
    'import { Outbox } from ' + JSON.stringify(module) + ';',
    'const outbox = new Outbox({ file: process.argv[1], accountId: ' + JSON.stringify(accountId) + ',',
    'provider: ' + JSON.stringify(provider) + ', requireRunner: true });',
    'const sender = outbox.claimSender({ owner: "fixture-child" });',
    'outbox.enqueue(' + JSON.stringify(request('fixture-interrupted')) + ');',
    'await outbox.dispatch(sender, "fixture-interrupted", () => process.exit(27));'
  ].join('\n'), file], { timeout: 5000, stdio: 'ignore', windowsHide: true });
  assert.equal(child.status, 27);
}

async function drillSender(outbox, control, file) {
  assert.throws(() => outbox.claimSender({ owner: 'fixture' }), { code: 'RUNNER_INACTIVE' });
  assert.deepEqual(control.switchRunner(promote), { runner: 'new', generation: 2 });
  await assert.rejects(control.runLegacySend(() => assert.fail('inactive sender reached transport'), () => true),
    { code: 'RUNNER_INACTIVE' });
  startInterruptedSender(file);
  assert.equal(outbox.get('fixture-interrupted').status, 'dispatching');
  assert.throws(() => control.switchRunner(rollback), { code: 'SEND_IN_PROGRESS' });
  const sender = outbox.recoverSender({ owner: 'fixture', expectedGeneration: 1 });
  const unknown = outbox.get('fixture-interrupted');
  assert.equal(unknown.status, 'unknown');
  assert.equal(unknown.code, 'INTERRUPTED_DISPATCH');
  assert.throws(() => control.switchRunner(rollback), { code: 'SEND_OUTCOME_UNKNOWN' });
  let retries = 0;
  const duplicate = await outbox.dispatch(sender, unknown.key, () => { retries++; });
  assert.equal(duplicate.status, 'unknown');
  assert.equal(retries, 0);
  const reconciled = outbox.reconcileUnknown(sender, unknown.key, { status: 'confirmed', messageId: '-42' });
  assert.equal(reconciled.priorUnknownCode, 'INTERRUPTED_DISPATCH');
  outbox.enqueue(request('fixture-pending'));
  outbox.releaseSender(sender);
  assert.deepEqual(control.switchRunner(rollback), { runner: 'snowluma', generation: 3 });
  assert.equal(outbox.get('fixture-pending').code, 'RUNNER_CHANGED');
  assert.equal(await control.runLegacySend(() => 'fixture-delivered', () => true), 'fixture-delivered');
  assert.throws(() => outbox.claimSender({ owner: 'fixture' }), { code: 'RUNNER_INACTIVE' });
}

let phase = 'arguments';

async function drill(root) {
  const file = path.join(root, 'source.db');
  const snapshot = path.join(root, 'snapshot.db');
  const restored = path.join(root, 'restored.db');
  const checks = [];
  phase = 'initialization';
  const control = new QqSendControl({ file, accountId });
  let outbox;
  let inbox;
  try {
    outbox = new Outbox({ file, accountId, provider, requireRunner: true });
    inbox = new Inbox({ file, accountId, provider });
    const first = inbox.record(welcome);
    assert.equal(first.status, 'inserted');
    assert.equal(inbox.advanceCursor({ consumer, expectedSequence: 0, throughSequence: first.sequence }).advanced, true);
    inbox.markGap({ reason: 'fixture-disconnect', afterSequence: first.sequence });

    phase = 'interrupted-send-and-handoff';
    await drillSender(outbox, control, file);
    checks.push(phase);

    phase = 'online-backup';
    assert.ok(fs.statSync(file + '-wal').size > 0);
    await backupFile(file, snapshot);
    checkIntegrity(snapshot);
    checks.push(phase);

    // This later source write must be absent from the independent snapshot.
    inbox.record({ ...welcome, message_id: '102' });
    assert.equal(inbox.stats().messages, 2);

    phase = 'failed-backup-and-corruption';
    const badParent = path.join(root, 'destination-is-a-file');
    fs.writeFileSync(badParent, 'fixture', { flag: 'wx' });
    await assert.rejects(backupFile(file, path.join(badParent, 'backup.db')), { code: 'ERR_SQLITE_ERROR' });
    assert.equal(inbox.stats().messages, 2);
    assert.equal(control.state().generation, 3);
    const corrupt = path.join(root, 'corrupt.db');
    fs.writeFileSync(corrupt, 'not a database', { flag: 'wx' });
    assert.throws(() => checkIntegrity(corrupt), { code: 'ERR_SQLITE_ERROR' });
    checkIntegrity(snapshot);
    checks.push(phase);
  } finally {
    inbox?.close();
    outbox?.close();
    control.close();
  }

  phase = 'restore-state';
  await backupFile(snapshot, restored);
  checkIntegrity(restored);
  const recoveredInbox = new Inbox({ file: restored, accountId, provider });
  let recoveredOutbox;
  let recoveredControl;
  try {
    recoveredOutbox = new Outbox({ file: restored, accountId, provider, requireRunner: true });
    recoveredControl = new QqSendControl({ file: restored, accountId, readOnly: true });
    assert.equal(recoveredInbox.stats().messages, 1);
    assert.equal(recoveredInbox.cursor(consumer), 1);
    assert.equal(recoveredInbox.gaps()[0]?.afterSequence, 1);
    assert.equal(recoveredInbox.record(welcome).status, 'duplicate');
    assert.equal(recoveredInbox.stats().messages, 1);
    assert.equal(recoveredOutbox.get('fixture-interrupted').status, 'confirmed');
    assert.equal(recoveredOutbox.get('fixture-pending').code, 'RUNNER_CHANGED');
    assert.equal(recoveredControl.state().runner, 'snowluma');
    assert.equal(recoveredControl.state().generation, 3);
    checks.push(phase);
  } finally {
    recoveredControl?.close();
    recoveredOutbox?.close();
    recoveredInbox.close();
  }
  return checks;
}

try {
  assert.equal(process.argv.length, 2);
  const temporary = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), 'whale-state-drill-'));
  let checks;
  try { checks = await drill(temporary); }
  finally {
    const completedPhase = phase;
    phase = 'cleanup';
    for (const entry of fs.readdirSync(temporary)) fs.unlinkSync(path.join(temporary, entry));
    fs.rmdirSync(temporary);
    phase = completedPhase;
  }
  console.log(JSON.stringify({ status: 'passed', environment: 'synthetic', checks }, null, 2));
} catch {
  console.error(JSON.stringify({ status: 'failed', environment: 'synthetic', phase }));
  process.exitCode = 1;
}
