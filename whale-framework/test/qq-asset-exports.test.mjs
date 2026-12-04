import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);
const cli = fileURLToPath(new URL('../scripts/compare-qq-asset-exports.mjs', import.meta.url));
const accountId = '940231';
const friendId = '940232';
const groupId = '940233';
const name = 'fixture-private-name';
const description = 'fixture-private-description';
const digest = 'abcdef9876543210abcdef9876543210';
const emojiId = 'other-backend-asset-id';

async function writeJson(file, data) {
  await writeFile(file, JSON.stringify(data), { flag: 'wx' });
}

async function fixture(t, { counts = {}, emoji = { md5: digest, qid: null, desc: description } } = {}) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'whale-qq-asset-exports-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const split = path.join(directory, 'split');
  await mkdir(split);
  await Promise.all([
    writeJson(path.join(split, '_summary.json'), {
      at: '2026-11-26 20:00:00', items: { friends: 1, groups: 1, stickers: 1, ...counts },
      login: { user_id: Number(accountId), nickname: name }
    }),
    writeJson(path.join(split, 'friends.json'), [{ user_id: Number(friendId), nickname: name, remark: '' }]),
    writeJson(path.join(split, 'groups.json'), [{ group_id: Number(groupId), group_name: name, member_count: 8 }]),
    writeJson(path.join(split, 'stickers.json'), [emoji])
  ]);
  const rows = item => ({ status: 'complete', sourceRows: 1, invalidRows: 0, duplicates: 0, items: [item] });
  const snapshot = {
    schemaVersion: 1, capturedAt: '2026-11-26T12:00:00.000Z',
    profile: { status: 'extended', id: accountId, fields: { nickname: name, signature: description } },
    friends: rows({ id: friendId, nickname: name, remark: '' }),
    groups: rows({ id: groupId, name, memberCount: 8 }),
    favoriteEmoji: rows({ id: emojiId, md5: digest.toUpperCase(), description })
  };
  return { directory, split, snapshot };
}

function assertRedacted(output, ...secrets) {
  for (const value of [accountId, friendId, groupId, name, description, digest, emojiId, ...secrets]) {
    assert.ok(!output.toLowerCase().includes(value.toLowerCase()));
  }
}

test('compares Ashu exports to a framework snapshot without claiming full profile coverage', async t => {
  const { directory, split, snapshot } = await fixture(t);
  const against = path.join(directory, 'framework.json');
  await writeJson(against, snapshot);
  const { stdout } = await run(process.execPath, [cli, '--baseline', split, '--against', against]);
  const report = JSON.parse(stdout);
  assert.equal(report.sameAccount, true);
  assert.equal(report.friends.overlap.shared, 1);
  assert.deepEqual(report.groups.memberCounts, { matched: 1, changed: 0, unverified: 0 });
  assert.equal(report.favoriteEmoji.content.shared, 1);
  assert.equal(report.favoriteEmoji.contentCoverage.sameContentDifferentIds, 1);
  assert.deepEqual(report.acceptance, { status: 'blocked', blockers: ['PROFILE_INCOMPLETE'] });
  assertRedacted(stdout, split, against);
});

test('accepts a digest carried by the QQ emoji ID and blocks changed group counts', async t => {
  const qid = [accountId, 0, 0, 0, digest, 0, 0].join('_');
  const { directory, split, snapshot } = await fixture(t, { emoji: { qid, desc: description } });
  const against = path.join(directory, 'framework.json');
  snapshot.groups.items[0].memberCount = 10;
  await writeJson(against, snapshot);
  await assert.rejects(run(process.execPath, [cli, '--baseline', split, '--against', against, '--require-match']), error => {
    assert.equal(error.code, 2);
    const report = JSON.parse(error.stdout);
    assert.equal(report.favoriteEmoji.content.shared, 1);
    assert.deepEqual(report.groups.memberCounts, { matched: 0, changed: 1, unverified: 0 });
    assert.deepEqual(report.acceptance.blockers, ['PROFILE_INCOMPLETE', 'GROUP_MEMBER_COUNT_DIFFERENCE']);
    assertRedacted(error.stdout, qid, split, against);
    return true;
  });
});

test('requires consistent split counts and emits a redacted parse failure', async t => {
  const { split } = await fixture(t, { counts: { stickers: 2 } });
  await assert.rejects(run(process.execPath, [cli, '--baseline', split, '--against', split]), error => {
    assert.equal(error.code, 1);
    assert.deepEqual(JSON.parse(error.stderr), { status: 'failed', code: 'INVALID_QQ_ASSET_EXPORT' });
    assertRedacted(error.stderr, split);
    return true;
  });
});

test('blocks a different account without suppressing unverified group counts', async t => {
  const { directory, split, snapshot } = await fixture(t);
  const against = path.join(directory, 'framework.json');
  const otherAccount = '940234';
  snapshot.profile.id = otherAccount;
  delete snapshot.groups.items[0].memberCount;
  await writeJson(against, snapshot);
  const { stdout } = await run(process.execPath, [cli, '--baseline', split, '--against', against]);
  const report = JSON.parse(stdout);
  assert.equal(report.sameAccount, false);
  assert.deepEqual(report.groups.memberCounts, { matched: 0, changed: 0, unverified: 1 });
  assert.deepEqual(report.acceptance.blockers, ['ACCOUNT_MISMATCH', 'PROFILE_INCOMPLETE', 'GROUP_MEMBER_COUNT_UNVERIFIED']);
  assertRedacted(stdout, otherAccount, split, against);
});
