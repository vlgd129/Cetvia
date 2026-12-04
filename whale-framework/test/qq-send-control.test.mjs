import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Outbox } from '../src/storage/outbox.mjs';
import { QqSendControl } from '../src/storage/qq-send-control.mjs';

const accountId = '81001';
const request = key => ({ key, action: 'send_private_msg', params: { user_id: 123, message: 'local fixture' } });
const confirmed = { status: 'confirmed', messageId: '-44' };

function setup(t) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, 'whale-runner-'));
  const file = path.join(root, 'send.db');
  const control = new QqSendControl({ file, accountId });
  const outbox = new Outbox({ file, accountId, provider: 'snowluma', requireRunner: true });
  const otherConnections = [];
  t.after(() => {
    for (const connection of otherConnections) connection.close();
    outbox.close();
    control.close();
    assert.match(path.relative(parent, fs.realpathSync.native(root)), /^whale-runner-[^/\\]+$/);
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (error) {
      if (error?.code !== 'EPERM') throw error;
    }
  });
  const openLegacy = () => {
    const connection = new QqSendControl({ file, accountId, initialize: false });
    otherConnections.push(connection);
    return connection;
  };
  return { file, control, outbox, openLegacy };
}

test('attach-only runners reject a missing path and accounts outside the shared gate', t => {
  const { file, control } = setup(t);
  const typo = path.join(path.dirname(file), 'typo.db');
  assert.throws(() => new QqSendControl({ file: typo, accountId, initialize: false }), { code: 'SEND_CONTROL_NOT_INITIALIZED' });
  assert.equal(fs.existsSync(typo), false);
  assert.throws(() => new QqSendControl({ file, accountId: '81002', initialize: false }), { code: 'SEND_CONTROL_NOT_INITIALIZED' });
  assert.throws(() => new Outbox({ file, accountId: '81002', provider: 'snowluma', requireRunner: true }), { code: 'RUNNER_NOT_INITIALIZED' });
  assert.equal(control.state().runner, 'snowluma');
});

test('read-only preflight reports current handoff blockers and leaves the ledger intact', async t => {
  const { file, control, outbox } = setup(t);
  const view = new QqSendControl({ file, accountId, readOnly: true });
  t.after(() => view.close());
  const promote = { runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 };
  const rollback = { runner: 'snowluma', expectedRunner: 'new', expectedGeneration: 2 };
  const cli = fileURLToPath(new URL('../scripts/qq-send-runner.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, 'preflight', 'new', '--from', 'snowluma', '--generation', '1',
    '--database', file, ...args], { env: { ...process.env, WHALE_ONEBOT_SELF_ID: accountId }, encoding: 'utf8', timeout: 5000 });
  assert.equal(view.handoffPreflight(promote).status, 'ready');
  const ledgerOnly = run();
  assert.equal(ledgerOnly.status, 0);
  assert.equal(JSON.parse(ledgerOnly.stdout).legacyConfig, 'not-checked');
  assert.equal(control.state().generation, 1);
  let finish;
  const inflight = control.runLegacySend(() => new Promise(resolve => { finish = resolve; }), () => false,
    { action: 'send_private_msg' });
  try {
    assert.deepEqual(view.handoffPreflight(promote).blockers, ['SEND_IN_PROGRESS']);
    const blocked = run();
    assert.equal(blocked.status, 2, blocked.stderr);
    assert.doesNotMatch(blocked.stdout, /81001|send_private_msg|permit|local fixture/);
  } finally { finish(null); await inflight; }
  assert.deepEqual(view.handoffPreflight(promote).blockers, ['SEND_OUTCOME_UNKNOWN']);
  const [attempt] = control.state().legacyAttempts;
  control.acknowledgeLegacyAttempt({ id: attempt.id, expectedGeneration: 1 });
  control.switchRunner(promote);
  const handle = outbox.claimSender({ owner: 'fixture' });
  outbox.enqueue(request('fixture-pending'));
  assert.deepEqual(view.handoffPreflight(rollback).blockers, ['NEW_SENDER_STILL_CLAIMED', 'PENDING_SENDS']);
  outbox.releaseSender(handle);
  assert.deepEqual(view.handoffPreflight(rollback).blockers, ['PENDING_SENDS']);
  assert.throws(() => view.switchRunner(rollback), /readonly|read.only/i);
  assert.equal(control.state().runner, 'new');
});

test('preflight can verify the installed legacy sender configuration without exposing it', t => {
  const { file, control } = setup(t);
  const root = path.dirname(file);
  const filename = path.join(root, 'legacy-config.json');
  const modulePath = fileURLToPath(new URL('../src/storage/qq-send-control.mjs', import.meta.url));
  const sender = { accountId, databasePath: file, modulePath };
  const accessToken = 'fixture-private-token';
  const cli = fileURLToPath(new URL('../scripts/qq-send-runner.mjs', import.meta.url));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--database', file], {
    env: { ...process.env, WHALE_ONEBOT_SELF_ID: accountId }, encoding: 'utf8', timeout: 5000
  });
  const promote = ['new', '--from', 'snowluma', '--generation', '1'];
  const expectBlockedSwitch = (expected, ...args) => {
    const result = run('switch', ...promote, ...args);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, new RegExp(expected));
    assert.equal(control.state().generation, 1);
  };
  const checkConfig = (snowluma, expected, runner) => {
    const bytes = '\uFEFF' + JSON.stringify({ runner, snowluma: { accessToken, ...snowluma } });
    fs.writeFileSync(filename, bytes);
    const result = run('preflight', ...promote, '--legacy-config', filename);
    assert.equal(result.status, expected ? 2 : 0, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.legacyConfig, expected ? 'blocked' : 'matched');
    assert.deepEqual(report.blockers, expected ? [expected] : []);
    assert.doesNotMatch(result.stdout + result.stderr, /fixture-private-token|81001|legacy-config\.json|send\.db/);
    if (expected) expectBlockedSwitch(expected, '--legacy-config', filename);
    assert.equal(fs.readFileSync(filename, 'utf8'), bytes);
  };
  expectBlockedSwitch('LEGACY_CONFIG_REQUIRED');
  checkConfig({}, 'LEGACY_SENDER_NOT_MANAGED');
  checkConfig({ senderControl: sender, fixedGateway: true }, 'LEGACY_SENDER_NOT_MANAGED');
  checkConfig({ senderControl: sender }, 'LEGACY_SENDER_NOT_MANAGED', 'new');
  checkConfig({ senderControl: { ...sender, accountId: '81002' } }, 'LEGACY_SENDER_ACCOUNT_MISMATCH');
  checkConfig({ senderControl: { ...sender, databasePath: modulePath } }, 'LEGACY_SENDER_LEDGER_MISMATCH');
  checkConfig({ senderControl: { ...sender, modulePath: root } }, 'LEGACY_SENDER_MODULE_UNAVAILABLE');
  checkConfig({ senderControl: sender });
  const switched = run('switch', ...promote, '--legacy-config', filename);
  assert.equal(switched.status, 0, switched.stderr);
  assert.equal(control.state().runner, 'new');
  const rollback = run('switch', 'snowluma', '--from', 'new', '--generation', '2', '--legacy-config', filename);
  assert.equal(rollback.status, 0, rollback.stderr);
  assert.deepEqual(control.state(), { runner: 'snowluma', generation: 3, legacyAttempts: [],
    newOutbox: { claimed: false, pending: 0, dispatching: 0, unknown: 0 } });
});

test('initializing a gate cannot admit the legacy runner during a standalone Outbox dispatch', async t => {
  const { file } = setup(t);
  const unregistered = '81002';
  const existing = new Outbox({ file, accountId: unregistered, provider: 'snowluma' });
  try {
    const handle = existing.claimSender({ owner: 'standalone' });
    existing.enqueue(request('standalone'));
    let finish;
    const inFlight = existing.dispatch(handle, 'standalone', () => new Promise(resolve => { finish = resolve; }));
    try {
      assert.throws(() => new QqSendControl({ file, accountId: unregistered }), { code: 'SEND_IN_PROGRESS' });
      assert.throws(() => new QqSendControl({ file, accountId: unregistered, initialize: false }), { code: 'SEND_CONTROL_NOT_INITIALIZED' });
    } finally { finish(confirmed); await inFlight; }
    existing.releaseSender(handle);
    const attached = new QqSendControl({ file, accountId: unregistered });
    try { assert.equal(attached.state().runner, 'snowluma'); }
    finally { attached.close(); }
  } finally { existing.close(); }
});

test('only the selected runner can send, with both directions fenced during a handoff', async t => {
  const { control, outbox, openLegacy } = setup(t);
  const oldBridge = openLegacy();
  const operator = (runner, expectedRunner, expectedGeneration) => control.switchRunner({ runner, expectedRunner, expectedGeneration });
  const result = { status: 'ok', retcode: 0 };
  let completeLegacy;
  const oldSend = oldBridge.runLegacySend(() => new Promise(resolve => { completeLegacy = resolve; }), () => true);
  assert.deepEqual(control.state().legacyAttempts.map(entry => entry.status), ['in_flight']);
  assert.throws(() => outbox.claimSender({ owner: 'framework' }), { code: 'RUNNER_INACTIVE' });
  assert.throws(() => operator('new', 'snowluma', 1), { code: 'SEND_IN_PROGRESS' });
  completeLegacy(result);
  assert.equal(await oldSend, result);
  assert.deepEqual(operator('new', 'snowluma', 1), { runner: 'new', generation: 2 });
  assert.throws(() => operator('new', 'snowluma', 1), { code: 'RUNNER_CHANGED' });
  await assert.rejects(oldBridge.runLegacySend(() => assert.fail('inactive legacy sender reached transport'), () => true), { code: 'RUNNER_INACTIVE' });

  const handle = outbox.claimSender({ owner: 'framework' });
  outbox.enqueue(request('current'));
  outbox.enqueue(request('queued-before-rollback'));
  let completeNew;
  const newSend = outbox.dispatch(handle, 'current', () => new Promise(resolve => { completeNew = resolve; }));
  assert.throws(() => operator('snowluma', 'new', 2), { code: 'SEND_IN_PROGRESS' });
  completeNew(confirmed);
  assert.equal((await newSend).status, 'confirmed');
  assert.throws(() => operator('snowluma', 'new', 2), { code: 'NEW_SENDER_STILL_CLAIMED' });
  outbox.releaseSender(handle);
  assert.deepEqual(operator('snowluma', 'new', 2), { runner: 'snowluma', generation: 3 });
  assert.equal(outbox.get('queued-before-rollback').code, 'RUNNER_CHANGED');
  assert.equal(await oldBridge.runLegacySend(() => result, () => true), result);
  await assert.rejects(outbox.dispatch(handle, 'current', () => assert.fail('released sender reached transport')), { code: 'STALE_SENDER' });
});

test('an ambiguous legacy response persists until explicitly reconciled', async t => {
  const { control, openLegacy } = setup(t);
  await assert.rejects(control.runLegacySend(() => { throw Error('fixture disconnect'); }, () => true, {
    action: 'send_private_msg'
  }), { message: 'fixture disconnect' });
  const second = openLegacy();
  const [attempt] = second.state().legacyAttempts;
  assert.equal(attempt.status, 'unknown');
  assert.equal(attempt.action, 'send_private_msg');
  assert.ok(Number.isSafeInteger(attempt.startedAt));
  assert.throws(() => second.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 }), { code: 'SEND_OUTCOME_UNKNOWN' });
  assert.throws(() => second.acknowledgeLegacyAttempt({ id: attempt.id, expectedGeneration: 2 }), { code: 'LEGACY_ATTEMPT_CHANGED' });
  second.acknowledgeLegacyAttempt({ id: attempt.id, expectedGeneration: 1 });
  assert.equal(second.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 }).runner, 'new');
});

test('an exited legacy process leaves a reservation that requires an explicit outcome check', t => {
  const { file, control } = setup(t);
  const module = new URL('../src/storage/qq-send-control.mjs', import.meta.url).href;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { QqSendControl } from ${JSON.stringify(module)};
    const control = new QqSendControl({ file: process.env.WHALE_FIXTURE_SEND_DB, accountId: '${accountId}' });
    await control.runLegacySend(() => process.exit(0), () => true);
  `], { env: { ...process.env, WHALE_FIXTURE_SEND_DB: file }, timeout: 5000 });
  assert.equal(child.status, 0);
  const [attempt] = control.state().legacyAttempts;
  assert.equal(attempt.status, 'in_flight');
  assert.throws(() => control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 }), { code: 'SEND_IN_PROGRESS' });
  control.acknowledgeLegacyAttempt({ id: attempt.id, expectedGeneration: 1 });
  assert.equal(control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 }).runner, 'new');
});

test('a new send with an unknown outcome also blocks rollback until reconciled', async t => {
  const { control, outbox } = setup(t);
  control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 });
  const handle = outbox.claimSender({ owner: 'framework' });
  outbox.enqueue(request('ambiguous'));
  await outbox.dispatch(handle, 'ambiguous', () => ({ status: 'unknown' }));
  assert.throws(() => control.switchRunner({ runner: 'snowluma', expectedRunner: 'new', expectedGeneration: 2 }), { code: 'SEND_OUTCOME_UNKNOWN' });
  outbox.reconcileUnknown(handle, 'ambiguous', confirmed);
  outbox.releaseSender(handle);
  assert.equal(control.switchRunner({ runner: 'snowluma', expectedRunner: 'new', expectedGeneration: 2 }).runner, 'snowluma');
});

test('operator CLI lists sanitized unknown records and reconciles a verified receipt', async t => {
  const { file, control, outbox } = setup(t);
  control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 });
  const handle = outbox.claimSender({ owner: 'fixture' });
  outbox.enqueue(request('operator-review'));
  await outbox.dispatch(handle, 'operator-review', () => ({ status: 'unknown', code: 'REQUEST_TIMEOUT' }));
  outbox.releaseSender(handle);

  const cli = fileURLToPath(new URL('../scripts/qq-send-runner.mjs', import.meta.url));
  const env = { ...process.env, WHALE_ONEBOT_SELF_ID: accountId };
  const run = (...args) => spawnSync(process.execPath, [cli, ...args, '--database', file, '--provider', 'snowluma'],
    { env, encoding: 'utf8', timeout: 5000 });
  const status = run('outbox-status');
  assert.equal(status.status, 0, status.stderr);
  assert.equal(JSON.parse(status.stdout).unknown[0].key, 'operator-review');
  assert.doesNotMatch(status.stdout, /local fixture|user_id/);
  assert.equal(run('outbox-reconcile', 'operator-review', '--message-id=-44', '--verified-unsent').status, 1);
  const reconciled = run('outbox-reconcile', 'operator-review', '--message-id=-44');
  assert.equal(reconciled.status, 0, reconciled.stderr);
  assert.equal(JSON.parse(reconciled.stdout).outcome, 'confirmed');
  assert.equal(control.switchRunner({ runner: 'snowluma', expectedRunner: 'new', expectedGeneration: 2 }).runner, 'snowluma');
});
