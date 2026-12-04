import { lstat } from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { OneBotClientError } from '../src/channels/onebot-client.mjs';
import { compareQqAssets } from '../src/channels/qq-assets.mjs';
import { readQqAssetSnapshot, resolveQqAssetLocalPath } from '../src/channels/qq-asset-snapshot-file.mjs';

const QQ_ID = /^[1-9]\d{0,31}$/;
const MD5 = /^[a-f0-9]{32}$/i;
const QQ_EMOJI_DIGEST = /^\d+_0_0_0_([a-f0-9]{32})_0_0$/i;
const EMOJI_ID = /^[A-Za-z0-9_+=./-]{1,256}$/;

function fail(code = 'INVALID_QQ_ASSET_EXPORT') {
  throw new OneBotClientError(code);
}

function qqId(value) {
  if (Number.isSafeInteger(value)) value = String(value);
  if (typeof value !== 'string' || !QQ_ID.test(value)) fail();
  return value;
}

function validCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function copyText(fields) {
  const present = Object.entries(fields).filter(([, value]) => value != null);
  if (present.some(([, value]) => typeof value !== 'string')) fail();
  return Object.fromEntries(present);
}

function splitList(rows, count, normalize) {
  if (!Array.isArray(rows) || !validCount(count) || rows.length !== count) fail();
  return { status: 'complete', sourceRows: count, invalidRows: 0, duplicates: 0, items: rows.map(normalize) };
}

function splitGroup(row) {
  if (!validCount(row?.member_count)) fail();
  return { id: qqId(row.group_id), memberCount: row.member_count,
    ...copyText({ name: row.group_name, remark: row.group_remark, description: row.group_description }) };
}

function splitEmoji(row) {
  const { qid, md5, desc } = row ?? {};
  if (qid != null && (typeof qid !== 'string' || !EMOJI_ID.test(qid))) fail();
  if (md5 != null && (typeof md5 !== 'string' || !MD5.test(md5))) fail();

  const embeddedDigest = MD5.test(qid ?? '') ? qid : QQ_EMOJI_DIGEST.exec(qid ?? '')?.[1];
  const digest = (md5 ?? embeddedDigest)?.toUpperCase();
  if (!digest || (embeddedDigest && digest !== embeddedDigest.toUpperCase())) fail();
  return { id: qid ?? digest, md5: digest, ...copyText({ description: desc }) };
}

async function readSplitExport(directory) {
  const [summary, friends, groups, stickers] = await Promise.all(
    ['_summary.json', 'friends.json', 'groups.json', 'stickers.json']
      .map(name => readQqAssetSnapshot(path.join(directory, name)))
  );

  const { at, items, login } = summary ?? {};
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at)) || typeof login?.nickname !== 'string') fail();

  return {
    schemaVersion: 1,
    capturedAt: at,
    profile: { status: 'basic', id: qqId(login.user_id), fields: { nickname: login.nickname } },
    friends: splitList(friends, items?.friends, row => ({ id: qqId(row?.user_id),
      ...copyText({ nickname: row.nickname, remark: row.remark }) })),
    groups: splitList(groups, items?.groups, splitGroup),
    favoriteEmoji: splitList(stickers, items?.stickers, splitEmoji)
  };
}

async function readExport(location) {
  const target = resolveQqAssetLocalPath(location);
  const info = await lstat(target);
  if (info.isDirectory()) return readSplitExport(target);
  if (info.isFile()) return readQqAssetSnapshot(target);
  fail();
}

function compareGroupMemberCounts(baseline, candidate) {
  if (baseline.status !== 'complete' || candidate.status !== 'complete') return null;
  const counts = new Map(candidate.items.map(row => [row.id, row.memberCount]));
  const result = { matched: 0, changed: 0, unverified: 0 };
  for (const { id, memberCount } of baseline.items) {
    if (!counts.has(id)) continue;
    const current = counts.get(id);
    if (!validCount(memberCount) || !validCount(current)) result.unverified++;
    else if (memberCount === current) result.matched++;
    else result.changed++;
  }
  return result;
}

try {
  const { values } = parseArgs({ options: { baseline: { type: 'string' }, against: { type: 'string' },
    'require-match': { type: 'boolean' } } });
  const [baseline, candidate] = await Promise.all([readExport(values.baseline), readExport(values.against)]);
  const report = compareQqAssets(baseline, candidate);
  const memberCounts = compareGroupMemberCounts(baseline.groups, candidate.groups);
  const blockers = report.acceptance.blockers;
  if (memberCounts?.changed) blockers.push('GROUP_MEMBER_COUNT_DIFFERENCE');
  if (memberCounts?.unverified) blockers.push('GROUP_MEMBER_COUNT_UNVERIFIED');
  report.groups.memberCounts = memberCounts;
  report.acceptance.status = blockers.length ? 'blocked' : 'ready';
  console.log(JSON.stringify({ status: 'compared', ...report }, null, 2));
  if (values['require-match'] && blockers.length) process.exitCode = 2;
} catch (error) {
  const code = error instanceof OneBotClientError ? error.code
    : typeof error?.code === 'string' && error.code.startsWith('ERR_PARSE_ARGS_') ? 'INVALID_QQ_ASSET_EXPORT_OPTIONS'
      : 'QQ_ASSET_EXPORT_READ_FAILED';
  console.error(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 1;
}
