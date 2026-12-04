import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, readdir, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { isReadOnlyOneBotAction } from '../src/channels/onebot-client.mjs';
import { collectQqAssets, compareQqAssets, summarizeQqAssets } from '../src/channels/qq-assets.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const accountId = '9000';
const longGroupId = '9007199254740993';
const token = 'fixture-secret';
const personalNickname = 'fixture-private-own-name';
const privateSignature = 'fixture-private-signature';
const favoriteId = 'fixture-pinned-image';
const privateUrl = 'https://example.invalid/private/favorite';
const digest = 'cc2f919718a360da387aacd8899be3a0';
const extendedProfile = isReadOnlyOneBotAction('get_stranger_info');
const setupActions = ['get_login_info', 'get_status', ...(extendedProfile ? ['get_stranger_info'] : [])];
const listActions = ['get_friend_list', 'get_group_list', 'fetch_custom_face_detail'];

function assetGateway(t, overrides = {}) {
  const responses = {
    get_login_info: { user_id: Number(accountId), nickname: personalNickname, auth: token },
    get_status: { online: true, good: true },
    get_stranger_info: { user_id: Number(accountId), nickname: personalNickname, long_nick: privateSignature,
      sex: 'unknown', level: 6, email: 'private@fixture.invalid' },
    get_friend_list: [{ user_id: 18001, nickname: 'fixture-private-friend', remark: 'private-remark', uid: 'private-uid' }],
    get_group_list: [{ group_id: longGroupId, group_name: 'fixture-private-group', group_remark: '', member_count: '38' }],
    fetch_custom_face_detail: [{ emoji_id: favoriteId, md5: digest, url: privateUrl, desc: 'fixture-private-emoji-label' }],
    ...overrides
  };
  return oneBotGateway(t, { onAction(packet, respond) {
    if (!Object.hasOwn(responses, packet.action)) return false;
    const data = responses[packet.action];
    if (data === null) respond({ status: 'failed', retcode: 1200, message: privateSignature, data: null });
    else respond({ status: 'ok', retcode: 0, data });
    return true;
  } });
}

function options(gateway, overrides = {}) {
  return { url: gateway.url, accessToken: token, accountId, ...overrides };
}

function assertRedacted(value, ...extra) {
  const payload = typeof value === 'string' ? value : JSON.stringify(value);
  for (const hidden of [accountId, longGroupId, token, personalNickname, privateSignature, favoriteId, privateUrl,
    digest, 'fixture-private-friend', 'fixture-private-group', 'fixture-private-emoji-label', ...extra]) {
    assert.ok(!payload.includes(hidden), 'asset summaries contain only status and counts');
  }
}

test('QQ assets pins the online account and normalizes the four read-only inventory responses', async t => {
  const gateway = await assetGateway(t, {
    get_friend_list: [{ user_id: 18001, nickname: 'fixture-private-friend', remark: 'private-remark', uid: 'private-uid' },
      { user_id: '18001', nickname: 'duplicate' }, { user_id: Number(longGroupId) }],
    fetch_custom_face_detail: [
      { emoji_id: favoriteId, md5: digest, url: privateUrl, desc: 'fixture-private-emoji-label' },
      { resId: 'napcat-opaque-id', md5: digest.toUpperCase(), url: privateUrl }
    ]
  });

  const snapshot = await collectQqAssets(options(gateway, { emojiCount: 2 }));

  assert.equal(snapshot.schemaVersion, 1);
  assert.equal(snapshot.profile.id, accountId);
  assert.deepEqual(snapshot.profile.fields, extendedProfile ? {
    nickname: personalNickname, signature: privateSignature, sex: 'unknown', level: 6
  } : { nickname: personalNickname });
  assert.deepEqual(snapshot.friends.items, [{ id: '18001', nickname: 'fixture-private-friend', remark: 'private-remark' }]);
  assert.deepEqual(snapshot.groups.items, [{ id: longGroupId, name: 'fixture-private-group', remark: '', memberCount: 38 }]);
  assert.deepEqual(snapshot.favoriteEmoji.items, [{ id: favoriteId, md5: digest.toUpperCase(), description: 'fixture-private-emoji-label' },
    { id: 'napcat-opaque-id', md5: digest.toUpperCase() }]);
  const result = summarizeQqAssets(snapshot);
  assert.deepEqual(result.friends, { status: 'partial', items: 1, sourceRows: 3, invalidRows: 1, duplicates: 1 });
  assert.deepEqual(result.favoriteEmoji, { status: 'partial', items: 2, sourceRows: 2, invalidRows: 0, duplicates: 0, limit: 2 });
  assertRedacted(result);
  assert.doesNotMatch(JSON.stringify(snapshot), /private-uid|private@fixture|fixture-secret|example\.invalid/);
  assert.deepEqual(gateway.actions.map(({ action }) => action), [...setupActions, ...listActions]);
  assert.deepEqual(gateway.actions.at(-1).params, { count: 2 });
  if (extendedProfile) assert.deepEqual(gateway.actions[2].params, { user_id: Number(accountId) });
  assert.deepEqual(gateway.upgrades, [{ tokenMatched: true }]);
});

test('QQ asset comparison counts stable ID overlap and content matches, leaving unavailable lists unresolved', async t => {
  const first = await assetGateway(t);
  const second = await assetGateway(t, {
    get_login_info: { user_id: Number(accountId), nickname: 'fixture-private-candidate-name' },
    get_stranger_info: null,
    get_friend_list: [
      { user_id: 18001, nickname: 'fixture-private-updated-name', remark: 'private-remark' },
      { user_id: 18002, nickname: 'fixture-private-new-friend' }
    ],
    get_group_list: null,
    fetch_custom_face_detail: [{ resId: 'different-resource-id', md5: digest.toUpperCase(), url: privateUrl }]
  });
  const baseline = await collectQqAssets(options(first));
  const candidate = await collectQqAssets(options(second));

  const result = compareQqAssets(baseline, candidate);

  assert.equal(result.sameAccount, true);
  assert.equal(result.profile.candidate, 'basic');
  assert.equal(result.profile.comparedFields, 1);
  assert.equal(result.profile.changedFields, 1);
  assert.deepEqual(result.friends.overlap, { shared: 1, changed: 1, observedBaselineOnly: 0, observedCandidateOnly: 1 });
  assert.equal(result.groups.candidate.status, 'unavailable');
  assert.equal(result.groups.overlap, null);
  assert.deepEqual(result.favoriteEmoji.overlap, { shared: 0, changed: 0, observedBaselineOnly: 1, observedCandidateOnly: 1 });
  assert.deepEqual(result.favoriteEmoji.content, { shared: 1, observedBaselineOnly: 0, observedCandidateOnly: 0 });
  assertRedacted(result, 'different-resource-id');
  const detailed = compareQqAssets(baseline, candidate, { includeDetails: true });
  assert.deepEqual(detailed.friends.differences, { observedBaselineOnly: [], observedCandidateOnly: ['18002'],
    changed: [{ id: '18001', fields: ['nickname'] }] });
  assert.equal(detailed.groups.differences, null);
  assert.deepEqual(detailed.profile.differences.changedFields, ['nickname']);
  assert.throws(() => compareQqAssets(baseline, { ...candidate, schemaVersion: 2 }), { code: 'INVALID_QQ_ASSETS_SNAPSHOT' });
});

test('favorite emojis pair remapped resources by digest without collapsing repeated saved entries', async t => {
  const first = await assetGateway(t, { fetch_custom_face_detail: [
    { emoji_id: favoriteId, md5: digest }, { emoji_id: 'fixture-duplicate-content', md5: digest }
  ] });
  const second = await assetGateway(t, { fetch_custom_face_detail: [
    { emoji_id: favoriteId, md5: digest }, { emoji_id: 'fixture-remapped-content', md5: digest.toUpperCase() }
  ] });
  const third = await assetGateway(t, { fetch_custom_face_detail: [{ emoji_id: favoriteId, md5: digest }] });
  const baseline = await collectQqAssets(options(first));
  const equivalent = await collectQqAssets(options(second));
  const missing = await collectQqAssets(options(third));

  const matched = compareQqAssets(baseline, equivalent, { includeDetails: true });
  assert.deepEqual(matched.favoriteEmoji.content, { shared: 2, observedBaselineOnly: 0, observedCandidateOnly: 0 });
  assert.deepEqual(matched.favoriteEmoji.contentDifferences.sameContentDifferentIds, [
    { baselineId: 'fixture-duplicate-content', candidateId: 'fixture-remapped-content' }
  ]);
  assert.deepEqual(matched.acceptance, { status: extendedProfile ? 'ready' : 'blocked',
    blockers: extendedProfile ? [] : ['PROFILE_INCOMPLETE'] });
  assertRedacted(compareQqAssets(baseline, equivalent), 'fixture-duplicate-content', 'fixture-remapped-content');

  const unmatched = compareQqAssets(baseline, missing);
  assert.deepEqual(unmatched.favoriteEmoji.content, { shared: 1, observedBaselineOnly: 1, observedCandidateOnly: 0 });
  assert.ok(unmatched.acceptance.blockers.includes('FAVORITE_EMOJI_CONTENT_DIFFERENCE'));
});

test('favorite emoji acceptance preserves known descriptions across stable and remapped IDs', async t => {
  const stableDescription = 'fixture-private-stable-description';
  const firstDescription = 'fixture-private-first-description';
  const secondDescription = 'fixture-private-second-description';
  const row = (emoji_id, desc) => ({ emoji_id, md5: digest, desc });
  const lines = [row(favoriteId, stableDescription), row('old-first', firstDescription), row('old-second', secondDescription)];
  const capture = async rows => collectQqAssets(options(await assetGateway(t, { fetch_custom_face_detail: rows })));
  const baseline = await capture(lines);
  const remapped = [row('new-first', secondDescription), row('new-second', firstDescription)];
  const assess = async rows => compareQqAssets(baseline, await capture(rows), { includeDetails: true });

  const matched = await assess([row(favoriteId, stableDescription), ...remapped]);
  assert.deepEqual(matched.favoriteEmoji.contentDifferences.sameContentDifferentIds, [
    { baselineId: 'old-first', candidateId: 'new-second' }, { baselineId: 'old-second', candidateId: 'new-first' }
  ]);
  assert.equal(matched.favoriteEmoji.contentCoverage.changedDescriptions, 0);
  assert.equal(matched.favoriteEmoji.contentCoverage.missingDescriptions, 0);
  assert.equal(matched.acceptance.status, extendedProfile ? 'ready' : 'blocked');

  const changed = await assess([row(favoriteId, 'fixture-private-different-description'), ...remapped]);
  assert.equal(changed.favoriteEmoji.content.shared, 3);
  assert.deepEqual(changed.favoriteEmoji.contentDifferences.changedDescriptions,
    [{ baselineId: favoriteId, candidateId: favoriteId }]);
  assert.ok(changed.acceptance.blockers.includes('FAVORITE_EMOJI_DESCRIPTION_DIFFERENCE'));
  assert.ok(!changed.acceptance.blockers.includes('FAVORITE_EMOJI_DESCRIPTION_UNVERIFIED'));

  const missing = await assess([row(favoriteId, undefined), ...remapped]);
  assert.deepEqual(missing.favoriteEmoji.contentDifferences.missingDescriptions,
    [{ baselineId: favoriteId, candidateId: favoriteId }]);
  assert.ok(missing.acceptance.blockers.includes('FAVORITE_EMOJI_DESCRIPTION_UNVERIFIED'));
  assert.ok(!missing.acceptance.blockers.includes('FAVORITE_EMOJI_DESCRIPTION_DIFFERENCE'));

  const swapped = await assess([row(favoriteId, firstDescription), row('new-first', stableDescription), row('new-second', secondDescription)]);
  assert.equal(swapped.favoriteEmoji.contentCoverage.changedDescriptions, 2);
  assert.ok(swapped.acceptance.blockers.includes('FAVORITE_EMOJI_DESCRIPTION_DIFFERENCE'));
  assert.doesNotMatch(JSON.stringify(swapped), /fixture-private-[a-z]+-description/);
});

test('asset acceptance separates empty, unavailable, limited and unverified collections', async t => {
  const first = await assetGateway(t);
  const unavailable = await assetGateway(t, { fetch_custom_face_detail: null, get_group_list: null });
  const empty = await assetGateway(t, { fetch_custom_face_detail: [], get_group_list: [] });
  const digestMissing = await assetGateway(t, {
    fetch_custom_face_detail: [{ emoji_id: favoriteId, md5: 'invalid-digest' }],
    get_friend_list: [{ user_id: 18001, nickname: 'fixture-private-friend' }]
  });
  const baseline = await collectQqAssets(options(first));
  const read = async (gateway, overrides) => compareQqAssets(baseline, await collectQqAssets(options(gateway, overrides)));

  const offline = await read(unavailable);
  assert.equal(offline.favoriteEmoji.candidate.status, 'unavailable');
  assert.equal(offline.favoriteEmoji.content, null);
  assert.ok(offline.acceptance.blockers.includes('FAVORITE_EMOJI_INCOMPLETE'));
  assert.ok(offline.acceptance.blockers.includes('GROUPS_INCOMPLETE'));
  assert.ok(!offline.acceptance.blockers.includes('FAVORITE_EMOJI_CONTENT_DIFFERENCE'));

  const noItems = await read(empty);
  assert.equal(noItems.favoriteEmoji.candidate.status, 'complete');
  assert.deepEqual(noItems.favoriteEmoji.content, { shared: 0, observedBaselineOnly: 1, observedCandidateOnly: 0 });
  assert.ok(noItems.acceptance.blockers.includes('FAVORITE_EMOJI_CONTENT_DIFFERENCE'));
  assert.ok(noItems.acceptance.blockers.includes('GROUPS_DIFFERENCE'));

  const unknown = await read(digestMissing);
  assert.ok(unknown.acceptance.blockers.includes('FAVORITE_EMOJI_DIGEST_UNVERIFIED'));
  assert.ok(!unknown.acceptance.blockers.includes('FAVORITE_EMOJI_CONTENT_DIFFERENCE'));
  assert.deepEqual(unknown.friends.fieldCoverage, { baselineOnlyItems: 1, candidateOnlyItems: 0 });
  assert.ok(unknown.acceptance.blockers.includes('FRIENDS_INCOMPLETE'));

  const limited = await collectQqAssets(options(first, { emojiCount: 1 }));
  assert.ok(compareQqAssets(baseline, limited).acceptance.blockers.includes('FAVORITE_EMOJI_INCOMPLETE'));
  assert.throws(() => compareQqAssets(baseline, { ...limited, favoriteEmoji: { ...limited.favoriteEmoji, status: 'complete' } }),
    { code: 'INVALID_QQ_ASSETS_SNAPSHOT' });
  assert.ok(compareQqAssets(baseline, { ...baseline, profile: { ...baseline.profile, id: '9001' } })
    .acceptance.blockers.includes('ACCOUNT_MISMATCH'));
});

test('QQ asset reads stop before private lists when account, session or endpoint verification fails', async t => {
  const wrongAccount = await assetGateway(t, { get_login_info: { user_id: 9001, nickname: personalNickname } });
  await assert.rejects(collectQqAssets(options(wrongAccount)), { code: 'ACCOUNT_MISMATCH' });
  assert.deepEqual(wrongAccount.actions.map(({ action }) => action), ['get_login_info']);

  const offline = await assetGateway(t, { get_status: { online: false, good: false } });
  await assert.rejects(collectQqAssets(options(offline)), { code: 'QQ_ASSETS_ACCOUNT_OFFLINE' });
  assert.deepEqual(offline.actions.map(({ action }) => action), ['get_login_info', 'get_status']);
  await assert.rejects(collectQqAssets(options(offline, { url: `${offline.url}?access_token=fixture-url-token` })), {
    code: 'INVALID_QQ_ASSETS_ENDPOINT'
  });
  assert.equal(offline.upgrades.length, 1);

  if (extendedProfile) {
    const wrongProfile = await assetGateway(t, { get_stranger_info: { user_id: 9001, nickname: personalNickname } });
    await assert.rejects(collectQqAssets(options(wrongProfile)), { code: 'QQ_ASSETS_PROFILE_MISMATCH' });
    assert.deepEqual(wrongProfile.actions.map(({ action }) => action), setupActions);
  }
});

test('QQ asset CLI publishes an explicitly named snapshot and compares it offline without printing private values', async t => {
  const directory = await mkdtemp(path.join(tmpdir(), 'whale-qq-assets-test-'));
  const file = path.join(directory, 'private-qq-snapshot.json');
  const diff = path.join(directory, 'private-qq-differences.json');
  const partial = path.join(directory, 'partial-qq-snapshot.json');
  t.after(async () => {
    for (const entry of [file, diff, partial]) await unlink(entry).catch(() => {});
    await rmdir(directory);
  });

  const gateway = await assetGateway(t);
  const cli = fileURLToPath(new URL('../scripts/export-qq-assets.mjs', import.meta.url));
  const env = { ...process.env, WHALE_QQ_ASSETS_WS_URL: gateway.url, WHALE_QQ_ASSETS_WS_TOKEN: token, WHALE_QQ_ASSETS_SELF_ID: accountId };
  const exec = (args, options = {}) => promisify(execFile)(process.execPath, [cli, ...args], { env, timeout: 8000, ...options });
  const exported = await exec(['--output', file, '--emoji-count', '2']);
  const payload = await readFile(file, 'utf8');
  const snapshot = JSON.parse(payload);
  assert.equal(snapshot.profile.id, accountId);
  assert.equal(snapshot.favoriteEmoji.items[0].id, favoriteId);
  assert.equal(JSON.parse(exported.stdout).status, 'exported');
  assertRedacted(exported.stdout, file);
  assert.deepEqual(await readdir(directory), [path.basename(file)]);

  await assert.rejects(exec(['--output', file]), error => {
    assert.equal(JSON.parse(error.stderr).code, 'QQ_ASSETS_OUTPUT_EXISTS');
    assertRedacted(error.stderr, file);
    return true;
  });
  assert.equal(await readFile(file, 'utf8'), payload);
  const compared = await exec(['--compare', file, '--against', file, '--diff-output', diff], { env: {
    ...env, WHALE_QQ_ASSETS_WS_URL: '', WHALE_QQ_ASSETS_WS_TOKEN: '', WHALE_QQ_ASSETS_SELF_ID: ''
  } });
  assert.equal(JSON.parse(compared.stdout).friends.overlap.shared, 1);
  assertRedacted(compared.stdout, file, diff);
  assert.deepEqual(JSON.parse(await readFile(diff, 'utf8')).friends.differences, {
    observedBaselineOnly: [], observedCandidateOnly: [], changed: []
  });
  if (extendedProfile) {
    const required = await exec(['--compare', file, '--against', file, '--require-match']);
    assert.deepEqual(JSON.parse(required.stdout).acceptance, { status: 'ready', blockers: [] });
  }
  await writeFile(partial, JSON.stringify({ ...snapshot, favoriteEmoji: { ...snapshot.favoriteEmoji, status: 'partial' } }));
  await assert.rejects(exec(['--compare', file, '--against', partial, '--require-match']), error => {
    assert.equal(error.code, 2);
    const report = JSON.parse(error.stdout);
    assert.equal(report.acceptance.status, 'blocked');
    assert.ok(report.acceptance.blockers.includes('FAVORITE_EMOJI_INCOMPLETE'));
    assertRedacted(error.stdout, file, partial);
    return true;
  });
  await writeFile(partial, '{');
  await assert.rejects(exec(['--compare', file, '--against', partial, '--require-match']), error => {
    assert.equal(error.code, 1);
    assert.deepEqual(JSON.parse(error.stderr), { status: 'failed', code: 'INVALID_QQ_ASSETS_SNAPSHOT_FILE' });
    return true;
  });
  assert.deepEqual(gateway.actions.map(({ action }) => action), [...setupActions, ...listActions]);
  assert.equal(gateway.upgrades.length, 1);
});
