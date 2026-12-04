import test from 'node:test';
import assert from 'node:assert/strict';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

test('Node native WebSocket authenticates, exchanges OneBot replies and receives real wire events', async t => {
  const gateway = await oneBotGateway(t);
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }), expectedSelfId: '9000', reconnect: false });
  t.after(() => client.stop());
  const events = []; client.on('event', event => events.push(event));
  await client.start();
  assert.deepEqual(await client.call('get_login_info'), { user_id: 9000, nickname: 'fixture' });
  assert.deepEqual(await client.call('get_status'), { online: true, good: true });
  const packet = { post_type: 'message', message_type: 'group', self_id: 9000, group_id: 456, user_id: 123,
    message_id: '-9007199254740993', message: [{ type: 'text', data: { text: '真实套接字上的模拟消息'.repeat(30) } }] };
  const delivered = new Promise(resolve => { const off = client.on('message', value => { off(); resolve(value); }); });
  gateway.broadcast(packet); assert.deepEqual(await delivered, packet);
  await assert.rejects(client.call('send_group_msg', {}), e => e.code === 'READ_ONLY');
  assert.deepEqual(gateway.actions.map(a => a.action), ['get_login_info', 'get_status']);
  assert.deepEqual(gateway.upgrades, [{ tokenMatched: true }]);
  assert.ok(events.some(e => e.meta_event_type === 'lifecycle'));
  assert.equal(client.health().good, true);
});

test('native WebSocket handshake rejection is sanitized and never exposes credentials', async t => {
  const gateway = await oneBotGateway(t);
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-private-wrong-secret' }), reconnect: false });
  t.after(() => client.stop());
  await assert.rejects(client.start(), e => e.code === 'SOCKET_ERROR' && !e.message.includes('secret') && !e.message.includes('access_token'));
  assert.equal(client.health().connected, false);
});

test('the expected application is verified before traffic and again after upstream reconnect', { timeout: 5000 }, async t => {
  let releaseVersion;
  const versionRequested = new Promise(resolve => { releaseVersion = resolve; });
  let first = true;
  const gateway = await oneBotGateway(t, {
    onAction(packet, reply) {
      if (packet.action !== 'get_version_info') return false;
      if (first) {
        first = false;
        releaseVersion(() => reply({ status: 'ok', retcode: 0, data: { app_name: 'NeroNet', protocol_version: 'v11' } }));
      } else reply({ status: 'ok', retcode: 0, data: { app_name: 'SnowLuma', protocol_version: 11 } });
      return true;
    }
  });
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedSelfId: '9000', expectedApplication: 'neronet', readOnly: false, retryMinMs: 10 });
  t.after(() => client.stop());
  const events = [];
  client.on('event', event => events.push(event));
  const started = client.start();
  const release = await versionRequested;
  assert.equal(client.connectionGeneration, null);
  const packet = { post_type: 'message', message_type: 'private', self_id: 9000, user_id: 123, message_id: 1, message: 'fixture' };
  gateway.broadcast(packet);
  await assert.rejects(client.call('send_private_msg', { user_id: 123 }), e => e.code === 'NOT_CONNECTED');
  release();
  await started;
  assert.deepEqual(events, []);
  const delivered = new Promise(resolve => { const off = client.on('message', value => { off(); resolve(value); }); });
  gateway.broadcast(packet);
  assert.deepEqual(await delivered, packet);
  const failed = new Promise(resolve => client.on('close', event => {
    if (event.code === 'APPLICATION_MISMATCH') resolve(event);
  }));
  gateway.disconnect();
  assert.deepEqual(await failed, { code: 'APPLICATION_MISMATCH' });
  assert.equal(client.connectionGeneration, null);
  await assert.rejects(client.call('send_private_msg', { user_id: 123 }), e => e.code === 'NOT_CONNECTED');
  assert.deepEqual(gateway.actions.map(packet => packet.action), ['get_version_info', 'get_version_info']);
});

test('unverifiable provider metadata is rejected before connecting', async t => {
  const gateway = await oneBotGateway(t, { onAction(packet, reply) {
    if (packet.action !== 'get_version_info') return false;
    reply({ status: 'ok', retcode: 0, data: { app_name: 'NeroNet', protocol_version: 12 } });
    return true;
  } });
  const client = new OneBotClient({ connection: () => ({ url: gateway.url, accessToken: 'fixture-secret' }),
    expectedApplication: 'NeroNet', reconnect: false });
  t.after(() => client.stop());
  await assert.rejects(client.start(), e => e.code === 'APPLICATION_UNVERIFIED');
  assert.equal(client.isConnected, false);
});
