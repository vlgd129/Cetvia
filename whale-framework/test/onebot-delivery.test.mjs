import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { isOneBotSendAction, normalizeOneBotSend, oneBotDelivery } from '../src/channels/onebot-delivery.mjs';
import { Inbox } from '../src/storage/inbox.mjs';
import { Outbox } from '../src/storage/outbox.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

test('the inbox and outbox share a local SQLite file and resolve real loopback send acknowledgements', async t => {
  const gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (packet.action !== 'send_private_msg') return false;
    if (packet.params.message === 'acknowledged') respond({ status: 'ok', retcode: 0, data: { message_id: '-9007199254740993' } });
    if (packet.params.message === 'gateway-error') respond({ status: 'failed', retcode: 1 });
    return true;
  } });
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId: '9000', readOnly: false, reconnect: false });
  const parent = fs.realpathSync.native(os.tmpdir());
  const directory = fs.mkdtempSync(path.join(parent, 'whale-delivery-'));
  const config = { file: path.join(directory, 'test.db'), provider: 'fixture', accountId: '9000' };
  const inbox = new Inbox(config);
  const outbox = new Outbox(config);
  t.after(() => {
    client.stop(); inbox.close(); outbox.close();
    assert.match(path.relative(parent, fs.realpathSync.native(directory)), /^whale-delivery-[^/\\]+$/);
    fs.rmSync(directory, { recursive: true, force: true });
  });
  await client.start();
  const sender = outbox.claimSender({ owner: 'test-runner' });
  const transport = oneBotDelivery(client, { timeoutMs: 200 });
  const send = (message) => {
    outbox.enqueue({ key: message, action: 'send_private_msg', params: { user_id: 123, message } });
    return outbox.dispatch(sender, message, transport);
  };
  const result = await send('acknowledged');
  assert.equal(result.status, 'confirmed');
  assert.equal(result.messageId, '-9007199254740993');
  const gatewayError = await send('gateway-error');
  assert.equal(gatewayError.status, 'unknown');
  assert.equal(gatewayError.code, 'GATEWAY_REJECTION_UNVERIFIED');
  assert.equal((await send('gateway-error')).status, 'unknown');
  const uncertain = await send('no-reply');
  assert.equal(uncertain.status, 'unknown');
  assert.equal(uncertain.code, 'REQUEST_TIMEOUT');
  assert.equal((await send('no-reply')).status, 'unknown');
  assert.equal((await send('acknowledged')).messageId, result.messageId);

  const persisted = new Promise((resolve, reject) => client.on('message', event => {
    try { resolve(inbox.record(event)); } catch (error) { reject(error); }
  }));
  gateway.broadcast({ self_id: 9000, user_id: 9000, target_id: 123, post_type: 'message_sent',
    message_type: 'private', message_id: result.messageId, message: 'acknowledged' });
  assert.equal((await persisted).status, 'inserted');
  assert.equal(inbox.read()[0].messageId, result.messageId);
  assert.deepEqual(gateway.actions.map(x => x.action), Array.from({ length: 3 }, () => ['get_login_info', 'send_private_msg']).flat());
  outbox.releaseSender(sender);
});

test('an account mismatch at the gateway prevents delivery before a send request reaches the wire', async t => {
  const gateway = await oneBotGateway(t);
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId: '9001', readOnly: false, reconnect: false });
  t.after(() => client.stop());
  const outbox = new Outbox({ file: ':memory:', provider: 'fixture', accountId: '9001' });
  t.after(() => outbox.close());
  await client.start();
  const sender = outbox.claimSender({ owner: 'test-runner' });
  outbox.enqueue({ key: 'fixture', action: 'send_private_msg', params: { user_id: 123, message: 'would go to wrong account' } });
  const result = await outbox.dispatch(sender, 'fixture', oneBotDelivery(client));
  assert.equal(result.status, 'rejected');
  assert.ok(['ACCOUNT_MISMATCH', 'NOT_CONNECTED'].includes(result.code));
  assert.ok(gateway.actions.every(x => x.action !== 'send_private_msg'));
  outbox.releaseSender(sender);
});

test('the ledger and actual WebSocket use canonical sends, inline media and merged-forward nodes', async t => {
  const gateway = await oneBotGateway(t, { onAction(packet, respond) {
    if (!isOneBotSendAction(packet.action)) return false;
    const data = packet.params.group_id === 789 ? { forward_id: 'fixture-resource' } : { message_id: '-101' };
    respond({ status: 'ok', retcode: 0, data });
    return true;
  } });
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId: '9000', readOnly: false, reconnect: false });
  const outbox = new Outbox({ file: ':memory:', provider: 'fixture', accountId: '9000' });
  t.after(() => { client.stop(); outbox.close(); });
  await client.start();
  const sender = outbox.claimSender({ owner: 'test-runner' });
  const transport = oneBotDelivery(client, { timeoutMs: 1000 });

  const file = 'base64://ZmFrZQ==';
  const text = { type: 'text', data: { text: 'fixture [CQ:image,file=untrusted]' } };
  const reply = { type: 'reply', data: { id: '-9007199254740993' } };
  const image = { type: 'image', data: { file } };
  const mention = { type: 'at', data: { qq: '123' } };
  const face = { type: 'face', data: { id: 0 } };
  const alias = outbox.enqueue({
    key: 'alias', action: 'send_msg',
    params: { message_type: 'group', group_id: '456', message: [reply, mention, text, image, face] }
  });
  assert.equal(alias.action, 'send_group_msg');
  assert.equal(outbox.enqueue({
    key: 'alias', action: 'send_group_msg', params: { group_id: '456', message: [reply, mention, text, image, face] }
  }).key, alias.key);
  assert.equal((await outbox.dispatch(sender, alias.key, transport)).messageId, '-101');

  const voice = { type: 'record', data: { file } };
  const video = { type: 'video', data: { file } };
  const document = { type: 'file', data: { file, name: '小鲸记录.txt' } };
  const nodes = [
    { type: 'node', data: { id: '-9007199254740993' } },
    { type: 'node', data: { uin: '123', name: 'fixture author', content: [text, image] } },
    { type: 'node', data: { user_id: 456, nickname: 'fixture second author', content: 'fixture plain' } }
  ];
  const actions = [
    ['send_private_msg', { user_id: '9007199254740993', message: [voice] }],
    ['send_group_msg', { group_id: 456, message: [video] }],
    ['send_private_msg', { user_id: 123, message: [document] }],
    ['send_private_forward_msg', { user_id: 123, messages: nodes }],
    ['send_group_forward_msg', { group_id: 456, messages: nodes }],
    ['send_group_forward_msg', { group_id: 789, messages: nodes }]
  ];
  for (const [index, [action, params]] of actions.entries()) {
    const key = 'expanded-' + index;
    const input = index === 3 ? { user_id: params.user_id, message: params.messages } : params;
    outbox.enqueue({ key, action, params: input });
    const result = await outbox.dispatch(sender, key, transport);
    assert.equal(result.status, index === 5 ? 'unknown' : 'confirmed');
    if (index === 5) assert.equal(result.code, 'INVALID_CONFIRMATION');
    assert.deepEqual(await outbox.dispatch(sender, key, () => assert.fail('must not send again')), result);
  }
  assert.deepEqual(gateway.actions.filter(packet => packet.action !== 'get_login_info')
    .map(({ action, params }) => [action, params]), [
    ['send_group_msg', { group_id: '456', message: [reply, mention, text, image, face] }], ...actions
  ]);
  outbox.releaseSender(sender);
});

test('standard sender rejects arbitrary media sources, executable CQ strings and malformed IDs before transport', () => {
  const remoteUrl = 'https://example.invalid/test';
  for (const source of [remoteUrl, 'file:///fixture', '..\\fixture', '\\\\host\\fixture', 'data:text/plain;base64,aaaa',
    'base64://', 'base64://abcd!', 'base64://abcd=']) {
    assert.throws(() => normalizeOneBotSend('send_private_msg', {
      user_id: 123, message: [{ type: 'image', data: { file: source } }]
    }), { code: 'INVALID_SEND_PARAMS' });
  }
  const cq = '[CQ:image,file=file:///fixture]';
  assert.throws(() => normalizeOneBotSend('send_private_msg', { user_id: 123, message: cq }), { code: 'INVALID_SEND_PARAMS' });
  assert.deepEqual(normalizeOneBotSend('send_private_msg', { user_id: 123, message: cq, auto_escape: true }).params, {
    user_id: 123, message: [{ type: 'text', data: { text: cq } }], auto_escape: true
  });
  assert.throws(() => normalizeOneBotSend('send_group_forward_msg', {
    group_id: 456, messages: [{ type: 'node', data: { uin: '123', name: 'fixture', content: cq } }]
  }), { code: 'INVALID_SEND_PARAMS' });
  assert.throws(() => normalizeOneBotSend('send_private_msg', {
    user_id: 123, message: [{ type: 'file', data: { file: 'base64://AAAA', name: '..\\test.txt' } }]
  }), { code: 'INVALID_SEND_PARAMS' });
  assert.throws(() => normalizeOneBotSend('send_msg', { group_id: 456, user_id: 123, message: 'fixture' }),
    { code: 'INVALID_SEND_PARAMS' });
  assert.throws(() => normalizeOneBotSend('send_group_msg', {
    group_id: 456, message: [{ type: 'reply', data: { id: 9007199254740992 } }]
  }), { code: 'INVALID_SEND_PARAMS' });
  assert.throws(() => normalizeOneBotSend('send_group_msg', {
    group_id: 456, message: [{ type: 'video', data: { file: 'base64://AAAA', url: remoteUrl } }]
  }), { code: 'INVALID_SEND_PARAMS' });
  assert.throws(() => normalizeOneBotSend('send_private_msg', { user_id: 123, message: 'a'.repeat(4 * 1024 * 1024) }),
    { code: 'REQUEST_TOO_LARGE' });
  assert.equal(isOneBotSendAction('upload_private_file'), false);
  assert.throws(() => normalizeOneBotSend('send_packet', {}), { code: 'INVALID_SEND_ACTION' });
  for (const qq of ['all', '0', '9007199254740993', '123\n']) {
    assert.throws(() => normalizeOneBotSend('send_group_msg', {
      group_id: 456, message: [{ type: 'at', data: { qq } }]
    }), { code: 'INVALID_SEND_PARAMS' });
  }
  assert.throws(() => normalizeOneBotSend('send_private_msg', {
    user_id: 123, message: [{ type: 'at', data: { qq: 789 } }]
  }), { code: 'INVALID_SEND_PARAMS' });
  assert.throws(() => normalizeOneBotSend('send_group_msg', {
    group_id: 456, message: [{ type: 'face', data: { id: -1 } }]
  }), { code: 'INVALID_SEND_PARAMS' });
});
