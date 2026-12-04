import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request } from 'node:http';
import test from 'node:test';
import baseline from '../fixtures/snowluma-2.2.1-actions.json' with { type: 'json' };
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { ONEBOT_HTTP_READ_ACTIONS, startQqReadHttp } from '../src/gateway/read-http.mjs';
import { createVerifiedQqEvents } from '../src/gateway/upstream-events.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const accessToken = 'fixture-http-bearer-token';
const headers = { authorization: `Bearer ${accessToken}` };

test('HTTP actions stay inside the recorded SnowLuma read surface and exclude sensitive queries', () => {
  const recorded = new Map(baseline.actions.map(action => [action.name, action]));
  assert.equal(recorded.size, baseline.totals.declarativeActions);
  assert.equal(new Set(ONEBOT_HTTP_READ_ACTIONS).size, ONEBOT_HTTP_READ_ACTIONS.length);
  for (const name of ONEBOT_HTTP_READ_ACTIONS) {
    assert.equal(recorded.get(name)?.readOnly, true, name);
    assert.equal(recorded.get(name)?.kind, 'normal', name);
    assert.doesNotMatch(name, /credential|cookies|csrf|rkey|packet/i);
  }
});

async function runGateway(t, { accountId = '9000', onAction, provider = 'snowluma', snowlumaReadExtensions = true,
  forwardWebSocket = false } = {}) {
  const upstream = await oneBotGateway(t, { onAction });
  const client = new OneBotClient({ connection: () => ({ url: upstream.url, accessToken: 'fixture-secret' }),
    readOnly: true, snowlumaReadExtensions, reconnect: false });
  await client.start();
  const events = forwardWebSocket ? createVerifiedQqEvents(client, accountId) : undefined;
  if (events) assert.equal(await events.verifyCurrentConnection(), client.connectionGeneration);
  const api = await startQqReadHttp({ client, accountId, accessToken, provider, port: 0, events });
  t.after(async () => { await api.close(); events?.close(); client.stop(); });
  return { api, upstream, client };
}

function ok(respond, data) {
  respond({ status: 'ok', retcode: 0, data });
  return true;
}

test('only named group notice actions can use the underscore prefix over HTTP and WebSocket', async t => {
  const { api, upstream } = await runGateway(t, { provider: 'neronet', forwardWebSocket: true,
    onAction(packet, respond) {
      if (packet.action !== '_get_group_notice') return false;
      return ok(respond, [{ notice_id: 'fixture-notice' }]);
    } });
  const read = await fetch(api.url + '/_get_group_notice?group_id=456&count=3', { headers });
  assert.equal(read.status, 200);
  assert.deepEqual((await read.json()).data, [{ notice_id: 'fixture-notice' }]);
  const socket = new WebSocket(api.url.replace('http:', 'ws:') + '/api?access_token=' + accessToken);
  t.after(() => socket.close());
  await once(socket, 'open');
  const incoming = once(socket, 'message');
  socket.send(JSON.stringify({ action: '_get_group_notice', params: { group_id: 456, count: 1 }, echo: 1 }));
  const [event] = await incoming;
  assert.equal(JSON.parse(event.data).retcode, 0);
  for (const route of ['/_get_group_notice?group_id=456&count=51', '/_get_group_notice?group_id=456&other=1']) {
    assert.equal((await fetch(api.url + route, { headers })).status, 400);
  }
  assert.equal((await fetch(api.url + '/_send_group_notice?group_id=456', { headers })).status, 404);
  assert.equal((await fetch(api.url + '/_all_packets', { headers })).status, 404);
  assert.deepEqual(upstream.actions.filter(packet => packet.action.startsWith('_')).map(packet => packet.params),
    [{ group_id: '456', count: 3 }, { group_id: 456, count: 1 }]);
});

test('local gateway supports OneBot wire reads and normalized QQ reads without forwarding any send', async t => {
  const friendRows = [{ user_id: 123, nickname: 'fixture name', on_wire_only: 'retained' }];
  const { api, upstream } = await runGateway(t, { onAction(packet, respond) {
    if (packet.action === 'get_friend_list') return ok(respond, friendRows);
    if (packet.action === 'get_group_info') return ok(respond, { group_id: packet.params.group_id, group_name: 'fixture group' });
    if (packet.action === 'fetch_custom_face') return ok(respond, []);
    return false;
  } });
  const probe = async (route, options = {}) => {
    const response = await fetch(api.url + route, { ...options, headers: { ...headers, ...options.headers } });
    return { status: response.status, json: await response.json(), cached: response.headers.get('cache-control') };
  };
  assert.deepEqual(await probe('/get_friend_list/'), { status: 200, cached: 'no-store',
    json: { status: 'ok', retcode: 0, data: friendRows } });
  assert.deepEqual((await probe('/api/qq/friends')).json.data, [{ userId: '123', nickname: 'fixture name' }]);
  assert.equal((await probe('/get_group_info?group_id=456')).json.data.group_id, '456');
  assert.equal((await probe('/get_group_info', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: '{"group_id":456}' })).json.data.group_id, 456);
  assert.equal((await probe('/get_group_info', { method: 'POST', body: new URLSearchParams({ group_id: '789' }) })).json.data.group_id, '789');
  assert.equal((await probe('/api/qq/group?groupId=456&noCache=true')).json.data.groupId, '456');
  assert.deepEqual((await probe('/', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: '{"action":"get_friend_list","params":{}}' })).json.data, friendRows);
  assert.equal((await probe('/send_private_msg', { method: 'POST', body: '{}' })).status, 404);
  assert.equal((await probe('/', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: '{"action":"send_private_msg","params":{"user_id":123}}' })).status, 404);
  assert.equal((await probe('/get_credentials')).status, 404);
  assert.equal((await probe('/get_group_info?group_id=1&group_id=2')).status, 400);
  assert.equal((await probe('/get_friend_msg_history?user_id=123&count=101')).status, 400);
  assert.equal((await probe('/fetch_custom_face?count=501')).status, 400);
  assert.deepEqual((await probe('/fetch_custom_face?count=0')).json.data, []);
  assert.equal((await probe('/api/qq/messages?kind=private&id=123&limit=101')).status, 400);
  assert.equal((await probe('/get_msg', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: '{"message_id":9007199254740993}' })).status, 400);
  assert.equal((await probe('/get_group_info', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ group_id: 'a'.repeat(17 * 1024) }) })).status, 413);
  assert.equal((await probe('/get_group_info', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: '{"__proto__":{"group_id":456}}' })).status, 400);
  assert.deepEqual(upstream.actions.map(packet => packet.action), [
    'get_login_info', 'get_friend_list', 'get_login_info', 'get_friend_list',
    'get_login_info', 'get_group_info', 'get_login_info', 'get_group_info', 'get_login_info', 'get_group_info',
    'get_login_info', 'get_group_info', 'get_login_info', 'get_friend_list', 'get_login_info', 'fetch_custom_face'
  ]);
});

test('NapCat forward references use message_id on the raw OneBot path', async t => {
  const { api, upstream } = await runGateway(t, { provider: 'napcat', snowlumaReadExtensions: false,
    onAction(packet, respond) {
      if (packet.action !== 'get_forward_msg') return false;
      assert.deepEqual(packet.params, { message_id: 'forward-cache-id' });
      return ok(respond, { messages: [] });
    } });
  const response = await fetch(api.url + '/get_forward_msg', { method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'forward-cache-id' }) });
  assert.equal(response.status, 200);
  assert.deepEqual(upstream.actions.map(packet => packet.action), ['get_login_info', 'get_forward_msg']);
});

test('bearer auth, host and origin guards reject requests before accessing OneBot', async t => {
  const { api, upstream } = await runGateway(t);
  const response = await fetch(api.url + '/get_login_info?access_token=fixture-http-bearer-token');
  assert.equal(response.status, 401);
  assert.equal((await response.json()).message, 'AUTH_REQUIRED');
  const origin = await fetch(api.url + '/get_login_info', { headers: { ...headers, origin: 'http://untrusted.invalid' } });
  assert.equal(origin.status, 403);
  await origin.text();
  const hostStatus = await new Promise((resolve, reject) => {
    const req = request(api.url + '/get_login_info', { headers: { ...headers, host: 'untrusted.invalid' } }, res => {
      res.resume(); res.on('end', () => resolve(res.statusCode));
    });
    req.once('error', reject).end();
  });
  assert.equal(hostStatus, 403);
  assert.deepEqual(upstream.actions, []);
});

test('image queries forward only simple cached image identifiers', async t => {
  const { api, upstream } = await runGateway(t, { onAction(packet, respond) {
    if (packet.action !== 'get_image') return false;
    return ok(respond, { url: 'https://example.invalid/fixture.png', file_size: '64' });
  } });
  const post = async (path, params) => {
    const response = await fetch(api.url + path, { method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(params) });
    return { ...await response.json(), status: response.status };
  };
  for (const file of ['.', '../file.png', 'C:\\file.png', '//example.invalid/image', 'file.png\n',
    'base64://AAAA', 'https://example.invalid/file', '%2Ffile.png', 'A'.repeat(513), 123]) {
    assert.equal((await post('/get_image', { file })).status, 400);
  }
  assert.equal((await post('/get_image', { file: 'image.png', file_id: 'different.png' })).status, 400);
  assert.equal((await post('/get_image', { file: 'image.png', url: 'https://example.invalid/' })).status, 400);
  assert.deepEqual(upstream.actions, []);
  assert.equal((await post('/get_image', { file: 'f9-A0123456789.gif' })).data.file_size, '64');
  assert.equal((await post('/', { action: 'get_image', params: { file_id: 'opaque+=@-_id' } })).status, 200);
  assert.deepEqual(upstream.actions.map(packet => [packet.action, packet.params]), [
    ['get_login_info', {}], ['get_image', { file: 'f9-A0123456789.gif' }],
    ['get_login_info', {}], ['get_image', { file_id: 'opaque+=@-_id' }]
  ]);
});

test('voice metadata accepts only a cache key and projects no converted bytes or server paths', async t => {
  const url = 'https://example.invalid/voice.silk?fixture=1';
  const { api, upstream } = await runGateway(t, { onAction(packet, respond) {
    if (packet.action !== 'get_record') return false;
    const withRemote = packet.params.file === 'cached-voice.silk';
    return ok(respond, {
      file: 'D:\\private\\local.silk', url: withRemote ? url : 'file:///D:/private/local.silk',
      file_size: '64', file_name: withRemote ? 'voice.silk' : 'D:\\private\\local.silk',
      base64: 'U0VMRUNUX01F', out_format: 'mp3'
    });
  } });
  const post = async (params, path = '/get_record') => {
    const response = await fetch(api.url + path, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(params) });
    return { status: response.status, envelope: await response.json() };
  };
  for (const params of [{ file: 'cached-voice.silk', out_format: 'mp3' }, { file: 'cached-voice.silk', out_format: '' },
    { file: 'D:\\private\\local.silk' }, { file_id: 'https://example.invalid/voice' }, { file: 'base64://AAAA' },
    { file_id: '../hidden' }, { message_id: '-14' }, { file: 'same', file_id: 'same' }]) {
    assert.equal((await post(params)).status, 400);
  }
  assert.deepEqual(upstream.actions, []);
  assert.deepEqual((await post({ file: 'cached-voice.silk' })).envelope.data, { file: url, url, file_size: '64', file_name: 'voice.silk' });
  const local = await post({ action: 'get_record', params: { file_id: 'voice-cache-id' } }, '/');
  assert.deepEqual(local.envelope.data, { file: 'voice-cache-id', url: '', file_size: '64', file_name: 'voice-cache-id' });
  assert.doesNotMatch(JSON.stringify(local.envelope), /private|base64|out_format/);
  assert.deepEqual(upstream.actions.map(packet => [packet.action, packet.params]), [
    ['get_login_info', {}], ['get_record', { file: 'cached-voice.silk' }],
    ['get_login_info', {}], ['get_record', { file_id: 'voice-cache-id' }]
  ]);
});

test('system face metadata supports the bridge SDK call and refuses forcing an upstream refresh', async t => {
  const face = { q_sid: '14', q_des: 'fixture face', url: 'https://example.invalid/face.png', emoji_name_alias: ['fixture'] };
  const { api, upstream } = await runGateway(t, { onAction(packet, respond) {
    return packet.action === 'fetch_face_entity' && ok(respond, Number(packet.params.face_id) === 14 ? face : null);
  } });
  const post = params => fetch(`${api.url}/fetch_face_entity`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify(params) });
  for (const params of [{ face_id: 14, refresh: true }, { face_id: 14, refresh: 'true' }, { face_id: -1 },
    { face_id: 2147483648 }, { face_id: 'file:///face' }, { face_id: 14, url: 'https://example.invalid/' }, {}]) {
    assert.equal((await post(params)).status, 400);
  }
  assert.deepEqual(upstream.actions, []);
  assert.deepEqual((await (await post({ face_id: 14, refresh: false })).json()).data, face);
  assert.equal((await (await fetch(`${api.url}/fetch_face_entity?face_id=0&refresh=false`, { headers })).json()).data, null);
  assert.deepEqual(upstream.actions.map(packet => [packet.action, packet.params]), [
    ['get_login_info', {}], ['fetch_face_entity', { face_id: 14, refresh: false }],
    ['get_login_info', {}], ['fetch_face_entity', { face_id: '0', refresh: 'false' }]
  ]);
});

test('media and system face metadata operations require SnowLuma and an opted-in upstream client', async t => {
  for (const options of [{ provider: 'napcat' }, { snowlumaReadExtensions: false }]) {
    const { api, upstream } = await runGateway(t, options);
    for (const action of ['get_record?file=cached-voice.silk', 'fetch_face_entity?face_id=14']) {
      const response = await fetch(`${api.url}/${action}`, { headers });
      assert.equal(response.status, 404);
      assert.equal((await response.json()).message, 'ACTION_NOT_AVAILABLE');
    }
    assert.deepEqual(upstream.actions, []);
  }
});

test('forward WebSocket applies the same SnowLuma read restrictions as HTTP', async t => {
  const { api, upstream } = await runGateway(t, { forwardWebSocket: true, onAction(packet, respond) {
    if (packet.action === 'get_record') return ok(respond, { file: 'D:\\private\\local.silk', base64: 'fixture' });
    if (packet.action === 'fetch_face_entity') return ok(respond, null);
    return false;
  } });
  const socket = new WebSocket(`${api.url.replace('http:', 'ws:')}/api?access_token=${accessToken}`);
  t.after(() => socket.close());
  await once(socket, 'open', { signal: AbortSignal.timeout(2000) });
  const call = async (action, params) => {
    const result = once(socket, 'message', { signal: AbortSignal.timeout(2000) });
    socket.send(JSON.stringify({ action, params, echo: action }));
    const [event] = await result;
    return JSON.parse(event.data);
  };
  const before = upstream.actions.length;
  assert.equal((await call('get_record', { file: 'voice.silk', out_format: 'mp3' })).message, 'INVALID_PARAMETERS');
  assert.equal((await call('fetch_face_entity', { face_id: 14, refresh: true })).message, 'INVALID_PARAMETERS');
  assert.equal(upstream.actions.length, before);
  assert.deepEqual((await call('get_record', { file: 'voice.silk' })).data,
    { file: 'voice.silk', url: '', file_size: '0', file_name: 'voice.silk' });
  assert.equal((await call('fetch_face_entity', { face_id: 14 })).data, null);
});

test('the dashboard serves only fixed static assets without exposing private QQ data', async t => {
  const { api, upstream } = await runGateway(t);
  const page = await fetch(api.url + '/ui');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /connect-src 'self'/);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.doesNotMatch(page.headers.get('content-security-policy'), /unsafe-inline/);
  const html = await page.text();
  assert.match(html, /\/ui\/app\.js/);
  assert.doesNotMatch(html, /fixture-secret|fixture-http-bearer-token/);
  const app = await fetch(api.url + '/ui/app.js');
  assert.equal(app.status, 200);
  await app.text();
  assert.equal((await fetch(api.url + '/api/qq/profile')).status, 401);
  assert.deepEqual(upstream.actions, []);
});

test('gateway refuses an account mismatch and does not return raw upstream errors', async t => {
  const wrong = await runGateway(t, { accountId: '9001' });
  const rejected = await fetch(wrong.api.url + '/get_friend_list', { headers });
  assert.equal(rejected.status, 502);
  assert.equal((await rejected.json()).message, 'ACCOUNT_MISMATCH');
  assert.deepEqual(wrong.upstream.actions.map(packet => packet.action), ['get_login_info']);

  const bad = await runGateway(t, { onAction(packet, respond) {
    if (packet.action !== 'get_msg') return false;
    respond({ status: 'failed', retcode: 1, message: 'synthetic private gateway content' });
    return true;
  } });
  const error = await fetch(bad.api.url + '/get_msg?message_id=-7', { headers });
  assert.equal(error.status, 502);
  assert.doesNotMatch(await error.text(), /synthetic private/);
  bad.client.stop();
  const unavailable = await fetch(bad.api.url + '/get_msg?message_id=-7', { headers });
  assert.equal(unavailable.status, 503);
  assert.equal((await unavailable.json()).message, 'UPSTREAM_UNAVAILABLE');
});
