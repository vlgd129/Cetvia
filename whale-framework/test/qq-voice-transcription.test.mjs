import assert from 'node:assert/strict';
import test from 'node:test';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { createVoiceTranscription } from '../src/gateway/voice-transcription.mjs';
import { startQqReadHttp, ONEBOT_HTTP_READ_ACTIONS } from '../src/gateway/read-http.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const accountId = '9000';
const privateMessage = { user_id: 123, message_type: 'private', message_id: -77,
  message: [{ type: 'record', data: { file: 'cached-voice-id' } }] };
const outboundMessage = { ...privateMessage, user_id: 9000, target_id: 123 };
const groupMessage = { self_id: 9000, user_id: 123, group_id: 456, message_type: 'group', post_type: 'message', message_id: -78,
  message: [{ type: 'record', data: { file: 'cached-group-voice-id' } }] };

async function fixture(t, overrides = {}) {
  const gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (packet.action === 'get_login_info') { respond({ status: 'ok', retcode: 0, data: { user_id: overrides.loginId ?? 9000, nickname: 'fixture' } }); return true; }
    if (packet.action === 'get_msg') {
      overrides.onLookup?.();
      respond({ status: 'ok', retcode: 0, data: overrides.message ?? privateMessage });
      return true;
    }
    if (packet.action === 'fetch_ptt_text') { respond({ status: 'ok', retcode: 0, data: { text: 'fixture transcription' } }); return true; }
    return false;
  } });
  const transcriber = createVoiceTranscription({
    connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }), accountId,
    allowedScopes: ['private:123', 'group:456']
  });
  t.after(() => transcriber.close());
  return { gateway, transcriber };
}

test('voice transcription uses only a pinned message id and validates the existing record scope', async t => {
  const { gateway, transcriber } = await fixture(t, { message: outboundMessage });
  assert.deepEqual(await transcriber.transcribe({ params: { message_id: '-77' } }), { text: 'fixture transcription' });
  assert.deepEqual(gateway.actions.map(({ action, params }) => [action, params]), [
    ['get_login_info', {}], ['get_msg', { message_id: '-77' }], ['fetch_ptt_text', { message_id: '-77' }]
  ]);
  for (const params of [{ message_id: 'not-a-message' }, { message_id: -2147483649 }, { message_id: 0 },
    { message_id: -77, file: 'file:///private' }, { message_id: -77, url: 'https://invalid.example/voice' }]) {
    await assert.rejects(transcriber.transcribe({ params }), { code: 'INVALID_VOICE_MESSAGE_ID' });
  }
  assert.equal(gateway.actions.length, 3);
  transcriber.close();
  await assert.rejects(transcriber.transcribe({ params: { message_id: '-77' } }), { code: 'VOICE_TRANSCRIPTION_CLOSED' });
});

test('voice transcription handles group records and refuses a mismatched message shape', async t => {
  const { transcriber } = await fixture(t, { message: groupMessage });
  assert.deepEqual(await transcriber.transcribe({ params: { message_id: -78 } }), { text: 'fixture transcription' });
  await assert.rejects(transcriber.transcribe({ params: { message_id: -77 } }), { code: 'VOICE_MESSAGE_MISMATCH' });
  const excluded = await fixture(t, { message: { ...groupMessage, group_id: 999 } });
  await assert.rejects(excluded.transcriber.transcribe({ params: { message_id: -78 } }), { code: 'VOICE_SCOPE_DENIED' });
  assert.deepEqual(excluded.gateway.actions.map(packet => packet.action), ['get_login_info', 'get_msg']);
});

test('voice transcription rejects messages without a record before calling the conversion action', async t => {
  const { gateway, transcriber } = await fixture(t, { message: { ...privateMessage, message: [{ type: 'text', data: { text: 'no voice' } }] } });
  await assert.rejects(transcriber.transcribe({ params: { message_id: -77 } }), { code: 'VOICE_SEGMENT_NOT_FOUND' });
  assert.deepEqual(gateway.actions.map(({ action }) => action), ['get_login_info', 'get_msg']);
});

test('voice transcription fails before the active action if account or request generation changes', async t => {
  const wrong = await fixture(t, { loginId: 9001 });
  await assert.rejects(wrong.transcriber.transcribe({ params: { message_id: '-77' } }), { code: 'VOICE_ACCOUNT_MISMATCH' });
  assert.deepEqual(wrong.gateway.actions.map(packet => packet.action), ['get_login_info']);

  let current = true;
  const changed = await fixture(t, { onLookup() { current = false; } });
  await assert.rejects(changed.transcriber.transcribe({ params: { message_id: '-77' }, isCurrent: () => current }), {
    code: 'VOICE_UPSTREAM_UNAVAILABLE'
  });
  assert.deepEqual(changed.gateway.actions.map(packet => packet.action), ['get_login_info', 'get_msg']);
});

test('voice transcription keeps its reservation after caller cancellation until the upstream deadline', async t => {
  let entered;
  const cancelled = new AbortController();
  const started = new Promise(resolve => { entered = resolve; });
  const gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (packet.action === 'get_login_info') { respond({ status: 'ok', retcode: 0, data: { user_id: 9000 } }); return true; }
    if (packet.action === 'get_msg') { respond({ status: 'ok', retcode: 0, data: privateMessage }); return true; }
    if (packet.action === 'fetch_ptt_text') { entered(); return true; }
    return false;
  } });
  const transcriber = createVoiceTranscription({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    accountId, allowedScopes: ['private:123'], timeoutMs: 300 });
  t.after(() => transcriber.close());
  const pending = assert.rejects(transcriber.transcribe({ params: { message_id: -77 }, signal: cancelled.signal }), { code: 'VOICE_REQUEST_CANCELLED' });
  await started;
  cancelled.abort();
  await assert.rejects(transcriber.transcribe({ params: { message_id: '-77' } }), { code: 'VOICE_REQUEST_LIMIT' });
  await pending;
  assert.deepEqual(gateway.actions.map(packet => packet.action), ['get_login_info', 'get_msg', 'fetch_ptt_text']);
});

test('voice transcription reports a bounded upstream timeout without retrying', async t => {
  const gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (packet.action === 'get_msg') {
      respond({ status: 'ok', retcode: 0, data: privateMessage });
      return true;
    }
    return packet.action === 'fetch_ptt_text';
  } });
  const transcriber = createVoiceTranscription({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    accountId, allowedScopes: ['private:123'], timeoutMs: 300 });
  t.after(() => transcriber.close());
  await assert.rejects(transcriber.transcribe({ params: { message_id: -77 } }), { code: 'VOICE_UPSTREAM_TIMEOUT' });
  assert.deepEqual(gateway.actions.map(packet => packet.action), ['get_login_info', 'get_msg', 'fetch_ptt_text']);
});

test('candidate routes make canonical transcription a separate opt-in and require POST', async t => {
  const { gateway, transcriber } = await fixture(t);
  const connection = () => ({ url: gateway.url, accessToken: 'fixture-secret' });
  const client = new OneBotClient({ connection, expectedSelfId: accountId, readOnly: true });
  const accessToken = 'fixture-local-http-voice';
  const authorization = `Bearer ${accessToken}`;
  await client.start();
  const defaults = await startQqReadHttp({ client, accountId, accessToken, port: 0 });
  const enabled = await startQqReadHttp({ client, accountId, accessToken, port: 0, voiceTranscription: transcriber });
  t.after(async () => { await Promise.all([defaults.close(), enabled.close()]); client.stop(); });
  const headers = { authorization, 'content-type': 'application/json' };
  const post = (url, params, route = '/fetch_ptt_text') => fetch(url + route, { method: 'POST', headers, body: JSON.stringify(params) });
  assert.equal(ONEBOT_HTTP_READ_ACTIONS.includes('fetch_ptt_text'), false);
  assert.equal((await post(defaults.url, { message_id: '-77' })).status, 404);
  assert.equal((await fetch(enabled.url + '/fetch_ptt_text?message_id=-77', { headers })).status, 405);
  assert.equal((await post(enabled.url, { message_id: '-77' }, '/get_ptt_text')).status, 404);
  assert.equal((await post(enabled.url, { message_id: '-77', file: 'file:///private' })).status, 400);
  assert.equal(gateway.actions.filter(packet => packet.action === 'fetch_ptt_text').length, 0);
  const response = await post(enabled.url, { action: 'fetch_ptt_text', params: { message_id: '-77' } }, '/');
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok', retcode: 0, data: { text: 'fixture transcription' } });
  const health = await fetch(enabled.url + '/healthz', { headers });
  assert.equal((await health.json()).data.voiceTranscriptionConfigured, true);
});
