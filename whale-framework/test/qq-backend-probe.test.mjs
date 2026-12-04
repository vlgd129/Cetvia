import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const cli = fileURLToPath(new URL('../scripts/probe-qq-backend.mjs', import.meta.url));
const run = promisify(execFile);
const appName = 'Fixture.Private.OneBot';
const accountId = '9000';
const otherAccount = '99009999';
const privateId = '25578570';
const groupId = '43215679';
const largeId = '9007199254740993';
const token = 'fixture-secret';
const nickname = 'fixture-unprinted-private-nickname';
const groupName = 'fixture-unprinted-private-group';
const signature = 'fixture-unprinted-private-signature';
const emojiId = 'fixture-unprinted-private-favorite';
const emojiDigest = 'cc2f919718a360da387aacd8899be3a0';
const message = 'fixture-unprinted-private-message';
const picture = 'https://fixture.invalid/private-picture';
const privateError = 'fixture-private-provider-error';

const valid = data => ({ status: 'ok', retcode: 0, data });
const rejected = retcode => ({ status: 'failed', retcode, message: privateError, data: null });
const historyRow = (kind, extra = {}) => ({
  post_type: 'message', message_type: kind, message_id: -42, user_id: Number(privateId), self_id: Number(accountId),
  time: 1795600100, message: [{ type: 'text', data: { text: message } }, { type: 'image', data: { file: picture } }],
  ...(kind === 'group' ? { group_id: Number(groupId) } : {}), ...extra
});

function gateway(t, overrides = {}) {
  const responses = {
    get_login_info: valid({ user_id: Number(accountId), nickname }),
    get_status: valid({ online: true, good: true }),
    get_version_info: valid({ app_name: appName, protocol_version: 'v11' }),
    get_stranger_info: valid({ user_id: Number(accountId), nickname, long_nick: signature }),
    get_friend_list: valid([{ user_id: Number(privateId), nickname }]),
    get_group_list: valid([{ group_id: Number(groupId), group_name: groupName }]),
    fetch_custom_face_detail: valid([{ emoji_id: emojiId, md5: emojiDigest, desc: signature }]),
    get_friend_msg_history: valid({ messages: [historyRow('private'), historyRow('private', { message_id: largeId, time: 1795600101 })] }),
    get_group_msg_history: valid([historyRow('group')]), ...overrides
  };
  return oneBotGateway(t, { onAction(packet, respond) {
    const response = responses[packet.action];
    if (!response) return false;
    respond(typeof response === 'function' ? response(packet) : response);
    return true;
  } });
}

async function invoke(target, args = [], overrides = {}) {
  const env = { ...process.env, WHALE_ONEBOT_WS_URL: target.url, WHALE_ONEBOT_WS_TOKEN: token, WHALE_ONEBOT_SELF_ID: accountId,
    WHALE_QQ_BACKEND_PRIVATE_ID: privateId, WHALE_QQ_BACKEND_GROUP_ID: groupId };
  delete env.WHALE_ONEBOT_EXPECT_APP;
  Object.assign(env, overrides);
  let output, exitCode;
  try {
    const result = await run(process.execPath, [cli, ...args], { env, timeout: 10000 });
    exitCode = 0;
    output = result.stdout;
  } catch (error) {
    exitCode = error.code;
    output = error.stdout?.trim() || error.stderr;
    assert.ok([1, 2].includes(exitCode), 'the CLI returned a documented exit status');
  }
  for (const value of [accountId, otherAccount, privateId, groupId, largeId, token, nickname, groupName, signature,
    emojiId, emojiDigest, message, privateError, picture, target.url, appName]) {
    assert.ok(!output.includes(value), 'probe output contains only evidence summaries');
  }
  return { exitCode, report: JSON.parse(output) };
}

function snapshot(overrides = {}) {
  const list = (items, limit = null) => ({ status: 'complete', sourceRows: items.length,
    invalidRows: 0, duplicates: 0, limit, items });
  return { schemaVersion: 1,
    profile: { status: 'extended', id: accountId, fields: { nickname, signature } },
    friends: list([{ id: privateId, nickname }]), groups: list([{ id: groupId, name: groupName }]),
    favoriteEmoji: list([{ id: 'baseline-other-resource-id', md5: emojiDigest, description: signature }], 300), ...overrides };
}

async function baselineFile(t, contents) {
  const directory = await mkdtemp(path.join(tmpdir(), 'whale-backend-probe-'));
  const file = path.join(directory, 'baseline.json');
  t.after(async () => { await unlink(file); await rmdir(directory); });
  await writeFile(file, JSON.stringify(contents));
  return file;
}

test('backend probe verifies account, profile and both bounded histories while enforcing asset snapshot parity', async t => {
  const target = await gateway(t);
  const baseline = await baselineFile(t, snapshot());
  const { exitCode, report } = await invoke(target, ['--baseline', baseline, '--require-match', '--history-count', '2']);
  assert.equal(exitCode, 0);
  assert.equal(report.status, 'ready');
  assert.equal(report.readOnly, true);
  assert.equal(report.applicationPinned, false);
  assert.ok(Object.values(report.capabilities).every(check => check.status === 'confirmed'));
  assert.equal(report.capabilities.privateHistory.messages, 2);
  assert.equal(report.capabilities.groupHistory.messages, 1);
  assert.deepEqual(report.assetComparison, { status: 'ready', required: true, blockers: [] });
  assert.equal(report.liveSendVerified, false);
  assert.equal(report.mediaDeliveryVerified, false);
  assert.equal(report.productionSwitched, false);
  assert.deepEqual(target.actions.map(({ action }) => action), ['get_login_info', 'get_status', 'get_version_info',
    'get_stranger_info', 'get_friend_list', 'get_group_list', 'fetch_custom_face_detail', 'get_friend_msg_history',
    'get_group_msg_history', 'get_login_info']);
  assert.deepEqual(target.actions.find(({ action }) => action === 'get_friend_msg_history').params,
    { user_id: Number(privateId), count: 2 });
  assert.deepEqual(target.actions.find(({ action }) => action === 'get_group_msg_history').params,
    { group_id: Number(groupId), count: 2 });
  assert.equal(target.upgrades.length, 1);
});

test('backend probe distinguishes unavailable actions, sparse samples, API rejection and bad response shapes', async t => {
  const target = await gateway(t, { get_stranger_info: rejected(1403), get_friend_list: rejected(1404),
    get_group_list: valid([]), fetch_custom_face_detail: valid({ items: [] }),
    get_friend_msg_history: valid({ messages: [] }),
    get_group_msg_history: valid({ messages: [historyRow('group', { group_id: 77777777 })] }) });
  const { exitCode, report } = await invoke(target);
  assert.equal(exitCode, 2);
  assert.deepEqual(report.capabilities.profile, { status: 'confirmation-failed', code: 'API_REJECTED' });
  assert.deepEqual(report.capabilities.friends, { status: 'not-provided', code: 'ACTION_NOT_AVAILABLE' });
  assert.deepEqual(report.capabilities.groups, { status: 'insufficient-sample', code: 'EMPTY_ASSET_LIST', items: 0 });
  assert.deepEqual(report.capabilities.favoriteEmoji, { status: 'confirmation-failed', code: 'INVALID_ASSET_RESPONSE' });
  assert.deepEqual(report.capabilities.privateHistory, { status: 'insufficient-sample', code: 'EMPTY_HISTORY', messages: 0 });
  assert.deepEqual(report.capabilities.groupHistory, { status: 'confirmation-failed', code: 'HISTORY_SCOPE_MISMATCH' });
});

test('backend probe stops before asset reads on initial account or configured backend identity mismatch', async t => {
  const wrongAccount = await gateway(t, { get_login_info: valid({ user_id: Number(otherAccount), nickname }) });
  const account = await invoke(wrongAccount);
  assert.equal(account.exitCode, 2);
  assert.deepEqual(account.report.capabilities.account, { status: 'confirmation-failed', code: 'ACCOUNT_MISMATCH' });
  assert.deepEqual(wrongAccount.actions.map(({ action }) => action), ['get_login_info']);

  const wrongBackend = await gateway(t);
  const backend = await invoke(wrongBackend, [], { WHALE_ONEBOT_EXPECT_APP: 'Different.Backend' });
  assert.equal(backend.exitCode, 2);
  assert.deepEqual(backend.report.capabilities.application, { status: 'confirmation-failed', code: 'APPLICATION_MISMATCH' });
  assert.deepEqual(wrongBackend.actions.map(({ action }) => action), ['get_version_info']);
});

test('backend probe verifies the pinned application once before reading private data and fails if it cannot be verified', async t => {
  const target = await gateway(t);
  const pass = await invoke(target, [], { WHALE_ONEBOT_EXPECT_APP: appName.toLowerCase() });
  assert.equal(pass.exitCode, 0);
  assert.equal(pass.report.applicationPinned, true);
  assert.deepEqual(pass.report.capabilities.application, { status: 'confirmed' });
  assert.equal(target.actions[0].action, 'get_version_info');
  assert.equal(target.actions.filter(({ action }) => action === 'get_version_info').length, 1);

  const withoutName = await gateway(t, { get_version_info: valid({ protocol_version: 'v11' }) });
  const unverified = await invoke(withoutName, [], { WHALE_ONEBOT_EXPECT_APP: appName });
  assert.equal(unverified.exitCode, 2);
  assert.deepEqual(unverified.report.capabilities.application, { status: 'confirmation-failed', code: 'APPLICATION_UNVERIFIED' });
  assert.deepEqual(withoutName.actions.map(({ action }) => action), ['get_version_info']);
});

test('backend probe marks assets unresolved when final account verification fails and omits unsupplied history requests', async t => {
  let loginReads = 0;
  const target = await gateway(t, { get_login_info: () => valid({ user_id: Number(++loginReads > 1 ? otherAccount : accountId), nickname }) });
  const baseline = await baselineFile(t, snapshot());
  const { exitCode, report } = await invoke(target, ['--baseline', baseline, '--require-match'], { WHALE_QQ_BACKEND_GROUP_ID: '' });
  assert.equal(exitCode, 2);
  assert.deepEqual(report.capabilities.account, { status: 'confirmation-failed', code: 'ACCOUNT_MISMATCH' });
  assert.deepEqual(report.assetComparison, { status: 'not-checked', required: true });
  assert.deepEqual(report.capabilities.groupHistory, { status: 'insufficient-sample', code: 'HISTORY_SCOPE_NOT_CONFIGURED' });
  assert.ok(!target.actions.some(({ action }) => action === 'get_group_msg_history'));
});

test('backend probe treats missing baseline options or malformed snapshots as errors and blocks different accounts before connecting', async t => {
  const target = await gateway(t);
  const invalid = await baselineFile(t, null);
  const mismatch = await baselineFile(t, snapshot({ profile: { ...snapshot().profile, id: otherAccount } }));
  assert.equal((await invoke(target, ['--require-match'])).exitCode, 1);
  const malformed = await invoke(target, ['--baseline', invalid, '--require-match']);
  assert.equal(malformed.exitCode, 1);
  assert.equal(malformed.report.code, 'INVALID_QQ_ASSETS_SNAPSHOT');
  const wrongAccount = await invoke(target, ['--baseline', mismatch, '--require-match']);
  assert.equal(wrongAccount.exitCode, 2);
  assert.deepEqual(wrongAccount.report.assetComparison, { status: 'blocked', required: true, blockers: ['ACCOUNT_MISMATCH'] });
  assert.deepEqual(target.upgrades, []);

  const changed = await baselineFile(t, snapshot({ profile: { ...snapshot().profile,
    fields: { nickname, signature: 'fixture-different-baseline-signature' } } }));
  const strict = await invoke(target, ['--baseline', changed, '--require-match']);
  assert.equal(strict.exitCode, 2);
  assert.ok(Object.values(strict.report.capabilities).every(check => check.status === 'confirmed'));
  assert.deepEqual(strict.report.assetComparison, { status: 'blocked', required: true, blockers: ['PROFILE_DIFFERENCE'] });
  const diagnostic = await invoke(target, ['--baseline', changed]);
  assert.equal(diagnostic.exitCode, 0);
  assert.deepEqual(diagnostic.report.assetComparison, { status: 'blocked', required: false, blockers: ['PROFILE_DIFFERENCE'] });
});
