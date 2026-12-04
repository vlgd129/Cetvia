import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { WebSocketServer } from 'ws';
import { Outbox } from '../src/storage/outbox.mjs';
import { QqSendControl } from '../src/storage/qq-send-control.mjs';

const accountId = '9000';
const token = 'fixture-gateway-token';
const headers = { authorization: 'Bearer ' + token };
const cli = fileURLToPath(new URL('../scripts/start-qq-read-http.mjs', import.meta.url));
const attemptWait = 5000;

async function waitFor(check, predicate) {
  const deadline = Date.now() + attemptWait;
  do {
    const result = await check();
    if (predicate(result)) return result;
    await delay(20);
  } while (Date.now() < deadline);
  assert.fail('Fixture did not reach the expected state');
}

async function upstream(t) {
  const server = createServer((_request, response) => response.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true });
  const actions = [];
  const rawSockets = new Set();
  const connections = [];
  let mode = 'offline';
  let app = 'fixture';
  let loginId = accountId;
  let holdLogin = false;
  let holdSend = false;
  const loginReplies = [];

  server.on('connection', socket => {
    rawSockets.add(socket);
    socket.once('close', () => rawSockets.delete(socket));
  });
  server.on('upgrade', (request, socket, head) => {
    if (mode === 'offline') {
      socket.end('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, connection => {
      connections.push(connection);
      connection.on('error', () => {});
      connection.on('message', raw => {
        const { action, params, echo } = JSON.parse(raw);
        actions.push({ action, params, connection: connections.indexOf(connection) });
        const reply = data => {
          if (sockets.clients.has(connection)) connection.send(JSON.stringify({ status: 'ok', retcode: 0, data, echo }));
        };
        if (action === 'get_version_info') reply({ app_name: app, protocol_version: '11' });
        if (action === 'get_login_info') {
          if (holdLogin) loginReplies.push(() => reply({ user_id: loginId }));
          else reply({ user_id: loginId });
        }
        if (action === 'get_friend_list') reply([]);
        if (action === 'send_private_msg' && !holdSend) reply({ message_id: -42 });
      });
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    for (const connection of sockets.clients) connection.terminate();
    for (const socket of rawSockets) socket.destroy();
    await new Promise(resolve => sockets.close(resolve));
    await new Promise(resolve => server.close(resolve));
  });
  return {
    url: 'ws://127.0.0.1:' + server.address().port + '/onebot',
    actions, connections,
    online({ application = 'fixture', account = accountId, pauseLogin = false, pauseSend = false } = {}) {
      mode = 'online';
      app = application;
      loginId = account;
      holdLogin = pauseLogin;
      holdSend = pauseSend;
    },
    releaseLogin() {
      holdLogin = false;
      for (const reply of loginReplies.splice(0)) reply();
    },
    disconnect() {
      mode = 'offline';
      loginReplies.length = 0;
      for (const connection of sockets.clients) connection.terminate();
    }
  };
}

async function launchGateway(t, wsUrl, database) {
  const env = Object.fromEntries(Object.entries(process.env)
    .filter(([key]) => !/^(WHALE_|NODE_OPTIONS$|NODE_PATH$|NODE_V8_COVERAGE$|NODE_COMPILE_CACHE$)/i.test(key)));
  const args = database ? [cli, '--send'] : [cli];
  const child = spawn(process.execPath, args, {
    windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...env, WHALE_ONEBOT_WS_URL: wsUrl, WHALE_ONEBOT_WS_TOKEN: 'fixture-upstream-token',
      WHALE_ONEBOT_SELF_ID: accountId, WHALE_ONEBOT_PROVIDER: 'fixture', WHALE_ONEBOT_EXPECT_APP: 'fixture',
      WHALE_QQ_HTTP_TOKEN: token, WHALE_QQ_HTTP_PORT: '0',
      ...(database ? { WHALE_QQ_SEND_DB: database, WHALE_QQ_SEND_SCOPES: 'private:123' } : {}) }
  });
  const exited = new Promise(resolve => child.once('close', resolve));
  child.stderr.resume();
  async function close() {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await exited;
  }
  t.after(close);
  const output = createInterface({ input: child.stdout });
  const firstLine = once(output, 'line', { signal: AbortSignal.timeout(attemptWait) }).then(([line]) => JSON.parse(line));
  const announcement = await Promise.race([firstLine, exited.then(code => assert.fail('Gateway exited with code ' + code))]);
  assert.match(announcement.url, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);

  async function call(route, options = {}) {
    const response = await fetch(announcement.url + route, { ...options, headers: { ...headers, ...options.headers },
      signal: AbortSignal.timeout(1500) });
    return { status: response.status, body: await response.json() };
  }

  return {
    announcement, call, close,
    health: async () => (await call('/healthz')).body.data,
    send: key => call('/send_private_msg', { method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key },
      body: JSON.stringify({ user_id: 123, message: 'fixture message' }) })
  };
}

test('offline gateway keeps diagnostics online and verifies each recovered connection before allowing sends', { timeout: 15000 }, async t => {
  const temp = realpathSync.native(os.tmpdir());
  const directory = mkdtempSync(path.join(temp, 'whale-qq-recovery-'));
  const database = path.join(directory, 'sender.db');
  const control = new QqSendControl({ file: database, accountId });
  control.switchRunner({ runner: 'new', expectedRunner: 'snowluma', expectedGeneration: 1 });
  let gateway, outbox;
  t.after(async () => {
    await gateway?.close();
    outbox?.close();
    control.close();
    assert.match(path.relative(temp, realpathSync.native(directory)), /^whale-qq-recovery-[^/\\]+$/);
    rmSync(directory, { recursive: true, force: true });
  });
  const simulated = await upstream(t);
  gateway = await launchGateway(t, simulated.url, database);
  outbox = new Outbox({ file: database, accountId, provider: 'fixture', requireRunner: true });
  assert.equal(gateway.announcement.status, 'listening');
  assert.equal(gateway.announcement.upstreamVerified, false);
  assert.equal(gateway.announcement.sendUpstreamVerified, false);
  assert.equal((await gateway.call('/healthz')).status, 200);
  assert.equal((await gateway.health()).upstreamConnected, false);
  assert.equal((await gateway.call('/get_friend_list')).status, 503);
  assert.equal((await gateway.send('after-recovery')).status, 503);
  assert.equal(outbox.get('gateway:after-recovery'), null);

  simulated.online({ pauseLogin: true, pauseSend: true });
  await waitFor(() => simulated.actions.filter(item => item.action === 'get_login_info'), items => items.length === 2);
  const health = await gateway.health();
  assert.equal(health.upstreamConnected, true);
  assert.equal(health.upstreamVerified, false);
  assert.equal(health.integrations.sendVerification.status, 'verifying');
  assert.equal((await gateway.send('after-recovery')).body.message, 'UPSTREAM_UNAVAILABLE');
  assert.deepEqual(simulated.actions.map(item => item.action).sort(), [
    'get_login_info', 'get_login_info', 'get_version_info', 'get_version_info'
  ]);
  simulated.releaseLogin();
  await waitFor(gateway.health, state => state.upstreamVerified && state.integrations.sendVerification.status === 'verified');
  assert.deepEqual((await gateway.call('/get_friend_list')).body.data, []);
  const interrupted = gateway.send('after-recovery');
  await waitFor(() => simulated.actions.filter(item => item.action === 'send_private_msg'), items => items.length === 1);
  simulated.disconnect();
  assert.equal((await interrupted).body.message, 'SEND_OUTCOME_UNKNOWN');
  assert.equal((await gateway.health()).upstreamVerified, false);
  assert.equal(control.state().newOutbox.unknown, 1);

  simulated.online();
  const recovered = await waitFor(gateway.health, state =>
    state.upstreamVerified && state.integrations.sendVerification.status === 'verified');
  assert.ok(recovered.integrations.verification.reconnects >= 2);
  assert.equal((await gateway.send('after-recovery')).body.message, 'SEND_OUTCOME_UNKNOWN');
  assert.deepEqual((await gateway.send('new-after-recovery')).body.data, { message_id: -42 });
  assert.equal(simulated.actions.filter(item => item.action === 'send_private_msg').length, 2);
  for (const index of simulated.connections.keys()) {
    assert.deepEqual(simulated.actions.filter(item => item.connection === index).slice(0, 2).map(item => item.action),
      ['get_version_info', 'get_login_info']);
  }
});

test('identity mismatches keep diagnostics available and block traffic', { timeout: 15000 }, async t => {
  for (const [options, expected, actions] of [
    [{ application: 'different' }, 'application-mismatch', ['get_version_info']],
    [{ account: '9001' }, 'account-mismatch', ['get_version_info', 'get_login_info']]
  ]) {
    await t.test(expected, async inner => {
      const simulated = await upstream(inner);
      simulated.online(options);
      const gateway = await launchGateway(inner, simulated.url);
      assert.equal(gateway.announcement.status, 'listening');
      const state = await waitFor(gateway.health, state => state.integrations.verification.status === expected);
      assert.equal(state.upstreamVerified, false);
      assert.equal(state.integrations.verification.stopped, true);
      assert.equal((await gateway.call('/get_friend_list')).status, 503);
      assert.deepEqual(simulated.actions.map(item => item.action), actions);
    });
  }
});

