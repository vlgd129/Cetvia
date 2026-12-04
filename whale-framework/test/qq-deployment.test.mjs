import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const cli = fileURLToPath(new URL('../scripts/verify-qq-deployment.mjs', import.meta.url));
const run = promisify(execFile);
const account = '9000';
const app = 'Fixture.OneBot';
const peer = '540001';
const group = '540002';
const secret = 'whale-local-deployment-test-secret';
const nickname = 'private-display-name';
const ok = data => ({ status: 'ok', retcode: 0, data });

async function setup(t, extra = {}) {
  const history = { message_id: -44, user_id: Number(peer), self_id: Number(account), time: 1795600100,
    message_type: 'private', message: 'private-message-text' };
  const responses = {
    get_login_info: { user_id: Number(account), nickname },
    get_version_info: { app_name: app, protocol_version: 'v11' },
    get_status: { online: true, good: true },
    get_stranger_info: { user_id: Number(account), nickname, long_nick: 'fixture-signature' },
    get_friend_list: [{ user_id: Number(peer), nickname }],
    get_group_list: [{ group_id: Number(group), group_name: nickname }],
    fetch_custom_face_detail: [{ emoji_id: 'face', md5: 'cc2f919718a360da387aacd8899be3a0' }],
    get_friend_msg_history: { messages: [history] },
    get_group_msg_history: { messages: [{ ...history, message_type: 'group', group_id: Number(group) }] }
  };
  const upstream = await oneBotGateway(t, { onAction(packet, reply) {
    assert.ok(Object.hasOwn(responses, packet.action), 'only expected read actions reach the provider');
    reply(ok(responses[packet.action]));
    return true;
  } });
  const directory = await mkdtemp(path.join(tmpdir(), 'whale-deployment-'));
  const config = path.join(directory, '.env');
  const baseline = path.join(directory, 'baseline.json');
  t.after(async () => { await unlink(config); await unlink(baseline); await rmdir(directory); });
  const fields = { WHALE_ONEBOT_WS_URL: upstream.url, WHALE_ONEBOT_WS_TOKEN: 'fixture-secret',
    WHALE_ONEBOT_SELF_ID: account, WHALE_ONEBOT_PROVIDER: 'fixture', WHALE_ONEBOT_EXPECT_APP: app,
    WHALE_QQ_HTTP_TOKEN: secret, WHALE_QQ_BACKEND_PRIVATE_ID: peer, WHALE_QQ_BACKEND_GROUP_ID: group, ...extra };
  await writeFile(config, Object.entries(fields).map(([key, value]) => key + '=' + value).join('\n'));
  const list = (items, limit = null) => ({ status: 'complete', sourceRows: items.length,
    invalidRows: 0, duplicates: 0, limit, items });
  await writeFile(baseline, JSON.stringify({ schemaVersion: 1,
    profile: { status: 'extended', id: account, fields: { nickname, signature: 'fixture-signature' } },
    friends: list([{ id: peer, nickname }]), groups: list([{ id: group, name: nickname }]),
    favoriteEmoji: list([{ id: 'face', md5: 'cc2f919718a360da387aacd8899be3a0' }], 300) }));

  return { upstream, async verify(args = []) {
    let output, code;
    try {
      ({ stdout: output } = await run(process.execPath, [cli, '--config', config, '--baseline', baseline, ...args],
        { timeout: 15000, env: { ...process.env, WHALE_QQ_INBOX_DB: 'unexpected-parent-setting', WHALE_ONEBOT_EXPECT_APP: 'wrong' } }));
      code = 0;
    } catch (error) { code = error.code; output = error.stdout; }
    for (const forbidden of [account, peer, group, secret, nickname, app, upstream.url, 'fixture-secret', history.message]) {
      assert.ok(!output.includes(forbidden));
    }
    return { code, report: JSON.parse(output) };
  } };
}

test('deployment checks strict assets, starts a temporary read-only gateway and closes it', async t => {
  const { verify, upstream } = await setup(t);
  const { code, report } = await verify();
  assert.equal(code, 0);
  assert.equal(report.status, 'read-only-ready');
  assert.equal(report.backend.applicationPinned, true);
  assert.equal(report.backend.assetComparison.status, 'ready');
  assert.equal(report.gateway.checks.candidateReadOnly, true);
  assert.equal(report.productionSwitched, false);
  assert.equal(report.liveSendVerified, false);
  assert.ok(upstream.upgrades.length >= 3);
});

test('application mismatch stops before launching a gateway', async t => {
  const { verify, upstream } = await setup(t, { WHALE_ONEBOT_EXPECT_APP: 'Another.OneBot' });
  const { code, report } = await verify();
  assert.equal(code, 2);
  assert.equal(report.backend.capabilities.application.code, 'APPLICATION_MISMATCH');
  assert.equal(report.gateway, undefined);
  assert.equal(upstream.upgrades.length, 1);
});

test('rejects deployment config with inherited execution keys or an implicit SnowLuma candidate', async t => {
  const bad = await setup(t, { NODE_OPTIONS: '--trace-warnings' });
  assert.equal((await bad.verify()).report.code, 'UNKNOWN_LOCAL_CONFIG_KEY');
  assert.equal(bad.upstream.upgrades.length, 0);
  const current = await setup(t, { WHALE_ONEBOT_PROVIDER: 'snowluma' });
  assert.equal((await current.verify()).report.code, 'CURRENT_PROVIDER_NOT_INDEPENDENT');
  assert.equal(current.upstream.upgrades.length, 0);
  assert.equal((await current.verify(['--allow-current-provider'])).report.providerMode, 'current-provider');
});
