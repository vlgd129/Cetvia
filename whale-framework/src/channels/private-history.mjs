import { oneBotInboxScope } from '../storage/inbox.mjs';

function failure(code) {
  return Object.assign(new Error(code), { code });
}

function historyPacket(row, accountId, kind, peer) {
  if (!row || typeof row !== 'object' || (row.self_id != null && String(row.self_id) !== accountId) ||
      (row.message_type != null && row.message_type !== kind) ||
      (row.post_type != null && !['message', 'message_sent'].includes(row.post_type)) ||
      !Number.isSafeInteger(row.time) || row.time < 0) throw failure('INVALID_HISTORY_ROW');
  const sender = row.user_id ?? row.sender?.user_id;
  const fromSelf = String(sender) === accountId;
  if (row.sender?.user_id != null && String(row.sender.user_id) !== String(sender)) {
    throw failure('HISTORY_SCOPE_MISMATCH');
  }
  if (row.post_type === 'message_sent' && !fromSelf) throw failure('HISTORY_SCOPE_MISMATCH');
  if (kind === 'group' ? String(row.group_id) !== peer
      : row.group_id != null || row.sub_type === 'group' || (String(sender) !== peer && !fromSelf) ||
        (row.target_id != null && String(row.target_id) !== (fromSelf ? peer : accountId) &&
          String(row.target_id) !== peer)) {
    throw failure('HISTORY_SCOPE_MISMATCH');
  }
  const event = {
    ...row, self_id: row.self_id ?? accountId, user_id: sender,
    message_type: kind, post_type: fromSelf ? 'message_sent' : 'message'
  };
  if (kind === 'private' && fromSelf) event.target_id ??= peer;
  const identity = oneBotInboxScope(event);
  return { event, identity };
}

export function normalizeOneBotHistoryPage(result, { accountId, kind, peer, limit }) {
  const rows = Array.isArray(result) ? result : result?.messages;
  if (!Array.isArray(rows) || rows.length > limit) throw failure('INVALID_HISTORY_PAGE');
  const packets = rows.map(row => historyPacket(row, accountId, kind, peer));
  const hasDecrease = packets.some((packet, i) => i > 0 && packet.event.time < packets[i - 1].event.time);
  const hasIncrease = packets.some((packet, i) => i > 0 && packet.event.time > packets[i - 1].event.time);
  if (hasDecrease && hasIncrease) throw failure('INVALID_HISTORY_ORDER');
  if (hasDecrease) packets.reverse();
  return { packets, orderAmbiguous: packets.length > 1 && !hasIncrease && !hasDecrease };
}

// Query the conversation using the last locally recorded message as
// an overlap anchor. A window without that anchor is not imported blindly.
export function recoverPrivateHistory(options = {}) {
  return recoverConversationHistory('private', options);
}

export function recoverGroupHistory(options = {}) {
  return recoverConversationHistory('group', options);
}

function historyScope(kind, scope, accountId) {
  const [, peer] = typeof scope === 'string' ? scope.split(':') : [];
  if (!/^[1-9]\d{0,31}$/.test(peer ?? '') || scope !== kind + ':' + peer ||
      !['private', 'group'].includes(kind) || (kind === 'private' && peer === accountId)) {
    throw failure('INVALID_HISTORY_SCOPE');
  }
  return peer;
}

function historyGap({ client, inbox, accountId, gapId, limit }) {
  if (client?.readOnly !== true || typeof accountId !== 'string' || !/^[1-9]\d{0,31}$/.test(accountId)) {
    throw failure('INVALID_HISTORY_CLIENT');
  }
  if (!Number.isSafeInteger(gapId) || gapId < 1) throw failure('INVALID_GAP_ID');
  if (!Number.isInteger(limit) || limit < 2 || limit > 100) throw failure('INVALID_HISTORY_LIMIT');
  const [gap] = inbox.gaps({ afterId: gapId - 1, limit: 1 });
  if (gap?.id !== gapId) throw failure('GAP_NOT_FOUND');
  return gap;
}

async function verifiedConnection(client, accountId, signal) {
  const connectionGeneration = client.connectionGeneration;
  if (connectionGeneration == null) throw failure('NOT_CONNECTED');
  const options = { signal, connectionGeneration };
  const login = await client.call('get_login_info', {}, options);
  if (String(login?.user_id) !== accountId) throw failure('ACCOUNT_MISMATCH');
  return options;
}

async function recoverConversationHistory(kind, { client, inbox, accountId, scope, gapId, limit = 40, signal } = {}) {
  const gap = historyGap({ client, inbox, accountId, gapId, limit });
  const peer = historyScope(kind, scope, accountId);
  const anchor = inbox.latestInConversation({ scope, throughSequence: gap.afterSequence });
  if (!anchor) return { status: 'unresolved', reason: 'NO_LOCAL_ANCHOR', scanned: 0, inserted: 0, duplicate: 0 };
  const options = await verifiedConnection(client, accountId, signal);
  return recoverWindow({ client, inbox, accountId, kind, peer, anchor, limit, options });
}

async function recoverWindow({ client, inbox, accountId, kind, peer, anchor, limit, options }) {
  const wirePeer = Number.isSafeInteger(Number(peer)) ? Number(peer) : peer;
  const result = kind === 'group'
    ? await client.call('get_group_msg_history', { group_id: wirePeer, count: limit }, options)
    : await client.call('get_friend_msg_history', { user_id: wirePeer, count: limit }, options);
  if (client.connectionGeneration !== options.connectionGeneration) throw failure('CONNECTION_CHANGED');
  if (options.signal?.aborted) throw failure('ABORTED');
  const { packets, orderAmbiguous } = normalizeOneBotHistoryPage(result, { accountId, kind, peer, limit });
  const matches = packets.flatMap(({ identity }, i) => identity.messageId === anchor.messageId &&
    identity.direction === anchor.direction ? [i] : []);
  if (matches.length !== 1) return { status: 'unresolved', reason: matches.length ? 'ANCHOR_AMBIGUOUS' : 'ANCHOR_MISSING',
    scanned: packets.length, inserted: 0, duplicate: 0 };
  // An all-same-second response gives no evidence about the gateway's ordering.
  if (orderAmbiguous) {
    return { status: 'unresolved', reason: 'HISTORY_ORDER_AMBIGUOUS', scanned: packets.length, inserted: 0, duplicate: 0 };
  }
  const events = packets.slice(matches[0] + 1).map(({ event }) => event);
  return { status: 'overlap-imported', scanned: packets.length, ...inbox.recordHistory(events) };
}

const PER_SCOPE_FAILURES = new Set([
  'API_REJECTED', 'REQUEST_TIMEOUT', 'INVALID_EVENT', 'INVALID_HISTORY_ROW',
  'INVALID_HISTORY_PAGE', 'INVALID_HISTORY_ORDER', 'HISTORY_SCOPE_MISMATCH', 'PAYLOAD_TOO_LARGE'
]);

// One verified socket for a bounded batch. Each scope is its own transaction,
// so retries can safely revisit the same gap after a partial batch.
export async function recoverAllHistory({ client, inbox, accountId, scopes, gapId, limit = 40, signal } = {}) {
  const gap = historyGap({ client, inbox, accountId, gapId, limit });
  if (!Array.isArray(scopes) || !scopes.length || scopes.length > 100) throw failure('INVALID_HISTORY_SCOPE');
  const jobs = [...new Set(scopes)].map(scope => {
    const kind = typeof scope === 'string' ? scope.split(':')[0] : '';
    const peer = historyScope(kind, scope, accountId);
    return { kind, peer, anchor: inbox.latestInConversation({ scope, throughSequence: gap.afterSequence }) };
  });
  const deadline = AbortSignal.timeout(60_000);
  const batchSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const options = jobs.some(job => job.anchor) ? await verifiedConnection(client, accountId, batchSignal) : null;
  const report = { gapId, scopes: jobs.length, covered: 0, unresolved: 0, skipped: 0, scanned: 0,
    inserted: 0, duplicate: 0, reasons: {} };
  let interrupted = null;
  for (const job of jobs) {
    if (batchSignal.aborted || (options && client.connectionGeneration !== options.connectionGeneration)) {
      interrupted = signal?.aborted ? 'ABORTED' : deadline.aborted ? 'BATCH_DEADLINE' : 'CONNECTION_CHANGED';
      break;
    }
    let result = { reason: 'NO_LOCAL_ANCHOR' };
    if (job.anchor) {
      try { result = await recoverWindow({ client, inbox, accountId, ...job, limit, options }); }
      catch (error) {
        if (batchSignal.aborted || error.code === 'CONNECTION_CHANGED' || error.code === 'NOT_CONNECTED' ||
            error.code === 'DISCONNECTED' || error.code === 'ACCOUNT_MISMATCH') {
          interrupted = signal?.aborted ? 'ABORTED' : deadline.aborted ? 'BATCH_DEADLINE' : error.code;
          break;
        }
        if (!PER_SCOPE_FAILURES.has(error.code)) throw error;
        result = { reason: error.code };
      }
    }
    if (result.reason) {
      report.unresolved++;
      report.reasons[result.reason] = (report.reasons[result.reason] ?? 0) + 1;
    } else report.covered++;
    report.scanned += result.scanned ?? 0;
    report.inserted += result.inserted ?? 0;
    report.duplicate += result.duplicate ?? 0;
  }
  report.skipped = report.scopes - report.covered - report.unresolved;
  return { status: report.skipped ? 'interrupted' : report.unresolved ? 'unresolved' : 'overlap-imported',
    ...report, ...(interrupted && { interruption: interrupted }) };
}
