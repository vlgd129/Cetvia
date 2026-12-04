import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { QqSendControl, QqSendControlError } from '../src/storage/qq-send-control.mjs';
import { Outbox, OutboxError } from '../src/storage/outbox.mjs';

const OPERATIONS = new Set(['init', 'status', 'preflight', 'switch', 'ack-legacy', 'outbox-status', 'outbox-recover', 'outbox-reconcile']);
const WITH_VALUE = new Set(['preflight', 'switch', 'ack-legacy', 'outbox-reconcile']);
const invalid = () => new QqSendControlError('INVALID_RUNNER_COMMAND');

function legacyConfigBlocker(filename, database, accountId) {
  if (!path.isAbsolute(filename)) throw invalid();
  let config;
  try {
    if (!fs.statSync(filename).isFile()) return 'LEGACY_CONFIG_UNREADABLE';
    config = JSON.parse(fs.readFileSync(filename, 'utf8').replace(/^\uFEFF/, ''));
  } catch { return 'LEGACY_CONFIG_UNREADABLE'; }

  const snowluma = config?.snowluma;
  const sender = snowluma?.senderControl;
  if (sender === undefined || (config.runner !== undefined && config.runner !== 'snowluma') ||
      (snowluma.fixedGateway !== undefined && snowluma.fixedGateway !== false)) {
    return 'LEGACY_SENDER_NOT_MANAGED';
  }
  if (typeof sender?.accountId !== 'string' || typeof sender.databasePath !== 'string' ||
      typeof sender.modulePath !== 'string' || !path.isAbsolute(sender.databasePath) || !path.isAbsolute(sender.modulePath)) {
    return 'LEGACY_SENDER_CONFIG_INVALID';
  }
  if (sender.accountId !== accountId) return 'LEGACY_SENDER_ACCOUNT_MISMATCH';
  try {
    if (fs.realpathSync.native(sender.databasePath) !== fs.realpathSync.native(database)) return 'LEGACY_SENDER_LEDGER_MISMATCH';
  } catch { return 'LEGACY_SENDER_LEDGER_MISMATCH'; }
  try {
    if (fs.statSync(sender.modulePath).isFile()) return null;
  } catch {}
  return 'LEGACY_SENDER_MODULE_UNAVAILABLE';
}

function outboxCommand(operation, value, values, expectedGeneration, accountId) {
  const provider = values.provider ?? process.env.WHALE_ONEBOT_PROVIDER ?? 'onebot';
  const outbox = new Outbox({ file: values.database, provider, accountId, requireRunner: true });
  let handle;
  try {
    if (operation === 'outbox-status') {
      return { sender: outbox.senderState(), counts: outbox.stats(), unknown: outbox.list({ status: 'unknown' })
        .map(row => ({ key: row.key, action: row.action, provider: row.provider, code: row.code, finishedAt: row.finishedAt })) };
    }
    if (operation === 'outbox-recover') {
      if (expectedGeneration === null) throw invalid();
      const previous = outbox.senderState();
      if (previous.provider !== provider) throw new OutboxError('REQUEST_PROVIDER_MISMATCH');
      handle = outbox.recoverSender({ owner: 'operator-recovery', expectedGeneration });
      return { status: 'recovered', generation: handle.generation, counts: outbox.stats() };
    }

    const messageId = values['message-id'];
    const verifiedUnsent = values['verified-unsent'] === true;
    const verifiedApplied = values['verified-applied'] === true;
    if (Number(messageId !== undefined) + Number(verifiedUnsent) + Number(verifiedApplied) !== 1 ||
        (messageId !== undefined && !/^-?[1-9]\d{0,31}$/.test(messageId))) throw invalid();
    const row = outbox.get(value);
    if (row?.status !== 'unknown') throw new OutboxError('REQUEST_NOT_UNKNOWN');
    if (row.provider !== provider) throw new OutboxError('REQUEST_PROVIDER_MISMATCH');
    handle = outbox.claimSender({ owner: 'operator-reconciliation' });
    const evidence = verifiedUnsent ? { status: 'rejected', code: 'OPERATOR_VERIFIED_UNSENT' }
      : verifiedApplied ? { status: 'confirmed', applied: true } : { status: 'confirmed', messageId };
    const result = outbox.reconcileUnknown(handle, value, evidence);
    return { status: 'reconciled', outcome: result.status, key: result.key };
  } finally {
    try { if (handle) outbox.releaseSender(handle); }
    finally { outbox.close(); }
  }
}

let control;
try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    database: { type: 'string' }, from: { type: 'string' }, generation: { type: 'string' }, provider: { type: 'string' },
    'legacy-config': { type: 'string' },
    'message-id': { type: 'string' }, 'verified-unsent': { type: 'boolean' }, 'verified-applied': { type: 'boolean' }
  } });
  const [operation, value] = positionals;
  const legacyConfig = values['legacy-config'];
  if (!OPERATIONS.has(operation) || positionals.length !== (WITH_VALUE.has(operation) ? 2 : 1) ||
      !values.database || (legacyConfig !== undefined && operation !== 'preflight' && operation !== 'switch') ||
      (operation !== 'outbox-reconcile' &&
        (values['message-id'] !== undefined || values['verified-unsent'] || values['verified-applied']))) throw invalid();
  const accountId = process.env.WHALE_ONEBOT_SELF_ID;
  if (operation === 'switch') {
    if (!legacyConfig) throw new QqSendControlError('LEGACY_CONFIG_REQUIRED');
    const blocker = legacyConfigBlocker(legacyConfig, values.database, accountId);
    if (blocker) throw new QqSendControlError(blocker);
  }
  control = new QqSendControl({ file: values.database, accountId, initialize: operation === 'init',
    readOnly: operation === 'preflight' || operation === 'status' });
  const expectedGeneration = /^[1-9]\d*$/.test(values.generation ?? '') ? Number(values.generation) : null;
  let result;
  if (operation === 'preflight') {
    result = control.handoffPreflight({ runner: value, expectedRunner: values.from, expectedGeneration });
    result.legacyConfig = 'not-checked';
    if (legacyConfig !== undefined) {
      const blocker = legacyConfigBlocker(legacyConfig, values.database, accountId);
      result.legacyConfig = blocker ? 'blocked' : 'matched';
      if (blocker) {
        result.blockers.push(blocker);
        result.status = 'blocked';
      }
    }
    if (result.status === 'blocked') process.exitCode = 2;
  } else if (operation.startsWith('outbox-')) result = outboxCommand(operation, value, values, expectedGeneration, accountId);
  else {
    if (operation === 'switch') control.switchRunner({ runner: value, expectedRunner: values.from, expectedGeneration });
    if (operation === 'ack-legacy') control.acknowledgeLegacyAttempt({ id: value, expectedGeneration });
    result = control.state();
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(JSON.stringify({ status: 'failed', code: error instanceof QqSendControlError || error instanceof OutboxError
    ? error.code : 'RUNNER_COMMAND_FAILED' }));
  process.exitCode = 1;
} finally { control?.close(); }
