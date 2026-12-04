import { OneBotClient, OneBotClientError } from '../channels/onebot-client.mjs';
import { oneBotInboxScope } from '../storage/inbox.mjs';

const ACCOUNT = /^[1-9]\d{0,31}$/;
const MESSAGE_ID = /^-?[1-9]\d{0,9}$/;
const SCOPE = /^(private|group):[1-9]\d{0,31}$/;
const MAX_CONCURRENT = 2;
const TIMEOUT_MS = 25_000;

export class VoiceTranscriptionError extends Error {
  constructor(code, status = 502) { super(code); this.name = 'VoiceTranscriptionError'; this.code = code; this.status = status; }
}

function fail(code, status) { throw new VoiceTranscriptionError(code, status); }
function id(value) { return typeof value === 'number' && Number.isSafeInteger(value) ? String(value) : value; }
function checkedId(value) {
  const result = id(value);
  if (typeof result !== 'string' || !MESSAGE_ID.test(result)) return null;
  const number = Number(result);
  return number >= -2147483648 && number <= 2147483647 ? result : null;
}

function verifyMessage(message, expected, accountId, scopes) {
  if (checkedId(message?.message_id) !== expected ||
      (message.self_id != null && id(message.self_id) !== accountId) ||
      (message.user_id != null && message.sender?.user_id != null && id(message.user_id) !== id(message.sender.user_id)) ||
      (message.message_type === 'private' && (message.group_id != null || message.sub_type === 'group'))) {
    fail('VOICE_MESSAGE_MISMATCH');
  }
  let identity;
  try {
    identity = oneBotInboxScope({ ...message, self_id: accountId, post_type: message.post_type ?? 'message' });
  } catch { fail('VOICE_MESSAGE_MISMATCH'); }
  if (message.message_type === 'private' && identity.direction === 'inbound' &&
      message.target_id != null && id(message.target_id) !== accountId) fail('VOICE_MESSAGE_MISMATCH');
  if (!scopes.has(identity.scope)) fail('VOICE_SCOPE_DENIED', 403);
  if (!Array.isArray(message.message) || !message.message.some(segment => segment?.type === 'record' &&
      typeof (segment.data?.file ?? segment.data?.url) === 'string' && (segment.data.file ?? segment.data.url).trim())) {
    fail('VOICE_SEGMENT_NOT_FOUND', 404);
  }
}

// This is deliberately a separate active-action capability. It never exposes
// the writable client or arbitrary actions to the HTTP/WS read dispatcher.
export function createVoiceTranscription({ connection, accountId, expectedApplication, allowedScopes = [], timeoutMs = TIMEOUT_MS } = {}) {
  if (typeof connection !== 'function' || typeof accountId !== 'string' || !ACCOUNT.test(accountId) ||
      !Array.isArray(allowedScopes) || !allowedScopes.length || allowedScopes.length > 100 ||
      allowedScopes.some(scope => typeof scope !== 'string' || !SCOPE.test(scope)) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > TIMEOUT_MS) {
    throw new TypeError('Invalid voice transcription configuration');
  }
  const scopes = new Set(allowedScopes);
  const client = new OneBotClient({ connection, expectedSelfId: accountId, expectedApplication, readOnly: false, reconnect: false,
    connectTimeoutMs: Math.min(5000, timeoutMs), requestTimeoutMs: timeoutMs });
  const inFlight = new Set();
  let closed = false;

  async function transcribe({ params, signal, isCurrent } = {}) {
    if (closed) fail('VOICE_TRANSCRIPTION_CLOSED', 409);
    const keys = Object.keys(params ?? {});
    const idValue = keys.length === 1 && keys[0] === 'message_id' ? checkedId(params.message_id) : null;
    if (!idValue) fail('INVALID_VOICE_MESSAGE_ID', 400);
    if (signal?.aborted) fail('VOICE_REQUEST_CANCELLED', 409);
    if (inFlight.has(idValue) || inFlight.size >= MAX_CONCURRENT) fail('VOICE_REQUEST_LIMIT', 503);
    const deadline = AbortSignal.timeout(timeoutMs);
    const requestSignal = signal ? AbortSignal.any([signal, deadline]) : deadline;
    const request = { message_id: idValue };
    inFlight.add(idValue);
    try {
      await client.start();
      const generation = client.connectionGeneration;
      if (generation == null || (isCurrent && !isCurrent())) fail('VOICE_UPSTREAM_UNAVAILABLE', 503);
      const options = { connectionGeneration: generation, signal: requestSignal };
      const login = await client.call('get_login_info', {}, options);
      if (String(login?.user_id) !== accountId) fail('VOICE_ACCOUNT_MISMATCH', 502);
      const message = await client.call('get_msg', request, options);
      verifyMessage(message, idValue, accountId, scopes);
      if (signal?.aborted) fail('VOICE_REQUEST_CANCELLED', 409);
      if (isCurrent && !isCurrent()) fail('VOICE_UPSTREAM_UNAVAILABLE', 503);
      // A caller disconnect can no longer cancel upstream transcription once
      // it starts. Keep the request reserved until the gateway settles it.
      const result = await client.call('fetch_ptt_text', request, { connectionGeneration: generation, signal: deadline });
      if (signal?.aborted) fail('VOICE_REQUEST_CANCELLED', 409);
      if (typeof result?.text !== 'string' || result.text.length > 65536) fail('VOICE_INVALID_RESULT');
      return { text: result.text };
    } catch (error) {
      if (error instanceof VoiceTranscriptionError) throw error;
      if (signal?.aborted) fail('VOICE_REQUEST_CANCELLED', 409);
      if (deadline.aborted || error?.code === 'REQUEST_TIMEOUT') fail('VOICE_UPSTREAM_TIMEOUT', 504);
      if (error?.code === 'ACCOUNT_MISMATCH') fail('VOICE_ACCOUNT_MISMATCH');
      if (error?.code === 'API_REJECTED') fail('VOICE_UPSTREAM_REJECTED');
      if (error instanceof OneBotClientError) fail('VOICE_UPSTREAM_UNAVAILABLE', 503);
      fail('VOICE_UPSTREAM_FAILED');
    } finally {
      inFlight.delete(idValue);
    }
  }

  return Object.freeze({ transcribe, close() { closed = true; client.stop(); } });
}
