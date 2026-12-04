import path from 'node:path';
import { validateCaptureScopes } from '../channels/inbox-capture.mjs';
import { Inbox, oneBotInboxScope } from '../storage/inbox.mjs';

const ACCOUNT = /^[1-9]\d{0,31}$/;
const PROVIDER = /^[a-z][a-z0-9-]{0,63}$/;
const MESSAGE_EVENTS = new Set(['message', 'message_sent']);
const VERIFICATION_GAPS = new Set(['upstream-verification-overflow', 'upstream-verification-abandoned']);

function configurationError(code) {
  return Object.assign(new TypeError(code), { code });
}

// A durable journal of verified live events. The caller owns the upstream
// connection. Coverage markers support separately requested reconciliation.
// This attachment does not backfill history or authorize sends.
export function attachQqInboxJournal({ client, events, file, provider, accountId, scopes } = {}) {
  const allowedScopes = validateCaptureScopes(scopes);
  if (client?.readOnly !== true || typeof client.on !== 'function' || typeof events?.subscribeEvents !== 'function' ||
      typeof events.getVerifiedGeneration !== 'function' || typeof accountId !== 'string' || !ACCOUNT.test(accountId) ||
      typeof provider !== 'string' || !PROVIDER.test(provider) || typeof file !== 'string' ||
      !path.isAbsolute(file) || /^[\\/]{2}/.test(file)) throw configurationError('INVALID_INBOX_JOURNAL_OPTIONS');

  const counts = { inserted: 0, duplicate: 0, conflict: 0, excluded: 0, stale: 0, invalid: 0, gaps: 0, disconnects: 0 };
  const recentInvalidGaps = new Map();
  const unsubscribers = [];
  let inbox;
  let status = 'active', code = null;
  let connectionOpen = client.connectionGeneration != null;

  function increment(key) {
    counts[key] = Math.min(Number.MAX_SAFE_INTEGER, counts[key] + 1);
  }

  function finish(outcome, failureCode = null) {
    if (status !== 'active') return;
    status = outcome;
    code = failureCode;
    for (const unsubscribe of unsubscribers.splice(0)) { try { unsubscribe(); } catch {} }
    try { inbox?.close(); }
    catch { if (!code) { status = 'failed'; code = 'INBOX_CLOSE_FAILED'; } }
  }

  function remember(unsubscribe) {
    if (typeof unsubscribe !== 'function') throw configurationError('INVALID_INBOX_JOURNAL_SUBSCRIPTION');
    if (status === 'active') unsubscribers.push(unsubscribe);
    else unsubscribe();
  }

  function write(callback) {
    if (status !== 'active') return;
    try { callback(); }
    catch { finish('failed', 'INBOX_WRITE_FAILED'); }
  }

  // Inbox stores its own message-conflict gaps. This count tracks the coverage
  // markers explicitly inserted by the journal attachment.
  function gap(reason, afterSequence) {
    inbox.markGap({ reason, afterSequence });
    increment('gaps');
  }

  function invalid(reason, generation) {
    increment('invalid');
    const afterSequence = inbox.latestSequence();
    const previous = recentInvalidGaps.get(reason);
    if (previous?.generation === generation && previous?.afterSequence === afterSequence) return;
    gap(reason, afterSequence);
    recentInvalidGaps.set(reason, { generation, afterSequence });
  }

  function accountMismatch() {
    gap('account-mismatch');
    finish('failed', 'ACCOUNT_MISMATCH');
  }

  function onEvent(event, generation) {
    if (!MESSAGE_EVENTS.has(event?.post_type)) return;
    write(() => {
      if (!Number.isSafeInteger(generation) || generation < 1 || generation !== client.connectionGeneration ||
          generation !== events.getVerifiedGeneration()) { increment('stale'); return; }

      const observedAccount = typeof event.self_id === 'number' && Number.isSafeInteger(event.self_id)
        ? String(event.self_id) : event.self_id;
      if (typeof observedAccount === 'string' && ACCOUNT.test(observedAccount) && observedAccount !== accountId) {
        accountMismatch();
        return;
      }
      let identity;
      try { identity = oneBotInboxScope(event); }
      catch { invalid('invalid-message', generation); return; }
      if (!allowedScopes.has(identity.scope)) { increment('excluded'); return; }

      try { increment(inbox.record(event).status); }
      catch (error) {
        if (!['INVALID_EVENT', 'PAYLOAD_TOO_LARGE'].includes(error?.code)) throw error;
        invalid('invalid-message', generation);
      }
    });
  }

  function onClose(result) {
    write(() => {
      if (result?.code === 'ACCOUNT_MISMATCH') { accountMismatch(); return; }
      if (!connectionOpen) return;
      connectionOpen = false;
      increment('disconnects');
      gap('transport-disconnect');
    });
  }

  function onDiagnostic(result) {
    if (result?.code === 'ACCOUNT_MISMATCH') onClose(result);
    else if (connectionOpen && ['INVALID_FRAME', 'FRAME_TOO_LARGE'].includes(result?.code)) {
      write(() => invalid('invalid-frame', client.connectionGeneration));
    }
  }

  function onVerificationGap({ reason } = {}) {
    if (reason === 'account-mismatch') write(accountMismatch);
    else if (VERIFICATION_GAPS.has(reason)) write(() => gap(reason));
  }

  try {
    inbox = new Inbox({ file, provider, accountId });
    gap('journal-start');
    remember(client.on('open', () => { connectionOpen = true; }));
    remember(client.on('close', onClose));
    remember(client.on('diagnostic', onDiagnostic));
    remember(events.subscribeEvents(onEvent));
    if (typeof events.subscribeGaps === 'function') remember(events.subscribeGaps(onVerificationGap));
  } catch {
    finish('failed', 'INBOX_JOURNAL_START_FAILED');
    throw configurationError('INBOX_JOURNAL_START_FAILED');
  }

  return Object.freeze({
    state() { return { status, code, counts: { ...counts } }; },
    close() {
      write(() => gap('journal-stop'));
      finish('closed');
    }
  });
}
