import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash, createHmac } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { startQqReadHttp } from '../src/gateway/read-http.mjs';
import { createQqGatewaySender } from '../src/gateway/send-controller.mjs';
import { createVerifiedQqEvents } from '../src/gateway/upstream-events.mjs';
import { QqSendControl } from '../src/storage/qq-send-control.mjs';
import { Outbox } from '../src/storage/outbox.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const accountId = '9000';
const token = 'independent-gateway-secret';
const httpHeaders = { authorization: `Bearer ${token}`, 'content-type': 'application/json' };

async function waitForPacket(socket, predicate) {
  const deadline = AbortSignal.timeout(3000);
  while (!deadline.aborted) {
    const [raw] = await once(socket, 'message', { signal: deadline });
    const packet = JSON.parse(raw.toString());
    if (predicate(packet)) return packet;
  }
}

test('HTTP and WebSocket share sender ownership, event verification and idempotency', async t => {
  const upstream = await oneBotGateway(t, { onAction(packet, reply) {
    if (packet.action !== 'send_private_msg') return false;
    if (packet.params.message === 'ambiguous') reply({ status: 'failed', retcode: 100 });
    else reply({ status: 'ok', retcode: 0, data: { message_id: -42 } });
    return true;
  } });
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'whale-qq-gateway-'));
  const database = path.join(directory, 'sender.db');
  const control = new QqSendControl({ file: database, accountId });
  const connection = () => ({ url: upstream.url, accessToken: 'fixture-secret' });
  const readClient = new OneBotClient({ connection, expectedSelfId: accountId, reconnect: false });
  const writeClient = new OneBotClient({ connection, expectedSelfId: accountId, readOnly: false, reconnect: false });
  const events = createVerifiedQqEvents(readClient, accountId);
  const sender = createQqGatewaySender({ client: writeClient, database, provider: 'fixture', accountId,
    allowedScopes: ['private:123'] });
  let api, socket;
  t.after(async () => {
    socket?.terminate();
    await api?.close();
    await sender.close();
    events.close(); readClient.stop(); writeClient.stop(); control.close();
    assert.match(path.relative(parent, fs.realpathSync.native(directory)), /^whale-qq-gateway-[^/\\]+$/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await Promise.all([readClient.start(), writeClient.start()]);
  assert.equal(await events.verifyCurrentConnection(), readClient.connectionGeneration);
  api = await startQqReadHttp({ client: readClient, accountId, accessToken: token, port: 0, events, sender });
  socket = new WebSocket(api.url.replace('http:', 'ws:') + '/?access_token=' + token);
  await once(socket, 'open');
  const wsCall = (action, params, echo, requestId) => {
    const result = waitForPacket(socket, packet => packet.echo === echo);
    socket.send(JSON.stringify({ action, params, echo, idempotency_key: requestId }));
    return result;
  };
  const submit = async (message, requestId) => {
    const res = await fetch(api.url + '/send_private_msg', { method: 'POST',
      headers: { ...httpHeaders, 'idempotency-key': requestId }, body: JSON.stringify({ user_id: 123, message }) });
    return { status: res.status, body: await res.json() };
  };

  assert.equal((await submit('fixture', 'stable')).body.message, 'RUNNER_INACTIVE');
  assert.equal(upstream.actions.filter(packet => packet.action === 'send_private_msg').length, 0);
  control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 });

  const event = waitForPacket(socket, packet => packet.post_type === 'message');
  upstream.broadcast({ post_type: 'message', message_type: 'private', self_id: 9000,
    user_id: 123, message_id: -41, time: 1795600001, message: 'fixture event' });
  assert.equal((await event).message_id, -41);

  assert.deepEqual((await submit('fixture', 'stable')).body.data, { message_id: -42 });
  const same = await wsCall('send_msg', { message_type: 'private', user_id: 123, message: 'fixture' }, 'same', 'stable');
  assert.deepEqual(same, { status: 'ok', retcode: 0, data: { message_id: -42 }, echo: 'same' });
  const denied = await wsCall('send_group_msg', { group_id: 456, message: 'fixture' }, 'denied', 'wrong-scope');
  assert.equal(denied.message, 'SEND_SCOPE_DENIED');
  assert.equal((await wsCall('send_packet', {}, 'raw')).message, 'ACTION_NOT_AVAILABLE');
  const ambiguous = await submit('ambiguous', 'uncertain');
  assert.equal(ambiguous.status, 502);
  assert.equal(ambiguous.body.message, 'SEND_OUTCOME_UNKNOWN');
  assert.equal((await wsCall('send_private_msg', { user_id: 123, message: 'ambiguous' }, 'retry', 'uncertain')).message, 'SEND_OUTCOME_UNKNOWN');
  assert.equal(upstream.actions.filter(packet => packet.action === 'send_private_msg').length, 2);
  assert.equal(upstream.actions.some(packet => ['send_packet', 'send_group_msg'].includes(packet.action)), false);
  assert.equal(control.state().newOutbox.unknown, 1);
});

test('gateway bounds the send queue and fences interrupted requests across upstream reconnect', { timeout: 12000 }, async t => {
  const held = Promise.withResolvers();
  const interrupted = Promise.withResolvers();
  const sent = [];
  const upstream = await oneBotGateway(t, { onAction(packet, reply) {
    if (packet.action !== 'send_private_msg') return false;
    const message = packet.params.message;
    sent.push(message);
    const response = { status: 'ok', retcode: 0, data: { message_id: -sent.length } };
    if (message === 'held') held.resolve(() => reply(response));
    else if (message === 'interrupted') interrupted.resolve();
    else reply(response);
    return true;
  } });
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'whale-qq-gateway-'));
  const database = path.join(directory, 'sender.db');
  const provider = 'fixture';
  const control = new QqSendControl({ file: database, accountId });
  const outbox = new Outbox({ file: database, provider, accountId, requireRunner: true });
  const client = new OneBotClient({ connection: () => ({ url: upstream.url, accessToken: 'fixture-secret' }),
    expectedSelfId: accountId, readOnly: false, reconnect: false });
  const sender = createQqGatewaySender({ client, database, provider, accountId,
    allowedScopes: ['private:123'], timeoutMs: 5000 });
  t.after(async () => {
    client.stop();
    await sender.close();
    outbox.close();
    control.close();
    assert.match(path.relative(parent, fs.realpathSync.native(directory)), /^whale-qq-gateway-[^/\\]+$/);
    fs.rmSync(directory, { recursive: true, force: true });
  });

  control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 });
  await client.start();
  const originalGeneration = client.connectionGeneration;
  const submit = message => {
    const generation = client.connectionGeneration;
    return sender.send({ action: 'send_private_msg', params: { user_id: 123, message }, requestId: message,
      isCurrent: () => generation !== null && client.connectionGeneration === generation });
  };
  const queued = Array.from({ length: 15 }, (_, index) => `queued-${index + 1}`);
  const responses = Promise.all([submit('held'), ...queued.map(message => submit(message))]);
  const release = await held.promise;
  try {
    await assert.rejects(submit('overflow'), { code: 'SEND_QUEUE_FULL', status: 503 });
    assert.deepEqual(sent, ['held']);
    assert.equal(outbox.get('gateway:held').status, 'dispatching');
    assert.equal(outbox.get('gateway:overflow'), null);
  } finally { release(); }
  assert.deepEqual(await responses, ['held', ...queued].map((_, index) => ({ message_id: -(index + 1) })));
  assert.deepEqual(sent, ['held', ...queued]);

  const interruptedResult = assert.rejects(submit('interrupted'), { code: 'SEND_OUTCOME_UNKNOWN', status: 502 });
  await interrupted.promise;
  const staleResult = assert.rejects(submit('stale-queued'), { code: 'UPSTREAM_UNAVAILABLE', status: 503 });
  upstream.disconnect();
  await Promise.all([interruptedResult, staleResult]);
  assert.equal(outbox.get('gateway:interrupted').status, 'unknown');
  assert.equal(outbox.get('gateway:stale-queued'), null);

  await client.start();
  assert.notEqual(client.connectionGeneration, originalGeneration);
  await assert.rejects(submit('interrupted'), { code: 'SEND_OUTCOME_UNKNOWN', status: 502 });
  assert.deepEqual(await submit('stale-queued'), { message_id: -18 });
  assert.deepEqual(await submit('stale-queued'), { message_id: -18 });
  assert.deepEqual(sent, ['held', ...queued, 'interrupted', 'stale-queued']);
  assert.deepEqual(outbox.stats(), { pending: 0, dispatching: 0, confirmed: 17, rejected: 0, unknown: 1 });
  await sender.close();
  assert.deepEqual(control.handoffPreflight({ runner: 'snowluma', expectedRunner: 'new', expectedGeneration: 2 }).blockers,
    ['SEND_OUTCOME_UNKNOWN']);
});

test('opt-in QQ interactions are scoped, ledger-backed and accept a null acknowledgement', async t => {
  const upstream = await oneBotGateway(t, { onAction(packet, reply) {
    const { action, params } = packet;
    if (action === 'get_group_member_info') {
      reply({ status: 'ok', retcode: 0, data: { group_id: params.group_id, user_id: 123 } });
    } else if (action === 'get_msg') {
      reply({ status: 'ok', retcode: 0, data: { message_type: 'group', message_id: params.message_id, group_id: 456 } });
    } else if (action === 'group_poke' || action === 'set_msg_emoji_like') {
      reply({ status: 'ok', retcode: 0, data: null });
    } else if (action === 'set_qq_profile') {
      reply({ status: 'failed', retcode: 18, data: null });
    } else {
      return false;
    }
    return true;
  } });
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'whale-qq-interactions-'));
  const file = path.join(directory, 'sender.db');
  const control = new QqSendControl({ file, accountId });
  const connection = () => ({ url: upstream.url, accessToken: 'fixture-secret' });
  const readClient = new OneBotClient({ connection, expectedSelfId: accountId, reconnect: false });
  const writeClient = new OneBotClient({ connection, expectedSelfId: accountId, readOnly: false, reconnect: false });
  const events = createVerifiedQqEvents(readClient, accountId);
  const senderOptions = { client: writeClient, database: file, provider: 'snowluma', accountId,
    allowedScopes: ['group:456', 'group:789'] };
  let sender = createQqGatewaySender(senderOptions), api, socket;
  t.after(async () => {
    socket?.terminate();
    await api?.close();
    await sender.close();
    events.close(); readClient.stop(); writeClient.stop(); control.close();
    assert.match(path.relative(parent, fs.realpathSync.native(directory)), /^whale-qq-interactions-[^/\\]+$/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await Promise.all([readClient.start(), writeClient.start()]);
  await events.verifyCurrentConnection();
  const start = () => startQqReadHttp({ client: readClient, accountId, accessToken: token, port: 0, events, sender });
  api = await start();
  const post = async (action, params, id) => {
    const response = await fetch(api.url + '/' + action, { method: 'POST',
      headers: { ...httpHeaders, 'idempotency-key': id }, body: JSON.stringify(params) });
    return { http: response.status, ...await response.json() };
  };
  const poke = { group_id: 456, user_id: 123 };
  const reaction = { group_id: 456, message_id: -72, emoji_id: '128077' };
  assert.equal((await post('group_poke', poke, 'off')).http, 404);
  assert.equal((await post('set_qq_profile', { nickname: 'Fixture whale' }, 'off')).http, 404);
  await api.close();
  await sender.close();
  sender = createQqGatewaySender({ ...senderOptions, allowInteractions: true, allowNicknameChange: true });
  api = await start();
  assert.equal((await post('group_poke', poke, 'poke')).message, 'RUNNER_INACTIVE');
  control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 });
  const get = await fetch(api.url + '/group_poke', { headers: httpHeaders });
  assert.equal(get.status, 405);
  await get.text();
  assert.equal((await post('friend_poke', { user_id: 123 }, 'private')).message, 'SEND_SCOPE_DENIED');
  assert.equal((await post('set_msg_emoji_like', { ...reaction, group_id: 789 }, 'wrong-group')).message,
    'INTERACTION_TARGET_UNVERIFIED');
  assert.equal((await post('group_poke', { ...poke, user_id: 678 }, 'not-member')).message, 'INTERACTION_TARGET_UNVERIFIED');
  assert.equal((await post('set_msg_emoji_like', { message_id: -72, emoji_id: '128077' }, 'no-group')).http, 400);
  assert.equal((await post('set_qq_profile', { nickname: 'Fixture whale', sex: 1 }, 'extra')).http, 400);
  let checks = 0;
  await assert.rejects(sender.send({ action: 'group_poke', params: poke, requestId: 'stale',
    isCurrent: () => ++checks === 1 }), { code: 'SEND_CANCELLED' });
  assert.equal((await post('group_poke', poke, 'poke')).data, null);
  assert.equal((await post('set_msg_emoji_like', reaction, 'react')).data, null);

  socket = new WebSocket(api.url.replace('http:', 'ws:') + '/api?access_token=' + token);
  await once(socket, 'open');
  const replay = waitForPacket(socket, packet => packet.echo === 'fixture-poke');
  socket.send(JSON.stringify({ action: 'send_poke', params: { group_id: '456', user_id: '123' },
    echo: 'fixture-poke', idempotency_key: 'poke' }));
  assert.deepEqual(await replay, { status: 'ok', retcode: 0, data: null, echo: 'fixture-poke' });

  const nickname = { nickname: 'Fixture whale' };
  assert.equal((await post('set_qq_profile', nickname, 'nickname')).message, 'SEND_OUTCOME_UNKNOWN');
  assert.equal((await post('set_qq_profile', nickname, 'nickname')).message, 'SEND_OUTCOME_UNKNOWN');
  assert.deepEqual(upstream.actions.filter(({ action }) => ['group_poke', 'set_msg_emoji_like', 'set_qq_profile'].includes(action))
    .map(({ action, params }) => [action, params]), [
    ['group_poke', poke],
    ['set_msg_emoji_like', { message_id: -72, emoji_id: '128077', set: true }],
    ['set_qq_profile', nickname]
  ]);
  await sender.close();
  assert.throws(() => control.switchRunner({ runner: 'snowluma', expectedRunner: 'new', expectedGeneration: 2 }),
    { code: 'SEND_OUTCOME_UNKNOWN' });
  const outbox = new Outbox({ file, accountId, provider: 'snowluma', requireRunner: true });
  try {
    const actor = outbox.claimSender({ owner: 'fixture-reconcile' });
    assert.throws(() => outbox.reconcileUnknown(actor, 'gateway:nickname', { status: 'confirmed', messageId: -72 }),
      { code: 'INVALID_RECONCILIATION' });
    assert.equal(outbox.reconcileUnknown(actor, 'gateway:nickname', { status: 'confirmed', applied: true }).status, 'confirmed');
    outbox.releaseSender(actor);
  } finally { outbox.close(); }
  assert.equal(control.switchRunner({ runner: 'snowluma', expectedRunner: 'new', expectedGeneration: 2 }).runner, 'snowluma');
});

test('QQ mutations prove scoped targets, bind live request events and reuse settled receipts after restart', async t => {
  const writes = new Set(['delete_msg', 'set_group_ban', 'set_group_admin', 'set_group_name',
    'set_group_whole_ban', 'set_group_card', 'set_group_kick', 'set_friend_add_request', 'set_group_add_request']);
  const upstream = await oneBotGateway(t, { onAction({ action, params }, reply) {
    let data;
    if (action === 'get_msg') {
      data = params.message_id === -70 ? { message_type: 'private', user_id: 9000, target_id: 123, message_id: -70 }
        : { message_type: 'group', user_id: params.message_id === -71 ? 9000 : 123, group_id: 456, message_id: params.message_id };
    } else if (action === 'get_group_member_info') {
      const role = params.user_id === 9000 ? (params.group_id === 789 ? 'member' : 'admin') :
        params.user_id === 222 ? 'owner' : 'member';
      data = { group_id: params.group_id, user_id: params.user_id, role };
    } else if (writes.has(action)) {
      if (action === 'set_group_name') {
        reply({ status: 'failed', retcode: 18, data: null });
        return true;
      }
      data = null;
    } else {
      return false;
    }
    reply({ status: 'ok', retcode: 0, data });
    return true;
  } });
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'whale-qq-mutations-'));
  const file = path.join(directory, 'sender.db');
  const control = new QqSendControl({ file, accountId });
  const connection = () => ({ url: upstream.url, accessToken: 'fixture-secret' });
  const readClient = new OneBotClient({ connection, expectedSelfId: accountId, reconnect: true, retryDelays: { minMs: 1, maxMs: 1 } });
  const writeClient = new OneBotClient({ connection, expectedSelfId: accountId, readOnly: false, reconnect: true });
  const events = createVerifiedQqEvents(readClient, accountId);
  const options = { client: writeClient, database: file, provider: 'snowluma', accountId, events,
    allowedScopes: ['private:999'], allowRevoke: true, allowRequests: true, allowGroupAdmin: true,
    allowedRevokeScopes: ['private:123', 'group:456'], allowedRequestScopes: ['private:123', 'group:456'],
    allowedGroupAdminScopes: ['group:456', 'group:789'] };
  let sender = createQqGatewaySender(options);
  let api;
  let socket;
  t.after(async () => {
    socket?.terminate();
    await api?.close();
    await sender.close();
    events.close(); readClient.stop(); writeClient.stop(); control.close();
    assert.match(path.relative(parent, fs.realpathSync.native(directory)), /^whale-qq-mutations-[^/\\]+$/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  assert.throws(() => createQqGatewaySender({ ...options, allowedGroupAdminScopes: ['private:456'] }), TypeError);
  assert.throws(() => createQqGatewaySender({ ...options, provider: 'fixture' }), TypeError);
  await Promise.all([readClient.start(), writeClient.start()]);
  await events.verifyCurrentConnection();
  const createApi = () => startQqReadHttp({ client: readClient, accountId, accessToken: token, port: 0, events, sender });
  api = await createApi();
  const post = async (action, params, key) => {
    const response = await fetch(api.url + '/' + action, { method: 'POST',
      headers: { ...httpHeaders, ...(key ? { 'idempotency-key': key } : {}) }, body: JSON.stringify(params) });
    return { http: response.status, ...await response.json() };
  };
  const emitRequest = async (params) => {
    const observed = new Promise(resolve => {
      const off = events.subscribeEvents(packet => {
        if (packet.flag === params.flag) { off(); resolve(); }
      });
    });
    upstream.broadcast({ post_type: 'request', self_id: 9000, ...params });
    await observed;
  };
  const revoke = { message_id: -71, group_id: 456 };
  assert.equal((await post('delete_msg', revoke, 'revoke')).message, 'RUNNER_INACTIVE');
  control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 });
  assert.equal((await post('delete_msg', revoke)).message, 'INVALID_REQUEST_ID');
  assert.equal((await post('delete_msg', { message_id: -71 }, 'no-scope')).message, 'INVALID_SEND_PARAMETERS');
  assert.equal((await post('delete_msg', { ...revoke, group_id: 789 }, 'wrong-scope')).message, 'SEND_SCOPE_DENIED');
  assert.equal((await post('delete_msg', { ...revoke, message_id: -72 }, 'not-self')).message, 'INTERACTION_TARGET_UNVERIFIED');
  assert.equal((await post('delete_msg', { message_id: -70, user_id: 123 }, 'private-revoke')).http, 200);
  assert.equal((await post('delete_msg', revoke, 'revoke')).http, 200);
  assert.equal((await post('delete_msg', { group_id: '456', message_id: '-71' }, 'revoke')).http, 200);

  const ban = { group_id: 456, user_id: 123, duration: 0 };
  assert.equal((await post('set_group_ban', { ...ban, duration: '0' }, 'invalid')).message, 'INVALID_SEND_PARAMETERS');
  assert.equal((await post('set_group_ban', { ...ban, duration: 2592001 }, 'too-long')).message, 'INVALID_SEND_PARAMETERS');
  assert.equal((await post('set_group_ban', { ...ban, user_id: 222 }, 'owner')).message, 'INTERACTION_TARGET_UNVERIFIED');
  assert.equal((await post('set_group_ban', { ...ban, group_id: 789 }, 'member-only')).message, 'INTERACTION_TARGET_UNVERIFIED');
  assert.equal((await post('set_group_admin', { group_id: 456, user_id: 123, enable: true }, 'admin-only')).message,
    'INTERACTION_TARGET_UNVERIFIED');
  assert.equal((await post('set_group_ban', ban, 'ban')).http, 200);
  const rename = { group_id: 456, group_name: 'Test only' };
  assert.equal((await post('set_group_name', rename, 'rename')).message, 'SEND_OUTCOME_UNKNOWN');
  assert.equal((await post('set_group_name', rename, 'rename')).message, 'SEND_OUTCOME_UNKNOWN');

  const time = Math.floor(Date.now() / 1000);
  const friend = { flag: 'fixture-friend-request', request_time: time - 1, user_id: 123, approve: true };
  assert.equal((await post('set_friend_add_request', friend)).message, 'INTERACTION_TARGET_UNVERIFIED');
  assert.equal((await post('set_friend_add_request', { ...friend, user_id: 999 })).message, 'SEND_SCOPE_DENIED');
  await emitRequest({ request_type: 'friend', flag: friend.flag, user_id: 123, time: friend.request_time });
  assert.equal((await post('set_friend_add_request', friend, 'first-client-key')).http, 200);
  assert.equal((await post('set_friend_add_request', { ...friend, approve: false }, 'should-conflict')).message,
    'REQUEST_KEY_CONFLICT');
  const subsequentFriend = { ...friend, request_time: time, approve: false };
  await emitRequest({ request_type: 'friend', flag: friend.flag, user_id: 123, time });
  assert.equal((await post('set_friend_add_request', subsequentFriend)).http, 200);
  assert.equal((await post('set_friend_add_request', { ...subsequentFriend, request_time: time + 1 })).message,
    'INTERACTION_TARGET_UNVERIFIED');
  const group = { flag: 'fixture-group-request', request_time: time, group_id: 456, sub_type: 'add', approve: false, reason: 'Test only' };
  await emitRequest({ request_type: 'group', flag: group.flag, group_id: 456, user_id: 123, sub_type: 'add', time });
  assert.equal((await post('set_group_add_request', { ...group, sub_type: 'invite' })).message, 'INTERACTION_TARGET_UNVERIFIED');
  assert.equal((await post('set_group_add_request', group)).http, 200);

  const expired = { flag: 'fixture-expired-request', request_time: time - 1801, user_id: 123, approve: true };
  await emitRequest({ request_type: 'friend', flag: expired.flag, user_id: 123, time: expired.request_time });
  assert.equal((await post('set_friend_add_request', expired)).message, 'INTERACTION_TARGET_UNVERIFIED');
  const stale = { flag: 'fixture-stale-request', request_time: time, user_id: 123, approve: true };
  await emitRequest({ request_type: 'friend', flag: stale.flag, user_id: 123, time });
  const currentReadGeneration = readClient.connectionGeneration;
  const currentWriteGeneration = writeClient.connectionGeneration;
  upstream.disconnect();
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline &&
         (events.getVerifiedGeneration() == null || events.getVerifiedGeneration() === currentReadGeneration ||
          writeClient.connectionGeneration == null || writeClient.connectionGeneration === currentWriteGeneration)) {
    await new Promise(resolve => setTimeout(resolve, 15));
  }
  assert.notEqual(events.getVerifiedGeneration(), currentReadGeneration);
  assert.notEqual(events.getVerifiedGeneration(), null);
  assert.notEqual(writeClient.connectionGeneration, currentWriteGeneration);
  assert.notEqual(writeClient.connectionGeneration, null);
  assert.equal((await post('set_friend_add_request', stale)).message, 'INTERACTION_TARGET_UNVERIFIED');

  await api.close();
  await sender.close();
  sender = createQqGatewaySender(options);
  api = await createApi();
  socket = new WebSocket(api.url.replace('http:', 'ws:') + '/api?access_token=' + token);
  await once(socket, 'open');
  const replay = waitForPacket(socket, packet => packet.echo === 'request-retry');
  socket.send(JSON.stringify({ action: 'set_friend_add_request', params: { ...friend, user_id: '123' },
    echo: 'request-retry', idempotency_key: 'second-client-key' }));
  assert.deepEqual(await replay, { status: 'ok', retcode: 0, data: null, echo: 'request-retry' });

  const ledger = new Outbox({ file, provider: 'snowluma', accountId, requireRunner: true });
  try {
    const digest = createHash('sha256').update(friend.flag).digest('hex');
    const record = ledger.get(`qq-request:snowluma:set_friend_add_request:${friend.request_time}:${digest}`);
    assert.equal(record.status, 'confirmed');
    assert.deepEqual(record.params, { approve: true, request_ref: digest, request_time: friend.request_time, user_id: 123 });
  } finally { ledger.close(); }
  assert.deepEqual(upstream.actions.filter(({ action }) => writes.has(action)).map(({ action, params }) => [action, params]), [
    ['delete_msg', { message_id: -70 }],
    ['delete_msg', { message_id: -71 }],
    ['set_group_ban', ban],
    ['set_group_name', rename],
    ['set_friend_add_request', { flag: friend.flag, approve: true }],
    ['set_friend_add_request', { flag: friend.flag, approve: false }],
    ['set_group_add_request', { flag: group.flag, sub_type: 'add', approve: false, reason: 'Test only' }]
  ]);
});

for (const provider of ['snowluma', 'neronet']) {
  test(`group notices and favorite emoji writes stay scoped and ledger-backed with ${provider}`, async t => {
    const emojiId = '9000_0_0_0_FAVORITE_0_0';
    const writes = new Set(['_send_group_notice', '_del_group_notice', 'send_custom_face', 'modify_custom_face', 'delete_custom_face']);
    const upstream = await oneBotGateway(t, { onAction({ action, params }, reply) {
      let data;
      if (action === 'get_group_member_info') {
        data = { group_id: params.group_id, user_id: 9000, role: params.group_id === 456 ? 'admin' : 'member' };
      } else if (action === '_get_group_notice') {
        data = [{ notice_id: 'our-notice', group_id: 456 }, { notice_id: 'different-group', group_id: 789 },
          { notice_id: 'duplicate' }, { notice_id: 'duplicate', group_id: 789 }];
      } else if (action === 'fetch_custom_face_detail') {
        data = [{ emoji_id: emojiId, resId: emojiId }, { emoji_id: 'unverified-id', resId: 'mismatched-id' },
          { emoji_id: 'ambiguous-id', resId: 'ambiguous-id' }, { emoji_id: 'different-id', resId: 'ambiguous-id' }];
      } else if (writes.has(action)) {
        if (action === '_send_group_notice') {
          data = params.content === 'Missing receipt' ? {} :
            (provider === 'neronet' ? { notice_id: 'published-notice' } : null);
        } else {
          data = action === 'send_custom_face' ? { message_id: -567 } : null;
        }
      } else {
        return false;
      }
      reply({ status: 'ok', retcode: 0, data });
      return true;
    } });
    const parent = fs.realpathSync.native(os.tmpdir());
    const directory = fs.mkdtempSync(path.join(parent, 'whale-qq-notices-'));
    const file = path.join(directory, 'sender.db');
    const control = new QqSendControl({ file, accountId });
    const connection = () => ({ url: upstream.url, accessToken: 'fixture-secret' });
    const readClient = new OneBotClient({ connection, expectedSelfId: accountId, reconnect: false });
    const writeClient = new OneBotClient({ connection, expectedSelfId: accountId, readOnly: false, reconnect: false });
    const events = createVerifiedQqEvents(readClient, accountId);
    const options = { client: writeClient, database: file, provider, accountId, allowedScopes: ['group:999'],
      allowGroupNotices: true, allowedGroupNoticeScopes: ['group:456', 'group:789'], allowFavoriteEmoji: true,
      allowedFavoriteEmojiScopes: provider === 'snowluma' ? ['favorites', 'group:456'] : ['favorites'] };
    const sender = createQqGatewaySender(options);
    let api;
    let socket;
    t.after(async () => {
      socket?.terminate();
      await api?.close();
      await sender.close();
      events.close(); readClient.stop(); writeClient.stop(); control.close();
      assert.match(path.relative(parent, fs.realpathSync.native(directory)), /^whale-qq-notices-[^/\\]+$/);
      fs.rmSync(directory, { recursive: true, force: true });
    });
    assert.throws(() => createQqGatewaySender({ ...options, allowedFavoriteEmojiScopes: [] }), TypeError);
    assert.throws(() => createQqGatewaySender({ ...options, allowedGroupNoticeScopes: ['private:456'] }), TypeError);
    if (provider === 'neronet') {
      assert.throws(() => createQqGatewaySender({ ...options, allowedFavoriteEmojiScopes: ['group:456'] }), TypeError);
    }
    await Promise.all([readClient.start(), writeClient.start()]);
    await events.verifyCurrentConnection();
    api = await startQqReadHttp({ client: readClient, accountId, accessToken: token, port: 0, events, sender, provider });
    const post = async (action, params, key, envelope = false) => {
      const response = await fetch(api.url + '/' + (envelope ? '' : action), { method: 'POST',
        headers: { ...httpHeaders, ...(key ? { 'idempotency-key': key } : {}) },
        body: JSON.stringify(envelope ? { action, params } : params) });
      return { http: response.status, ...await response.json() };
    };
    const publish = { group_id: 456, content: 'Text only\nwith a line break', pinned: 1 };
    assert.equal((await post('_send_group_notice', publish, 'publish')).message, 'RUNNER_INACTIVE');
    control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 });
    const getWrite = await fetch(api.url + '/_send_group_notice', { headers: httpHeaders });
    assert.equal(getWrite.status, 405);
    await getWrite.text();
    assert.equal((await post('_send_group_notice', publish)).message, 'INVALID_REQUEST_ID');
    assert.equal((await post('_send_group_notice', { ...publish, group_id: 999 }, 'chat-scope')).message, 'SEND_SCOPE_DENIED');
    assert.equal((await post('_send_group_notice', { ...publish, group_id: 789 }, 'role')).message, 'INTERACTION_TARGET_UNVERIFIED');
    assert.equal((await post('_send_group_notice', { ...publish, image: 'https://fixture.invalid/picture' }, 'image')).message,
      'INVALID_SEND_PARAMETERS');
    assert.equal((await post('_send_group_notice', { ...publish, pinned: true }, 'flag')).message, 'INVALID_SEND_PARAMETERS');
    assert.equal((await post('_send_group_notice', publish, 'publish', true)).http, 200);
    for (const notice_id of ['missing', 'different-group', 'duplicate']) {
      assert.equal((await post('_del_group_notice', { group_id: 456, notice_id }, 'del-' + notice_id)).message,
        'INTERACTION_TARGET_UNVERIFIED');
    }
    const deletion = await post('_del_group_notice', { group_id: 456, notice_id: 'our-notice' }, 'delete-notice');
    assert.deepEqual(deletion, { http: 200, status: 'ok', retcode: 0, data: null },
      JSON.stringify(upstream.actions.slice(-5).map(({ action, params }) => [action, params])));

    socket = new WebSocket(api.url.replace('http:', 'ws:') + '/api?access_token=' + token);
    await once(socket, 'open');
    const replay = waitForPacket(socket, packet => packet.echo === 'notice-retry');
    socket.send(JSON.stringify({ action: '_send_group_notice', params: { ...publish, group_id: '456', send_to_new_members: false },
      echo: 'notice-retry', idempotency_key: 'publish' }));
    assert.deepEqual(await replay, { status: 'ok', retcode: 0, data: null, echo: 'notice-retry' });

    for (const emoji_id of ['unverified-id', 'ambiguous-id', 'does-not-exist']) {
      assert.equal((await post('modify_custom_face', { emoji_id, desc: '' }, 'verify-' + emoji_id)).message,
        'INTERACTION_TARGET_UNVERIFIED');
    }
    const edit = { emoji_id: emojiId, desc: 'Favorite' };
    assert.equal((await post('modify_custom_face', { ...edit, desc: 'x'.repeat(201) }, 'long-desc')).message, 'INVALID_SEND_PARAMETERS');
    assert.equal((await post('modify_custom_face', edit, 'edit-favorite')).http, 200);
    const send = { emoji_id: emojiId, group_id: 456 };
    if (provider === 'snowluma') {
      assert.equal((await post('send_custom_face', { ...send, group_id: 999 }, 'wrong-emoji-scope')).message, 'SEND_SCOPE_DENIED');
      assert.equal((await post('send_custom_face', { ...send, emoji_id: 'a'.repeat(32) }, 'digest-not-id')).message, 'INVALID_SEND_PARAMETERS');
      assert.deepEqual((await post('send_custom_face', send, 'send-favorite')).data, { message_id: -567 });
      assert.deepEqual((await post('send_custom_face', send, 'send-favorite')).data, { message_id: -567 });
      assert.equal((await post('delete_custom_face', { emoji_id: emojiId }, 'delete-favorite')).http, 200);
    } else {
      assert.equal((await post('send_custom_face', send, 'send-favorite')).http, 404);
      assert.equal((await post('delete_custom_face', { emoji_id: emojiId }, 'delete-favorite')).http, 404);
    }
    const missingReceipt = { ...publish, content: 'Missing receipt' };
    assert.equal((await post('_send_group_notice', missingReceipt, 'malformed-receipt')).message, 'SEND_OUTCOME_UNKNOWN');
    assert.equal((await post('_send_group_notice', missingReceipt, 'malformed-receipt')).message, 'SEND_OUTCOME_UNKNOWN');
    const wirePublish = { ...publish, send_to_new_members: false, is_show_edit_card: 1, tip_window_type: 1, confirm_required: 1 };
    assert.deepEqual(upstream.actions.filter(({ action }) => writes.has(action)).map(({ action, params }) => [action, params]), [
      ['_send_group_notice', wirePublish],
      ['_del_group_notice', { group_id: 456, notice_id: 'our-notice' }],
      ['modify_custom_face', edit],
      ...(provider === 'snowluma' ? [['send_custom_face', send], ['delete_custom_face', { emoji_id: emojiId }]] : []),
      ['_send_group_notice', { ...wirePublish, content: 'Missing receipt' }]
    ]);
  });
}

test('gateway command starts dashboard, signed reporting, reverse WS and scoped inbox together', { timeout: 15000 }, async t => {
  const upstream = await oneBotGateway(t);
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'whale-qq-gateway-cli-'));
  const reverse = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  const secret = 'fixture-report-signing-secret';
  const reverseToken = 'fixture-reverse-token';
  let observed;
  const received = new Promise(resolve => { observed = resolve; });
  const receiver = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    res.writeHead(204).end();
    if (JSON.parse(body).post_type === 'message') observed({ body, headers: req.headers });
  });
  let child;
  t.after(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    for (const socket of reverse.clients) socket.terminate();
    await new Promise(resolve => reverse.close(resolve));
    await new Promise(resolve => { receiver.close(resolve); receiver.closeAllConnections(); });
    assert.match(path.relative(parent, fs.realpathSync.native(directory)), /^whale-qq-gateway-cli-[^/\\]+$/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await once(reverse, 'listening');
  await new Promise(resolve => receiver.listen(0, '127.0.0.1', resolve));
  const connect = once(reverse, 'connection', { signal: AbortSignal.timeout(7000) });
  child = spawn(process.execPath, [fileURLToPath(new URL('../scripts/start-qq-read-http.mjs', import.meta.url))], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WHALE_ONEBOT_WS_URL: upstream.url,
      WHALE_ONEBOT_WS_TOKEN: 'fixture-secret', WHALE_ONEBOT_SELF_ID: accountId, WHALE_ONEBOT_PROVIDER: 'fixture',
      WHALE_QQ_HTTP_TOKEN: token, WHALE_QQ_HTTP_PORT: '0',
      WHALE_QQ_REVERSE_WS_URL: `ws://127.0.0.1:${reverse.address().port}/receiver`, WHALE_QQ_REVERSE_WS_TOKEN: reverseToken,
      WHALE_QQ_REPORT_HTTP_URL: `http://127.0.0.1:${receiver.address().port}/events`, WHALE_QQ_REPORT_HTTP_SECRET: secret,
      WHALE_QQ_INBOX_DB: path.join(directory, 'inbox.db'), WHALE_QQ_INBOX_SCOPES: 'private:123' }
  });
  child.stderr.resume();
  const output = createInterface({ input: child.stdout });
  const [line] = await once(output, 'line', { signal: AbortSignal.timeout(7000) });
  const ready = JSON.parse(line);
  assert.equal(ready.status, 'ready');
  assert.equal(ready.sendingConfigured, false);
  assert.equal(ready.inboxConfigured, true);
  assert.equal(ready.reverseWebSocketConfigured, true);
  assert.equal(ready.httpEventReportConfigured, true);
  const [reverseSocket, request] = await connect;
  assert.equal(request.headers.authorization, `Bearer ${reverseToken}`);
  assert.equal(request.headers['x-client-role'], 'Universal');
  const event = waitForPacket(reverseSocket, packet => packet.post_type === 'message');
  upstream.broadcast({ post_type: 'message', message_type: 'private', self_id: 9000,
    user_id: 123, message_id: -55, time: 1795600000, message: 'fixture delivery' });
  assert.equal((await event).message_id, -55);
  const report = await received;
  assert.equal(JSON.parse(report.body).message_id, -55);
  assert.equal(report.headers['x-signature'], 'sha1=' + createHmac('sha1', secret).update(report.body).digest('hex'));
  const res = await fetch(ready.url + '/healthz', { headers: httpHeaders });
  const health = (await res.json()).data;
  assert.equal(health.upstreamVerified, true);
  assert.equal(health.integrations.verification.status, 'verified');
  assert.equal(health.integrations.verification.counts.attempts, 1);
  assert.equal(health.integrations.inbox.counts.inserted, 1);
  assert.doesNotMatch(JSON.stringify(health), /fixture delivery|fixture-report-signing-secret|fixture-reverse-token/);
});
