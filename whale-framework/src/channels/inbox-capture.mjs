import { oneBotInboxScope } from '../storage/inbox.mjs';

const validAccount = /^[1-9][0-9]{0,31}$/;
const validScope = /^(private|group):[1-9][0-9]{0,31}$/;

function invalidCapture(code) {
  return Object.assign(new TypeError(code), { code });
}

export function validateCaptureScopes(scopes) {
  if (!Array.isArray(scopes) || !scopes.length || scopes.length > 100
    || scopes.some(scope => typeof scope !== 'string' || !validScope.test(scope))) {
    throw invalidCapture('INVALID_CAPTURE_SCOPES');
  }
  return new Set(scopes);
}

// Owns this client's connection for the capture interval. The caller owns the
// database handle. All callbacks are synchronous so the inbox observes wire order.
export async function captureOneBotInbox({ client, inbox, accountId, scopes, durationMs, signal }) {
  const allowedScopes = validateCaptureScopes(scopes);
  if (typeof accountId !== 'string' || !validAccount.test(accountId)) {
    throw invalidCapture('INVALID_CAPTURE_ACCOUNT');
  }
  if (client?.readOnly !== true || client.health().stopped !== true) {
    throw invalidCapture('CAPTURE_REQUIRES_IDLE_READ_ONLY_CLIENT');
  }
  if (!Number.isSafeInteger(durationMs) || durationMs < 1 || durationMs > 60_000) {
    throw invalidCapture('INVALID_CAPTURE_DURATION');
  }

  const counts = { inserted: 0, duplicate: 0, conflict: 0, excluded: 0, invalid: 0, gaps: 0, connections: 0, disconnects: 0 };
  const recordedGaps = new Map();
  let outcome;
  let disconnected = false;
  let timer;
  let finish;
  const done = new Promise(resolve => { finish = resolve; });
  const complete = (status, code) => {
    if (outcome) return;
    outcome = code ? { status, code } : { status };
    finish();
  };
  const onAbort = () => complete('interrupted');

  function gap(reason, force = false) {
    const afterSequence = inbox.latestSequence();
    if (!force && recordedGaps.get(reason) === afterSequence) return;
    inbox.markGap({ reason, afterSequence });
    recordedGaps.set(reason, afterSequence);
    counts.gaps++;
  }

  function write(update) {
    if (outcome) return;
    try { update(); }
    catch { complete('failed', 'INBOX_WRITE_FAILED'); }
  }

  function onMessage(event) {
    write(() => {
      let identity;
      try { identity = oneBotInboxScope(event); }
      catch {
        counts.invalid++;
        gap('invalid-message');
        return;
      }
      if (identity.accountId !== accountId) {
        gap('account-mismatch');
        complete('failed', 'ACCOUNT_MISMATCH');
      } else if (!allowedScopes.has(identity.scope)) {
        counts.excluded++;
      } else {
        try {
          const result = inbox.record(event);
          counts[result.status]++;
        } catch (failure) {
          if (!['INVALID_EVENT', 'PAYLOAD_TOO_LARGE'].includes(failure?.code)) throw failure;
          counts.invalid++;
          gap('invalid-message');
        }
      }
    });
  }

  function onClose({ code } = {}) {
    write(() => {
      if (code === 'ACCOUNT_MISMATCH') {
        gap('account-mismatch');
        complete('failed', 'ACCOUNT_MISMATCH');
      } else if (!disconnected) {
        disconnected = true;
        counts.disconnects++;
        gap('transport-disconnect', true);
      }
    });
  }

  function onDiagnostic({ code } = {}) {
    if (code === 'ACCOUNT_MISMATCH') {
      onClose({ code });
    } else if (code === 'INVALID_FRAME' || code === 'FRAME_TOO_LARGE') {
      write(() => {
        counts.invalid++;
        gap('invalid-frame');
      });
    }
  }

  if (signal?.aborted) return { status: 'interrupted', counts };
  const unsubscribe = [
    client.on('message', onMessage),
    client.on('open', () => {
      if (outcome) return;
      disconnected = false;
      counts.connections++;
    }),
    client.on('close', onClose),
    client.on('diagnostic', onDiagnostic),
  ];
  signal?.addEventListener('abort', onAbort, { once: true });
  try {
    write(() => gap('capture-start', true));
    if (!outcome) {
      timer = setTimeout(() => {
        if (counts.connections > 0) complete('completed');
        else complete('failed', 'CONNECT_TIMEOUT');
      }, durationMs);
      const failConnection = () => {
        onClose();
        complete('failed', 'CONNECT_FAILED');
      };
      try { void Promise.resolve(client.start()).catch(failConnection); }
      catch { failConnection(); }
    }
    await done;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    for (const stopListening of unsubscribe) stopListening();
    client.stop();
  }
  if (outcome.code !== 'INBOX_WRITE_FAILED') {
    try { gap('capture-stop', true); }
    catch { outcome = { status: 'failed', code: 'INBOX_WRITE_FAILED' }; }
  }
  return { ...outcome, counts };
}
