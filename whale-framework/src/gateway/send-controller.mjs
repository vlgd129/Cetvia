import { randomUUID } from 'node:crypto';
import { normalizeOneBotSend, oneBotDelivery } from '../channels/onebot-delivery.mjs';
import { createRequestBinding, isOneBotInteraction, oneBotInteractionScope, oneBotMutationKind } from '../channels/onebot-interactions.mjs';
import { Outbox } from '../storage/outbox.mjs';

const SCOPE = /^(private|group):[1-9]\d{0,31}$/;
const REQUEST_ID = /^[a-zA-Z0-9_.:/-]{1,160}$/;
const MAX_QUEUE = 16;
const MUTATION_PROVIDERS = new Set(['snowluma', 'neronet']);
const GROUP_SCOPE = /^group:[1-9]\d{0,31}$/;
const FAVORITE_SCOPE = /^(?:favorites|(?:private|group):[1-9]\d{0,31})$/;

function validScopes(scopes, pattern, required) {
  return Array.isArray(scopes) && (!required || scopes.length > 0) &&
    scopes.every(scope => typeof scope === 'string' && pattern.test(scope));
}

export class GatewaySendError extends Error {
  constructor(code, status) {
    super(code);
    this.name = 'GatewaySendError';
    this.code = code;
    this.status = status;
  }
}

function checkedRequest(action, params) {
  try { return normalizeOneBotSend(action, params); }
  catch { throw new GatewaySendError('INVALID_SEND_PARAMETERS', 400); }
}

function scopeOf({ action, params }) {
  if (isOneBotInteraction(action) || action === 'send_custom_face') return oneBotInteractionScope({ action, params });
  return action.startsWith('send_private_') ? `private:${params.user_id}` : `group:${params.group_id}`;
}

function outcome(record) {
  if (record.status === 'confirmed') {
    if (isOneBotInteraction(record.action)) return null;
    const id = Number(record.messageId);
    return { message_id: Number.isSafeInteger(id) ? id : record.messageId };
  }
  if (record.status === 'unknown') throw new GatewaySendError('SEND_OUTCOME_UNKNOWN', 502);
  if (record.status === 'rejected' && record.code === 'RUNNER_CHANGED') throw new GatewaySendError('RUNNER_CHANGED', 409);
  if (record.status === 'rejected' && record.code === 'INTERACTION_TARGET_UNVERIFIED') {
    throw new GatewaySendError('INTERACTION_TARGET_UNVERIFIED', 403);
  }
  if (record.status === 'rejected' && record.code === 'SEND_CANCELLED') {
    throw new GatewaySendError('SEND_CANCELLED', 409);
  }
  if (record.status === 'rejected') throw new GatewaySendError('SEND_REJECTED', 502);
  throw new GatewaySendError('SEND_NOT_SETTLED', 409);
}

// The production bridge keeps DSH and its existing conversation policy. This
// boundary admits a second independent sender only through its shared ledger.
export function createQqGatewaySender({ client, database, provider, accountId, allowedScopes, allowInteractions = false,
  allowNicknameChange = false, allowRevoke = false, allowRequests = false, allowGroupAdmin = false,
  allowGroupNotices = false, allowFavoriteEmoji = false, allowedRevokeScopes = [], allowedRequestScopes = [],
  allowedGroupAdminScopes = [], allowedGroupNoticeScopes = [], allowedFavoriteEmojiScopes = [], events, timeoutMs } = {}) {
  if (!validScopes(allowedScopes, SCOPE, true) ||
      [allowInteractions, allowNicknameChange, allowRevoke, allowRequests, allowGroupAdmin, allowGroupNotices, allowFavoriteEmoji]
        .some(flag => typeof flag !== 'boolean') ||
      ((allowInteractions || allowNicknameChange) && provider !== 'snowluma')) {
    throw new TypeError('Explicit QQ send scopes are required');
  }
  if (((allowRevoke || allowRequests || allowGroupAdmin || allowGroupNotices || allowFavoriteEmoji) && !MUTATION_PROVIDERS.has(provider)) ||
      !validScopes(allowedRevokeScopes, SCOPE, allowRevoke) ||
      !validScopes(allowedRequestScopes, SCOPE, allowRequests) ||
      !validScopes(allowedGroupAdminScopes, GROUP_SCOPE, allowGroupAdmin) ||
      !validScopes(allowedGroupNoticeScopes, GROUP_SCOPE, allowGroupNotices) ||
      !validScopes(allowedFavoriteEmojiScopes, FAVORITE_SCOPE, allowFavoriteEmoji) ||
      (allowFavoriteEmoji && provider === 'neronet' && allowedFavoriteEmojiScopes.some(scope => scope !== 'favorites'))) {
    throw new TypeError('QQ mutations require explicit compatible providers and scopes');
  }
  const scopes = new Set(allowedScopes);
  if (allowNicknameChange) scopes.add('profile');
  const mutationScopes = new Map();
  if (allowRevoke) mutationScopes.set('revoke', new Set(allowedRevokeScopes));
  if (allowRequests) mutationScopes.set('request', new Set(allowedRequestScopes));
  if (allowGroupAdmin) mutationScopes.set('group-admin', new Set(allowedGroupAdminScopes));
  if (allowGroupNotices) mutationScopes.set('group-notices', new Set(allowedGroupNoticeScopes));
  if (allowFavoriteEmoji) mutationScopes.set('favorite-emoji', new Set(allowedFavoriteEmojiScopes));
  const transport = oneBotDelivery(client, { timeoutMs });
  const outbox = new Outbox({ file: database, provider, accountId, requireRunner: true });
  let requests;
  try { if (allowRequests) requests = createRequestBinding(events, accountId); }
  catch (error) { outbox.close(); throw error; }
  let sender, closing, tail = Promise.resolve(), queued = 0;

  function allowsAction(action) {
    const mutationKind = oneBotMutationKind(action);
    if (mutationKind) return mutationScopes.has(mutationKind) &&
      (provider === 'snowluma' || !['delete_custom_face', 'send_custom_face'].includes(action));
    if (action === 'set_qq_profile') return allowNicknameChange;
    return !isOneBotInteraction(action) || allowInteractions;
  }

  async function send({ action, params, signal, requestId, isCurrent } = {}) {
    if (closing || signal?.aborted) throw new GatewaySendError('SEND_CANCELLED', 409);
    if (!allowsAction(action)) throw new GatewaySendError('ACTION_NOT_AVAILABLE', 404);
    const mutationKind = oneBotMutationKind(action);
    const isRequest = mutationKind === 'request';
    if ((requestId !== undefined || (mutationKind && !isRequest)) &&
        (typeof requestId !== 'string' || !REQUEST_ID.test(requestId))) {
      throw new GatewaySendError('INVALID_REQUEST_ID', 400);
    }
    if (isRequest && (!Object.hasOwn(params ?? {}, 'flag') || Object.hasOwn(params, 'request_ref'))) {
      throw new GatewaySendError('INVALID_SEND_PARAMETERS', 400);
    }
    const request = checkedRequest(action, params);
    const applicableScopes = mutationKind ? mutationScopes.get(mutationKind) : scopes;
    if (!applicableScopes.has(scopeOf(request))) throw new GatewaySendError('SEND_SCOPE_DENIED', 403);
    if (queued >= MAX_QUEUE) throw new GatewaySendError('SEND_QUEUE_FULL', 503);
    const key = isRequest
      ? `qq-request:${provider}:${action}:${request.params.request_time}:${request.params.request_ref}`
      : `gateway:${requestId ?? randomUUID()}`;
    const writeGeneration = mutationKind ? client.connectionGeneration : null;
    const requestGeneration = isRequest ? requests.generation() : null;
    const resolveRequest = (name, values) => requests.resolve(name, values, requestGeneration);
    const hasCurrentWriter = () => !mutationKind ||
      (writeGeneration != null && client.connectionGeneration === writeGeneration);
    queued++;
    const job = tail.then(async () => {
      if (closing || signal?.aborted) throw new GatewaySendError('SEND_CANCELLED', 409);
      if (isCurrent && !isCurrent()) throw new GatewaySendError('UPSTREAM_UNAVAILABLE', 503);
      try {
        // Failed bindings do not reserve a ledger key. A settled request's
        // original outcome remains available even after the event expires.
        const existing = isRequest ? outbox.get(key) : null;
        if (!hasCurrentWriter()) throw new GatewaySendError('UPSTREAM_UNAVAILABLE', 503);
        if (isRequest && (!existing || existing.status === 'pending') && !resolveRequest(action, request.params)) {
          throw new GatewaySendError('INTERACTION_TARGET_UNVERIFIED', 403);
        }
        sender ??= outbox.claimSender({ owner: 'qq-gateway' });
        const record = outbox.enqueue({ key, ...request });
        return outcome(record.status === 'pending'
          ? await outbox.dispatch(sender, key, item => transport(item, {
            isCurrent: () => !signal?.aborted && (!isCurrent || isCurrent()) &&
              hasCurrentWriter() && (!isRequest || Boolean(resolveRequest(action, request.params))),
            ...(isRequest ? { resolveRequest } : {})
          }))
          : record);
      } catch (error) {
        if (error instanceof GatewaySendError) throw error;
        if (['RUNNER_INACTIVE', 'RUNNER_CHANGED', 'SENDER_ALREADY_CLAIMED', 'STALE_SENDER', 'SEND_IN_PROGRESS',
          'REQUEST_KEY_CONFLICT'].includes(error?.code)) throw new GatewaySendError(error.code, 409);
        throw new GatewaySendError('SEND_CONTROL_UNAVAILABLE', 503);
      }
    });
    tail = job.catch(() => {});
    try { return await job; } finally { queued--; }
  }

  return {
    send, allowsAction,
    close() {
      closing ??= tail.then(() => {
        try { if (sender) outbox.releaseSender(sender); }
        finally { requests?.close(); outbox.close(); }
      });
      return closing;
    }
  };
}
