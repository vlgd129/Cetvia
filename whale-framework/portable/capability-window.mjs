import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, parseEnv } from 'node:util';

const ACCOUNT = /^[1-9]\d{0,31}$/;
const MESSAGE_ID = /^-?[1-9]\d{0,31}$/;
const TOKEN = /^[A-Za-z0-9._~-]{16,256}$/;
const SCOPE = /^(private|group):[1-9]\d{0,31}$/;
const RESERVED_PORTS = new Set([3000, 3001, 3100, 3108, 3220, 3222, 5099, 5100]);
const WINDOW_MS = 75_000;
const CALL_MS = 5_000;
const MAX_REPLY_BYTES = 32 * 1024;
const MAX_SEND_BYTES = 4 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const MAX_PNG_BYTES = 2.5 * 1024 * 1024;
const MAX_VOICE_BYTES = 256 * 1024;
const CODES = new Set([
  'ACTION_NOT_AVAILABLE', 'AUTH_REQUIRED', 'INVALID_REQUEST', 'INVALID_REQUEST_ID', 'INVALID_SEND_PARAMETERS',
  'SEND_SCOPE_DENIED', 'BODY_TOO_LARGE', 'LOOPBACK_ORIGIN_REQUIRED', 'INTERACTION_TARGET_UNVERIFIED',
  'UPSTREAM_UNAVAILABLE', 'ACCOUNT_MISMATCH', 'RUNNER_INACTIVE', 'RUNNER_CHANGED', 'REQUEST_KEY_CONFLICT',
  'SENDER_ALREADY_CLAIMED', 'SEND_CONTROL_UNAVAILABLE', 'SEND_REJECTED', 'SEND_CANCELLED', 'SEND_QUEUE_FULL',
  'SEND_IN_PROGRESS', 'SEND_OUTCOME_UNKNOWN', 'SEND_NOT_SETTLED'
]);
const UNKNOWN_WRITE = new Set(['SEND_OUTCOME_UNKNOWN', 'SEND_NOT_SETTLED', 'SEND_IN_PROGRESS', 'SEND_CONTROL_UNAVAILABLE']);

class WindowError extends Error {
  constructor(code, { unknown = false } = {}) {
    super(code);
    this.code = code;
    this.unknown = unknown;
  }
}

function fail(code, options) { throw new WindowError(code, options); }

const started = performance.now();
const windowSignal = AbortSignal.timeout(WINDOW_MS);
const requestNamespace = randomUUID();
const runId = requestNamespace.slice(0, 8);
const results = Array.from({ length: 11 }, (_, index) => {
  const id = 'C' + (index + 1);
  return { id, status: ['C4', 'C6'].includes(id) ? 'pending-recipient' : 'not-run' };
});
const indexed = Object.fromEntries(results.map(row => [row.id, row]));

function setResult(id, status, details = {}) {
  Object.assign(indexed[id], { status, ...details });
}

function safeId(value, pattern) {
  if (Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && pattern.test(value) ? value : null;
}

function scopedTargets(value) {
  const values = typeof value === 'string' ? value.split(',').map(scope => scope.trim()) : [];
  if (!values.length || !values.every(scope => SCOPE.test(scope)) || new Set(values).size !== values.length) {
    fail('TEST_SCOPE_CONFIGURATION_INVALID');
  }
  return new Set(values);
}

async function localFile(value, maxBytes, code, ext) {
  if (typeof value !== 'string' || !path.isAbsolute(value) ||
      (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(value)) ||
      (ext && !ext.test(path.extname(value)))) fail(code);
  const expected = path.normalize(value);
  const stat = await lstat(expected).catch(() => fail(code));
  const resolved = await realpath(expected).catch(() => fail(code));
  if (!stat.isFile() || stat.size > maxBytes || path.relative(expected, resolved) !== '') fail(code);
  const bytes = await readFile(resolved, { signal: windowSignal }).catch(() => fail(code));
  if (bytes.length !== stat.size || bytes.length > maxBytes) fail(code);
  return bytes;
}

async function loadConfig({ peer, group }) {
  const filename = fileURLToPath(new URL('../local/gateway.env', import.meta.url));
  const raw = await localFile(filename, 16 * 1024, 'TEST_GATEWAY_CONFIG_UNAVAILABLE');
  let env;
  try { env = parseEnv(raw.toString('utf8').replace(/^\uFEFF/, '')); }
  catch { fail('TEST_GATEWAY_CONFIG_INVALID'); }

  const self = safeId(env.WHALE_ONEBOT_SELF_ID, ACCOUNT);
  if (env.WHALE_TEST_ACCOUNT_CONFIRMED !== 'true' || !self || peer === self) {
    fail('TEST_ACCOUNT_REQUIRED');
  }
  const port = Number(env.WHALE_QQ_HTTP_PORT);
  if (!/^[1-9]\d{3,4}$/.test(env.WHALE_QQ_HTTP_PORT ?? '') || port < 1024 || port > 65535 ||
      RESERVED_PORTS.has(port) || !TOKEN.test(env.WHALE_QQ_HTTP_TOKEN ?? '')) fail('TEST_GATEWAY_CONFIG_INVALID');

  const sendScopes = scopedTargets(env.WHALE_QQ_SEND_SCOPES);
  if (sendScopes.size > 2 || !sendScopes.has('private:' + peer) ||
      [...sendScopes].filter(scope => scope.startsWith('private:')).length !== 1 ||
      (group && !sendScopes.has('group:' + group))) fail('TEST_SCOPE_CONFIGURATION_INVALID');
  const revokeScopes = env.WHALE_QQ_REVOKE_SCOPES ? scopedTargets(env.WHALE_QQ_REVOKE_SCOPES) : new Set();
  if ([...revokeScopes].some(scope => !sendScopes.has(scope))) fail('TEST_SCOPE_CONFIGURATION_INVALID');

  return { self, peer, group, canRevoke: revokeScopes.has('private:' + peer), port, token: env.WHALE_QQ_HTTP_TOKEN };
}

async function loadImage(value) {
  if (value === undefined) return null;
  const bytes = await localFile(value, MAX_PNG_BYTES, 'TEST_PNG_INVALID', /^\.png$/i);
  if (bytes.length < 2 * 1024 * 1024 || !bytes.subarray(0, 8).equals(PNG_SIGNATURE) ||
      bytes.subarray(12, 16).toString('ascii') !== 'IHDR' ||
      bytes.subarray(-8, -4).toString('ascii') !== 'IEND') fail('TEST_PNG_INVALID');
  return bytes;
}

async function loadVoice(value) {
  if (value === undefined) return null;
  const bytes = await localFile(value, MAX_VOICE_BYTES, 'TEST_VOICE_INVALID', /^\.(?:amr|silk)$/i);
  const extension = path.extname(value).toLowerCase();
  const header = bytes.subarray(0, 10).toString('ascii');
  const valid = extension === '.amr' ? /^#!AMR(?:-WB)?\n/.test(header) : /^\x02?#!SILK_V3/.test(header);
  if (!valid || bytes.length <= 10) fail('TEST_VOICE_INVALID');
  return bytes;
}

async function readReply(response) {
  const reader = response.body?.getReader();
  if (!reader) fail('INVALID_GATEWAY_REPLY');
  const chunks = [];
  let length = 0;
  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > MAX_REPLY_BYTES) { void reader.cancel().catch(() => {}); fail('INVALID_GATEWAY_REPLY'); }
    chunks.push(value);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { fail('INVALID_GATEWAY_REPLY'); }
}

function gateway(config) {
  const base = 'http://127.0.0.1:' + config.port;
  let linkMarkers;

  async function call(route, { action, params, requestKey } = {}) {
    if (windowSignal.aborted || performance.now() - started >= WINDOW_MS) fail('TEST_WINDOW_EXPIRED');
    const headers = { authorization: 'Bearer ' + config.token };
    const request = { headers, redirect: 'error', signal: AbortSignal.any([windowSignal, AbortSignal.timeout(CALL_MS)]) };
    if (action) {
      request.method = 'POST';
      request.body = JSON.stringify({ action, params });
      if (Buffer.byteLength(request.body) > MAX_SEND_BYTES) fail('TEST_REQUEST_TOO_LARGE');
      headers['content-type'] = 'application/json';
    }
    if (requestKey) headers['Idempotency-Key'] = 'portable-capability/' + requestNamespace + '/' + requestKey;

    let response, reply;
    try {
      response = await fetch(base + route, request);
      reply = await readReply(response);
    } catch {
      const code = windowSignal.aborted ? 'TEST_WINDOW_EXPIRED'
        : request.signal.aborted ? 'GATEWAY_CALL_TIMEOUT' : 'GATEWAY_REPLY_UNAVAILABLE';
      fail(code, { unknown: Boolean(requestKey) });
    }

    if (!response.ok || reply?.status !== 'ok' || reply.retcode !== 0) {
      const known = CODES.has(reply?.message);
      const code = known ? reply.message : 'GATEWAY_REPLY_UNVERIFIED';
      fail(code, { unknown: Boolean(requestKey) && (!known || UNKNOWN_WRITE.has(code)) });
    }
    return reply.data;
  }

  async function verifyHealth() {
    const health = await call('/healthz');
    const reader = health?.integrations?.verification;
    const writer = health?.integrations?.sendVerification;
    if (health?.upstreamConnected !== true || health.upstreamVerified !== true ||
        health.sendingConfigured !== true || reader?.status !== 'verified' || writer?.status !== 'verified') {
      fail('TEST_GATEWAY_NOT_VERIFIED');
    }
    const markers = JSON.stringify([
      health.generation, health.upstreamGeneration, health.sendGeneration,
      reader.generation, reader.reconnects, writer.generation, writer.reconnects
    ]);
    linkMarkers ??= markers;
    if (linkMarkers !== markers) fail('TEST_GATEWAY_CONNECTION_CHANGED');
  }

  async function verifyIdentity() {
    await verifyHealth();
    const account = await call('/', { action: 'get_login_info', params: {} });
    if (safeId(account?.user_id, ACCOUNT) !== config.self) fail('TEST_ACCOUNT_MISMATCH');
    const state = await call('/', { action: 'get_status', params: {} });
    if (state?.online !== true) fail('TEST_ACCOUNT_NOT_ONLINE');
  }

  async function dispatch(action, params, requestKey) {
    await verifyHealth();
    return call('/', { action: 'whale_dispatch_qq', params: { account_id: config.self, action, params }, requestKey });
  }

  return { verifyIdentity, verifyHealth, dispatch };
}

function receipt(reply) {
  const id = safeId(reply?.message_id, MESSAGE_ID);
  if (!id) fail('SEND_RECEIPT_UNVERIFIED', { unknown: true });
  return id;
}

function interactionReceipt(reply) {
  if (reply !== null) fail('SEND_RECEIPT_UNVERIFIED', { unknown: true });
}

function textSegment(text) {
  return { type: 'text', data: { text: '[Cetvia 验收 ' + runId + '] ' + text } };
}

function mediaSegment(type, bytes) {
  return { type, data: { file: 'base64://' + bytes.toString('base64') } };
}

async function runChecks(client, config, image, voice) {
  const { self, peer, group, canRevoke } = config;
  const privately = (message, id) => client.dispatch('send_private_msg', { user_id: peer, message }, id);
  const toGroup = (message, id) => client.dispatch('send_group_msg', { group_id: group, message }, id);

  async function step(id, operation, { optional = false, details = {} } = {}) {
    try {
      const value = await operation();
      setResult(id, 'sender-acknowledged', details);
      return value;
    } catch (error) {
      if (!(error instanceof WindowError)) throw error;
      if (optional && error.code === 'ACTION_NOT_AVAILABLE') {
        setResult(id, 'skipped', { code: error.code });
        return;
      }
      setResult(id, error.unknown ? 'unknown' : 'rejected', { code: error.code, ...details });
      throw error;
    }
  }

  const original = await step('C1', async () => receipt(await privately([textSegment('C1 文本')], 'C1')));
  if (group) await step('C2', async () => receipt(await toGroup([textSegment('C2 群文本')], 'C2')));
  else setResult('C2', 'skipped', { code: 'TEST_GROUP_NOT_SELECTED' });
  if (image) await step('C3', async () => receipt(await privately([textSegment('C3 图片'), mediaSegment('image', image)], 'C3')),
    { details: { mediaBytes: image.length } });
  else setResult('C3', 'skipped', { code: 'TEST_PNG_NOT_PROVIDED' });
  if (voice) await step('C5', async () => receipt(await privately([mediaSegment('record', voice)], 'C5')),
    { details: { mediaBytes: voice.length } });
  else setResult('C5', 'skipped', { code: 'TEST_VOICE_NOT_PROVIDED' });
  await step('C7', async () => receipt(await privately([{ type: 'reply', data: { id: original } }, textSegment('C7 引用')], 'C7')));
  await step('C8', async () => {
    const messages = [1, 2, 3].map(index => ({
      type: 'node', data: { name: 'Cetvia 验收', uin: self, content: [textSegment('C8 节点 ' + index)] }
    }));
    return receipt(await client.dispatch('send_private_forward_msg', { user_id: peer, messages }, 'C8'));
  });
  if (group) {
    await step('C9', async () => receipt(await toGroup([{ type: 'at', data: { qq: peer } }, textSegment('C9 提及')], 'C9')));
  } else setResult('C9', 'skipped', { code: 'TEST_GROUP_NOT_SELECTED' });
  await step('C10', async () => interactionReceipt(await client.dispatch('friend_poke', { user_id: peer }, 'C10')),
    { optional: true });
  if (canRevoke) {
    const details = { testMessageAcknowledged: false };
    await step('C11', async () => {
      const id = receipt(await privately([textSegment('C11 待撤回测试消息')], 'C11-send'));
      details.testMessageAcknowledged = true;
      interactionReceipt(await client.dispatch('delete_msg', { user_id: peer, message_id: id }, 'C11-revoke'));
    }, { details });
  } else setResult('C11', 'skipped', { code: 'TEST_REVOKE_NOT_CONFIGURED' });
  await client.verifyHealth();
}

function report(status, code) {
  console.log(JSON.stringify({
    status, ...(code ? { code } : {}), runId, windowMs: WINDOW_MS, recipientVerified: false, results
  }, null, 2));
}

try {
  const { values } = parseArgs({ options: {
    peer: { type: 'string' }, group: { type: 'string' }, image: { type: 'string' }, voice: { type: 'string' }
  } });
  if (!safeId(values.peer, ACCOUNT) || (values.group !== undefined && !safeId(values.group, ACCOUNT)) ||
      (values.group !== undefined && !Number.isSafeInteger(Number(values.peer)))) fail('INVALID_TEST_TARGETS');

  const [config, image, voice] = await Promise.all([loadConfig(values), loadImage(values.image), loadVoice(values.voice)]);
  const client = gateway(config);
  await client.verifyIdentity();
  try {
    await runChecks(client, config, image, voice);
    report('sender-evidence-only');
  } catch (error) {
    report('stopped', error instanceof WindowError ? error.code : 'TEST_WINDOW_FAILED');
    process.exitCode = 2;
  }
} catch (error) {
  const code = error instanceof WindowError ? error.code
    : typeof error?.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS_') ? 'INVALID_TEST_OPTIONS' : 'TEST_WINDOW_FAILED';
  report('blocked', code);
  process.exitCode = 1;
}
