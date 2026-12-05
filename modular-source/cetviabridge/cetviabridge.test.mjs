import assert from 'node:assert/strict';
import { execPath } from 'node:process';
import { createHash } from 'node:crypto';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { startCetviaBridge } from './cetviabridge.mjs';

const connection = '/api/panel/conn';
const token = 'mock-cetvia-console-token';
const oneBotToken = 'mock-onebot-token';
const launchToken = 'mock-dsh-launch-token';
const dshOrigin = 'http://127.0.0.1:31892';
const fixtureRoot = fileURLToPath(new URL('../', import.meta.url));
const accountId = '713911';
const blank = {
  port: 3100, ownerQQ: '', whitelist: [], consoleToken: '',
  dsh: { baseUrl: '' },
  oneBot: { httpOrigin: 'http://127.0.0.1:3000', wsUrl: 'ws://127.0.0.1:3001', accessToken: '' },
};

const address = (bridge, route) => 'http://127.0.0.1:' + bridge.port + route;
const fetchLocal = (url, options = {}) => fetch(url, { ...options, signal: AbortSignal.timeout(2000) });
const getHealth = bridge => fetchLocal(address(bridge, '/health')).then(response => response.json());
const redisplay = value => JSON.stringify(value);

async function fixture(t, options) {
  const bridge = await startCetviaBridge({ ...options, listenPort: 0 });
  t.after(() => bridge.close());
  return bridge;
}

async function scratch(t) {
  const parent = await realpath(fixtureRoot);
  const cwd = await mkdtemp(path.join(parent, '.bridge-check-'));
  t.after(async () => {
    const target = await realpath(cwd);
    assert.match(path.relative(parent, target), /^\.bridge-check-[^\\/]+$/);
    await rm(target, { recursive: true, force: true });
  });
  return cwd;
}

async function waitStatus(bridge, predicate) {
  const stop = AbortSignal.timeout(2000);
  while (!stop.aborted) {
    const status = await getHealth(bridge);
    if (predicate(status)) return status;
    await delay(20);
  }
  assert.fail('Expected bridge status did not arrive in time');
}

test('blank bridge binds loopback, reports offline, and needs no outside services', async t => {
  const bridge = await fixture(t, {
    config: blank,
    fetchImpl: () => assert.fail('blank config must not contact outside endpoints'),
    loadDsh: () => assert.fail('blank config must not load DSH adapter'),
  });
  const health = await fetchLocal(address(bridge, '/health'));
  assert.equal(health.status, 200);
  assert.equal(health.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await health.json(), {
    service: 'cetviabridge', ready: true, configured: false, messagingAvailable: false,
    toolsReady: false, sendingEnabled: false, selfHeal: true,
    dshReady: false, dshStatus: 'not-configured', oneBotReady: false, oneBotStatus: 'not-configured',
  });
  const result = await fetchLocal(address(bridge, connection), { headers: { 'x-console-token': token } });
  assert.equal(result.status, 401);
  assert.equal((await fetchLocal(address(bridge, '/api/console/notify-ai'), { method: 'POST' })).status, 404);
  assert.equal((await fetchLocal(address(bridge, '/health'), { headers: { origin: 'https://other.test' } })).status, 403);
  assert.equal((await fetchLocal(address(bridge, '/health?x=1'))).status, 404);
});

test('valid owner and authenticated DSH readiness are reported from only approved read interfaces', async t => {
  const cwd = await scratch(t);
  const local = path.join(cwd, 'local');
  await mkdir(local);
  await writeFile(path.join(local, 'dsh-url.txt'), dshOrigin + '/?token=' + launchToken + '\n');
  const calls = [];
  const bridge = await fixture(t, {
    packageRoot: cwd,
    config: {
      ...blank, ownerQQ: accountId, consoleToken: token,
      dsh: { baseUrl: dshOrigin }, oneBot: { ...blank.oneBot, accessToken: oneBotToken },
    },
    fetchImpl(url, init) {
      calls.push([url, init.method, init.headers.authorization]);
      assert.equal(url, 'http://127.0.0.1:3000/get_login_info');
      assert.equal(init.redirect, 'error');
      return Response.json({ status: 'ok', retcode: 0, data: { user_id: Number(accountId), nickname: 'private-nick' } });
    },
    loadDsh: async () => ({
      presetId: 'approved-preset',
      createDshClient(arguments_) {
        assert.equal(arguments_.origin, dshOrigin);
        assert.equal(arguments_.launchToken, launchToken);
        return {
          async health() { calls.push('dsh-health'); },
          async accountStatus() { calls.push('dsh-account'); return { status: 'credential-stored' }; },
        };
      },
    }),
  });
  const verified = await waitStatus(bridge, body => body.dshReady && body.oneBotReady);
  assert.equal(verified.configured, true);
  assert.equal(verified.messagingAvailable, false);
  assert.deepEqual(calls, [
    ['http://127.0.0.1:3000/get_login_info', 'GET', 'Bearer ' + oneBotToken],
    'dsh-health', 'dsh-account',
  ]);
  assert.doesNotMatch(redisplay(verified), /mock|713911|private-nick/);
  const denied = await fetchLocal(address(bridge, connection), { headers: { 'x-console-token': 'incorrect-console-token' } });
  assert.equal(denied.status, 401);
  const allowed = await fetchLocal(address(bridge, connection), { headers: { 'x-console-token': token } });
  assert.equal(allowed.status, 200);
  const data = await allowed.json();
  assert.deepEqual(data.snowluma, { connected: true });
  assert.doesNotMatch(redisplay(data), /mock|713911|private-nick/);
});

test('a managed bridge with QQ disabled skips OneBot, excludes QQ actions, and serves local tools', async t => {
  let probes = 0;
  const config = { ...blank, ownerQQ: accountId, consoleToken: token, messaging: { botQQ: '713912', toolsEnabled: true } };
  const bridge = await fixture(t, { config, qqIntegrationEnabled: () => false, fetchImpl() { probes++; } });
  const headers = { 'x-console-token': token, 'content-type': 'application/json' };
  const status = await (await fetchLocal(address(bridge, connection), { headers })).json();
  assert.equal(status.qqIntegrationEnabled, false);
  assert.equal(status.oneBotStatus, 'disabled');
  const toolUrl = address(bridge, '/api/cetvia/tools');
  const listed = await (await fetchLocal(toolUrl, { headers })).json();
  assert.deepEqual(listed.qq, {});
  assert.ok(!listed.library.includes('getReceipt'));
  assert.ok(listed.local.diary);
  const call = async name => (await fetchLocal(toolUrl, { method: 'POST', headers, body: JSON.stringify({ name, args: {} }) })).json();
  assert.equal((await call('getFriends')).error, 'CETVIA_QQ_TOOLS_DISABLED');
  assert.equal((await call('stopSending')).error, 'CETVIA_QQ_TOOLS_DISABLED');
  assert.equal((await call('selfCheck')).result.qqIntegrationEnabled, false);
  assert.equal(probes, 0);
});

test('different QQ account and invalid DSH receipt fail closed without reading other files', async t => {
  const cwd = await scratch(t);
  const local = path.join(cwd, 'local');
  await mkdir(local);
  await writeFile(path.join(local, 'dsh-url.txt'), 'http://127.0.0.1:3100/?token=' + launchToken + '\n');
  const bridge = await fixture(t, {
    packageRoot: cwd, config: { ...blank, ownerQQ: accountId, dsh: { baseUrl: dshOrigin } },
    fetchImpl: () => Response.json({ status: 'ok', retcode: 0, data: { user_id: 111111, nickname: 'wrong-qq' } }),
    loadDsh: () => assert.fail('mismatched receipt must not load DSH'),
  });
  const status = await waitStatus(bridge, body => body.dshStatus !== 'checking' && body.oneBotStatus !== 'checking');
  assert.equal(status.dshStatus, 'receipt-unavailable');
  assert.equal(status.oneBotStatus, 'account-unverified');
  assert.equal(status.oneBotReady, false);
  assert.doesNotMatch(redisplay(status), /wrong-qq|111111/);
});

test('bundled DSH readiness uses the real trusted preset and account RPC protocol', async t => {
  const cwd = await scratch(t);
  const local = path.join(cwd, 'local');
  await mkdir(local);
  await writeFile(path.join(local, 'dsh-url.txt'), dshOrigin + '/?token=' + launchToken + '\n');
  const fixtureModules = new URL('../../whale-framework/portable/integrated/', import.meta.url);
  const dsh = await import(new URL('dsh.mjs', fixtureModules));
  const profile = await import(new URL('profile.mjs', fixtureModules));
  const cookieName = 'dsh-auth-' + createHash('sha256').update(new URL(dshOrigin).host).digest('base64url');
  const cookie = cookieName + '=synth-session-cookie';
  const calls = [];
  const bridge = await fixture(t, {
    packageRoot: cwd, config: { ...blank, dsh: { baseUrl: dshOrigin } },
    loadDsh: async () => ({ ...dsh, ...profile }),
    fetchImpl(input, options) {
      const url = new URL(input);
      assert.equal(url.origin, dshOrigin);
      calls.push(url.pathname);
      if (url.pathname === '/') {
        assert.equal(url.searchParams.get('token'), launchToken);
        assert.equal(options.redirect, 'manual');
        return new Response(null, { status: 303, headers: { location: '/', 'set-cookie': cookie + '; HttpOnly' } });
      }
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.cookie, cookie);
      const request = JSON.parse(options.body);
      assert.equal('/api/' + request.method, url.pathname);
      const values = {
        'agentPresets/read': { agentPreset: profile.presetId, name: profile.presetName, content: profile.presetDocument },
        'agentPresets/list': { presets: [{ id: profile.presetId, name: profile.presetName }] },
        'account/getState': { status: 'signed-out' },
      };
      assert.ok(Object.hasOwn(values, request.method));
      return Response.json({
        type: 'server-response', rpcId: request.rpcId, result: { ok: true, value: values[request.method] },
      });
    },
  });
  const status = await waitStatus(bridge, body => body.dshStatus !== 'checking');
  assert.deepEqual(calls, ['/', '/api/agentPresets/read', '/api/agentPresets/list', '/api/account/getState']);
  assert.equal(status.dshReady, false);
  assert.equal(status.dshStatus, 'login-required');
  assert.equal(status.oneBotStatus, 'not-configured');
});

test('rejects remote or credential-bearing service URLs and unsafe configuration', async () => {
  for (const endpoint of [
    'http://192.0.2.1:3000', 'http://localhost:3000', 'http://127.0.0.1:3000/?token=x',
    'http://user@127.0.0.1:3000', 'http://127.0.0.1:3100', 'http://127.0.0.1:70000',
  ]) {
    await assert.rejects(startCetviaBridge({
      config: { ...blank, oneBot: { ...blank.oneBot, httpOrigin: endpoint } }, listenPort: 0,
    }), { code: 'CETVIABRIDGE_CONFIG_INVALID' });
  }
  for (const invalid of [{ port: 0 }, { consoleToken: 'short' }, { ownerQQ: 'all' }, { whitelist: [''] }]) {
    await assert.rejects(startCetviaBridge({ config: { ...blank, ...invalid }, listenPort: 0 }),
      { code: 'CETVIABRIDGE_CONFIG_INVALID' });
  }
});

async function freePort() {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return port;
}

test('fork IPC reports the actual owned listener and releases it on stop', async t => {
  const cwd = await scratch(t);
  const port = await freePort();
  const file = path.join(cwd, 'config.json');
  await writeFile(file, JSON.stringify({ ...blank, port }));
  const entry = fileURLToPath(new URL('./cetviabridge.mjs', import.meta.url));
  const child = fork(entry, ['--config', file], { cwd, execPath, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const finished = once(child, 'exit', { signal: AbortSignal.timeout(4000) });
    if (child.connected) child.disconnect();
    else child.kill();
    await finished;
  });
  const deadline = AbortSignal.timeout(4000);
  const [ready] = await once(child, 'message', { signal: deadline });
  assert.deepEqual(ready, { type: 'cetviabridge:ready', port });
  assert.equal((await getHealth({ port })).service, 'cetviabridge');
  const exiting = once(child, 'exit', { signal: deadline });
  child.send({ type: 'cetviabridge:stop' });
  assert.deepEqual(await exiting, [0, null]);
  await assert.rejects(getHealth({ port }));
});
