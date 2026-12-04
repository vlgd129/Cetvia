import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const command = fileURLToPath(new URL('../scripts/check-qq-acceptance.mjs', import.meta.url));
const account = '9000';
const upstreamToken = 'fixture-secret';
const candidateToken = 'fixture-candidate-credential';
const privateText = 'fixture-private-profile';
const allChecks = {
  upstreamAccount: true, upstreamOnline: true, upstreamProtocol: true,
  candidateAccount: true, candidateOnline: true, candidateVerified: true, candidateReadOnly: true
};

function ok(data) { return { status: 'ok', retcode: 0, data }; }

async function fixture(t, { upstreamAccount = account, upstreamStatus = { online: true, good: true },
  candidateAccount = account, candidateStatus = { online: true, good: true },
  candidateApp = privateText,
  candidateHealth = { upstreamConnected: true, upstreamVerified: true }, handleHealth } = {}) {
  const upstream = await oneBotGateway(t, { onAction(packet, respond) {
    const data = new Map([
      ['get_login_info', { user_id: Number(upstreamAccount), nickname: privateText }],
      ['get_status', upstreamStatus],
      ['get_version_info', { protocol_version: 'v11', app_name: privateText }]
    ]);
    if (!data.has(packet.action)) return false;
    respond(ok(data.get(packet.action)));
    return true;
  } });
  const requests = [];
  const server = createServer((req, res) => {
    const authorized = req.headers.authorization === `Bearer ${candidateToken}`;
    requests.push({ method: req.method, url: req.url, authorized });
    if (!authorized) { res.writeHead(401).end(); return; }
    if (req.url === '/healthz' && handleHealth) { handleHealth(res); return; }
    const data = new Map([
      ['/healthz', candidateHealth],
      ['/get_login_info', { user_id: candidateAccount, nickname: privateText }],
      ['/get_status', candidateStatus],
      ['/get_version_info', { protocol_version: 'v11', app_name: candidateApp }]
    ]);
    if (!data.has(req.url)) { res.writeHead(404).end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(ok(data.get(req.url))));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const env = {
    ...process.env,
    WHALE_ONEBOT_WS_URL: upstream.url,
    WHALE_ONEBOT_WS_TOKEN: upstreamToken,
    WHALE_ONEBOT_SELF_ID: account,
    WHALE_QQ_ACCEPT_HTTP_URL: `http://127.0.0.1:${server.address().port}`,
    WHALE_QQ_HTTP_TOKEN: candidateToken
  };
  delete env.WHALE_ONEBOT_EXPECT_APP;

  return {
    upstream, requests,
    async run(overrides) {
      const child = spawn(process.execPath, [command], { env: { ...env, ...overrides }, windowsHide: true });
      let stdout = '', stderr = '';
      child.stdout.setEncoding('utf8').on('data', part => { stdout += part; });
      child.stderr.setEncoding('utf8').on('data', part => { stderr += part; });
      const [exitCode] = await once(child, 'close');
      const output = `${stdout}${stderr}`.trim();
      for (const value of [account, upstreamToken, candidateToken, privateText]) assert.ok(!output.includes(value));
      return { exitCode, report: JSON.parse(output) };
    }
  };
}

test('candidate acceptance reports passed read-only checks and uses only fixed queries', { timeout: 15000 }, async t => {
  const { run, upstream, requests } = await fixture(t);
  assert.deepEqual(await run(), { exitCode: 0, report: { status: 'ready', checks: allChecks,
    liveSendVerified: false, productionSwitched: false } });
  assert.deepEqual(upstream.actions.map(({ action, params }) => [action, params]).sort(), [
    ['get_login_info', {}], ['get_status', {}], ['get_version_info', {}]
  ]);
  assert.deepEqual(requests.map(({ method, url, authorized }) => [method, url, authorized]).sort(), [
    ['GET', '/get_login_info', true], ['GET', '/get_status', true], ['GET', '/healthz', true]
  ]);
});

test('candidate acceptance fails closed on degraded, mismatched or send-enabled evidence', { timeout: 15000 }, async t => {
  const { run } = await fixture(t, {
    upstreamStatus: { online: true, good: false },
    candidateAccount: '9001', candidateStatus: { online: false, good: true },
    candidateHealth: { upstreamConnected: true, sendingConfigured: true }
  });
  assert.deepEqual(await run(), { exitCode: 2, report: { status: 'blocked', checks: {
    ...allChecks, upstreamOnline: false, candidateAccount: false, candidateOnline: false,
    candidateVerified: false, candidateReadOnly: false
  }, liveSendVerified: false, productionSwitched: false } });
});

test('candidate acceptance rejects shared credentials before accessing either endpoint', { timeout: 15000 }, async t => {
  const { run, upstream, requests } = await fixture(t);
  assert.deepEqual(await run({ WHALE_QQ_HTTP_TOKEN: upstreamToken }), {
    exitCode: 1, report: { status: 'failed', code: 'INVALID_ACCEPTANCE_CONFIG', liveSendVerified: false, productionSwitched: false }
  });
  assert.deepEqual(upstream.upgrades, []);
  assert.deepEqual(requests, []);
});

test('candidate acceptance independently checks that both upstream applications match the expected identity', async t => {
  const expected = { WHALE_ONEBOT_EXPECT_APP: privateText };
  const matching = await fixture(t);
  const accepted = await matching.run(expected);
  assert.equal(accepted.exitCode, 0);
  assert.equal(accepted.report.checks.candidateApplication, true);
  assert.ok(matching.requests.some(({ url }) => url === '/get_version_info'));
  const different = await fixture(t, { candidateApp: 'A different provider' });
  const rejected = await different.run(expected);
  assert.equal(rejected.exitCode, 2);
  assert.equal(rejected.report.checks.upstreamAccount, true);
  assert.equal(rejected.report.checks.candidateApplication, false);
});

test('direct upstream account mismatch stops subsequent upstream actions and still checks the candidate', { timeout: 15000 }, async t => {
  const { run, upstream } = await fixture(t, { upstreamAccount: '9001' });
  assert.deepEqual(await run(), { exitCode: 2, report: { status: 'blocked', checks: {
    ...allChecks, upstreamAccount: false, upstreamOnline: false, upstreamProtocol: false
  }, liveSendVerified: false, productionSwitched: false } });
  assert.deepEqual(upstream.actions.map(({ action }) => action), ['get_login_info']);
});

test('candidate acceptance does not follow redirects from its health endpoint', { timeout: 15000 }, async t => {
  const { run, requests } = await fixture(t, { handleHealth(res) {
    res.writeHead(307, { location: '/redirected' }).end();
  } });
  const { exitCode, report } = await run();
  assert.equal(exitCode, 2);
  assert.equal(report.status, 'blocked');
  assert.ok(requests.some(({ url }) => url === '/healthz'));
  assert.ok(!requests.some(({ url }) => url === '/redirected'));
});
