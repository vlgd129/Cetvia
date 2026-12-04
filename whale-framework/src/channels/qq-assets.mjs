import { OneBotClient, OneBotClientError, isReadOnlyOneBotAction } from './onebot-client.mjs';

const QQ_ID = /^[1-9]\d{0,31}$/;
const EMOJI_ID = /^[A-Za-z0-9_+=./-]{1,256}$/;
const MD5 = /^[A-Fa-f0-9]{32}$/;
const LIST_STATUSES = ['complete', 'partial', 'unavailable'];
const PROFILE_FIELDS = ['nickname', 'signature', 'sex', 'age', 'level', 'registeredAt', 'isVip', 'isYearVip', 'vipLevel'];

function fail(code) {
  throw new OneBotClientError(code);
}

function qqId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && QQ_ID.test(value) ? value : null;
}

function checkedEndpoint(value) {
  let url;
  try { url = new URL(value); } catch { fail('INVALID_QQ_ASSETS_ENDPOINT'); }
  if (!['ws:', 'wss:'].includes(url.protocol) || !['127.0.0.1', '[::1]'].includes(url.hostname) ||
      url.username || url.password || url.search || url.hash) fail('INVALID_QQ_ASSETS_ENDPOINT');
  return url.href;
}

function integer(value) {
  if (typeof value === 'string' && /^\d+$/.test(value)) value = Number(value);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function string(value) {
  return typeof value === 'string' ? value : undefined;
}

function boolean(value) {
  return typeof value === 'boolean' ? value : undefined;
}

function fields(values) {
  return Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined));
}

function friendRow(row) {
  const id = qqId(row?.user_id);
  if (!id) return null;
  return fields({ id, nickname: string(row.nickname), remark: string(row.remark) });
}

function groupRow(row) {
  const id = qqId(row?.group_id);
  if (!id) return null;
  return fields({ id, name: string(row.group_name), remark: string(row.group_remark),
    memberCount: integer(row.member_count), maxMemberCount: integer(row.max_member_count),
    createdAt: integer(row.group_create_time), description: string(row.group_description) });
}

function emojiRow(row) {
  const id = [row?.emoji_id, row?.resId, row?.emojiId].find(value => typeof value === 'string' && EMOJI_ID.test(value));
  if (!id) return null;
  return fields({ id, md5: typeof row.md5 === 'string' && MD5.test(row.md5) ? row.md5.toUpperCase() : undefined,
    description: string(row.desc) });
}

function profileFields(login, detail) {
  return fields({ nickname: string(detail?.nickname) || string(login.nickname), signature: string(detail?.long_nick),
    sex: ['male', 'female', 'unknown'].includes(detail?.sex) ? detail.sex : undefined, age: integer(detail?.age),
    level: integer(detail?.qq_level ?? detail?.qqLevel ?? detail?.level), registeredAt: integer(detail?.reg_time),
    isVip: boolean(detail?.is_vip), isYearVip: boolean(detail?.is_years_vip), vipLevel: integer(detail?.vip_level) });
}

function incompleteList(sourceRows, invalidRows, duplicates, limit) {
  return invalidRows > 0 || duplicates > 0 || (Number.isInteger(limit) && sourceRows >= limit);
}

function listResult(response, normalize, limit = null) {
  if (!Array.isArray(response)) {
    return { status: 'unavailable', sourceRows: 0, invalidRows: 0, duplicates: 0, limit, items: [] };
  }
  const unique = new Map();
  let invalidRows = 0;
  let duplicates = 0;
  for (const row of response) {
    const item = normalize(row);
    if (!item) invalidRows++;
    else if (unique.has(item.id)) duplicates++;
    else unique.set(item.id, item);
  }
  const items = [...unique.keys()].sort().map(id => unique.get(id));
  return { status: incompleteList(response.length, invalidRows, duplicates, limit) ? 'partial' : 'complete',
    sourceRows: response.length, invalidRows, duplicates, limit, items };
}

async function optionalCall(client, action, params, options) {
  try { return await client.call(action, params, options); }
  catch (error) {
    if (error.code === 'API_REJECTED') return null;
    throw error;
  }
}

export async function captureQqAssets(client, { accountId, login, options, emojiCount = 300, readOptional = optionalCall } = {}) {
  const account = qqId(accountId);
  if (!account || qqId(login?.user_id) !== account) fail('ACCOUNT_MISMATCH');
  if (client?.readOnly !== true || options?.connectionGeneration == null ||
      client.connectionGeneration !== options.connectionGeneration) fail('CONNECTION_CHANGED');
  if (!Number.isInteger(emojiCount) || emojiCount < 1 || emojiCount > 500) fail('INVALID_QQ_ASSETS_EMOJI_LIMIT');

  const numericAccount = Number(account);
  const wireAccount = Number.isSafeInteger(numericAccount) ? numericAccount : account;
  const detail = isReadOnlyOneBotAction('get_stranger_info')
    ? await readOptional(client, 'get_stranger_info', { user_id: wireAccount }, options) : null;
  if (detail !== null && qqId(detail?.user_id) !== account) fail('QQ_ASSETS_PROFILE_MISMATCH');

  const friends = await readOptional(client, 'get_friend_list', {}, options);
  const groups = await readOptional(client, 'get_group_list', {}, options);
  const favoriteEmoji = await readOptional(client, 'fetch_custom_face_detail', { count: emojiCount }, options);
  return {
    schemaVersion: 1,
    capturedAt: new Date().toISOString(),
    profile: { status: detail === null ? 'basic' : 'extended', id: account, fields: profileFields(login, detail) },
    friends: listResult(friends, friendRow),
    groups: listResult(groups, groupRow),
    favoriteEmoji: listResult(favoriteEmoji, emojiRow, emojiCount)
  };
}

export async function collectQqAssets({ url, accessToken, accountId, emojiCount = 300 } = {}) {
  if (!Number.isInteger(emojiCount) || emojiCount < 1 || emojiCount > 500) fail('INVALID_QQ_ASSETS_EMOJI_LIMIT');
  const endpoint = checkedEndpoint(url);
  if (typeof accessToken !== 'string' || !accessToken.trim()) fail('QQ_ASSETS_TOKEN_REQUIRED');
  const account = qqId(accountId);
  if (!account) fail('QQ_ASSETS_ACCOUNT_REQUIRED');

  const client = new OneBotClient({ connection: () => ({ url: endpoint, accessToken }), expectedSelfId: account,
    readOnly: true, reconnect: false, connectTimeoutMs: 5000 });
  try {
    await client.start();
    const options = { connectionGeneration: client.connectionGeneration };
    const login = await client.call('get_login_info', {}, options);
    const status = await client.call('get_status', {}, options);
    if (status?.online !== true) fail('QQ_ASSETS_ACCOUNT_OFFLINE');
    return await captureQqAssets(client, { accountId: account, login, options, emojiCount });
  } finally { client.stop(); }
}

function validateList(value, checkId) {
  if (!LIST_STATUSES.includes(value?.status) || !Array.isArray(value.items) ||
      [value.sourceRows, value.invalidRows, value.duplicates].some(count => !Number.isSafeInteger(count) || count < 0) ||
      value.sourceRows !== value.items.length + value.invalidRows + value.duplicates ||
      (value.limit != null && (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 500)) ||
      (value.status === 'complete' && incompleteList(value.sourceRows, value.invalidRows, value.duplicates, value.limit)) ||
      (value.status === 'unavailable' && value.sourceRows !== 0)) fail('INVALID_QQ_ASSETS_SNAPSHOT');
  const ids = new Set();
  for (const item of value.items) {
    if (typeof item?.id !== 'string' || !checkId(item.id) || ids.has(item.id)) fail('INVALID_QQ_ASSETS_SNAPSHOT');
    ids.add(item.id);
  }
}

function validateSnapshot(value) {
  const profile = value?.profile;
  if (value?.schemaVersion !== 1 || !['basic', 'extended'].includes(profile?.status) ||
      typeof profile.id !== 'string' || !qqId(profile.id) || !profile.fields ||
      typeof profile.fields !== 'object' || Array.isArray(profile.fields)) fail('INVALID_QQ_ASSETS_SNAPSHOT');
  validateList(value.friends, qqId);
  validateList(value.groups, qqId);
  validateList(value.favoriteEmoji, id => EMOJI_ID.test(id));
}

function listSummary({ status, items, sourceRows, invalidRows, duplicates, limit }) {
  return { status, items: items.length, sourceRows, invalidRows, duplicates, ...(Number.isInteger(limit) ? { limit } : {}) };
}

export function summarizeQqAssets(snapshot) {
  validateSnapshot(snapshot);
  return { profile: { status: snapshot.profile.status, fields: PROFILE_FIELDS.filter(key => Object.hasOwn(snapshot.profile.fields, key)).length },
    friends: listSummary(snapshot.friends), groups: listSummary(snapshot.groups), favoriteEmoji: listSummary(snapshot.favoriteEmoji) };
}

function compareLists(baseline, candidate, comparableFields, includeDetails) {
  const result = { baseline: listSummary(baseline), candidate: listSummary(candidate), overlap: null };
  if (baseline.status === 'unavailable' || candidate.status === 'unavailable') {
    return includeDetails ? { ...result, differences: null } : result;
  }

  const byId = new Map(candidate.items.map(item => [item.id, item]));
  const observedBaselineOnly = [];
  const changed = [];
  const baselineOnlyFields = [];
  const candidateOnlyFields = [];
  for (const left of baseline.items) {
    const right = byId.get(left.id);
    if (!right) { observedBaselineOnly.push(left.id); continue; }
    byId.delete(left.id);
    const fields = comparableFields.filter(key => Object.hasOwn(left, key) && Object.hasOwn(right, key) && left[key] !== right[key]);
    const leftOnly = comparableFields.filter(key => Object.hasOwn(left, key) && !Object.hasOwn(right, key));
    const rightOnly = comparableFields.filter(key => !Object.hasOwn(left, key) && Object.hasOwn(right, key));
    if (fields.length) changed.push({ id: left.id, fields });
    if (leftOnly.length) baselineOnlyFields.push({ id: left.id, fields: leftOnly });
    if (rightOnly.length) candidateOnlyFields.push({ id: left.id, fields: rightOnly });
  }
  const shared = baseline.items.length - observedBaselineOnly.length;
  result.overlap = { shared, changed: changed.length, observedBaselineOnly: observedBaselineOnly.length,
    observedCandidateOnly: byId.size };
  result.fieldCoverage = { baselineOnlyItems: baselineOnlyFields.length, candidateOnlyItems: candidateOnlyFields.length };
  if (includeDetails) {
    result.differences = { observedBaselineOnly, observedCandidateOnly: [...byId.keys()], changed };
    result.fieldCoverageDetails = { baselineOnly: baselineOnlyFields, candidateOnly: candidateOnlyFields };
  }
  return result;
}

function emojiItemsByDigest(items) {
  const byDigest = new Map();
  const withoutDigest = [];
  for (const item of items) {
    const digest = typeof item.md5 === 'string' && MD5.test(item.md5) ? item.md5.toUpperCase() : null;
    if (!digest) { withoutDigest.push(item.id); continue; }
    const sameContent = byDigest.get(digest) ?? [];
    sameContent.push(item);
    byDigest.set(digest, sameContent);
  }
  return { byDigest, withoutDigest };
}

function pairEmojiDescriptions(baseline, candidate, onPair) {
  const remaining = new Map((candidate ?? []).map(item => [item.id, item]));
  const remapped = baseline.filter(left => {
    const right = remaining.get(left.id);
    if (!right) return true;
    remaining.delete(right.id);
    onPair(left, right);
    return false;
  });
  const byDescription = new Map();
  for (const item of remaining.values()) {
    if (typeof item.description !== 'string') continue;
    const matches = byDescription.get(item.description) ?? [];
    matches.push(item);
    byDescription.set(item.description, matches);
  }
  const baselineKnown = [];
  const baselineUnknown = [];
  for (const left of remapped) {
    if (typeof left.description !== 'string') { baselineUnknown.push(left); continue; }
    const right = byDescription.get(left.description)?.pop();
    if (!right) { baselineKnown.push(left); continue; }
    remaining.delete(right.id);
    onPair(left, right);
  }
  // Missing candidate data can account for an unmatched known description.
  // Prefer that uncertainty over reporting an unproven change across IDs.
  const candidateKnown = [];
  const candidateUnknown = [];
  for (const item of remaining.values()) {
    (typeof item.description === 'string' ? candidateKnown : candidateUnknown).push(item);
  }
  const left = baselineKnown.concat(baselineUnknown);
  const right = candidateUnknown.concat(candidateKnown);
  const count = Math.min(left.length, right.length);
  for (let index = 0; index < count; index++) onPair(left[index], right[index]);
  return { baselineOnly: left.slice(count), candidateOnly: right.slice(count) };
}

function compareEmojiContent(baseline, candidate, includeDetails) {
  if (baseline.status === 'unavailable' || candidate.status === 'unavailable') return { content: null, contentCoverage: null };
  const left = emojiItemsByDigest(baseline.items);
  const right = emojiItemsByDigest(candidate.items);
  const baselineOnly = [];
  const candidateOnly = [];
  const sameContentDifferentIds = [];
  const missingDescriptions = [];
  const changedDescriptions = [];
  let shared = 0;
  const onPair = (oldItem, newItem) => {
    shared++;
    const pair = { baselineId: oldItem.id, candidateId: newItem.id };
    if (oldItem.id !== newItem.id) sameContentDifferentIds.push(pair);
    if (typeof oldItem.description !== 'string') return;
    if (typeof newItem.description !== 'string') missingDescriptions.push(pair);
    else if (oldItem.description !== newItem.description) changedDescriptions.push(pair);
  };
  for (const [digest, items] of left.byDigest) {
    const unmatched = pairEmojiDescriptions(items, right.byDigest.get(digest), onPair);
    right.byDigest.delete(digest);
    for (const item of unmatched.baselineOnly) baselineOnly.push(item.id);
    for (const item of unmatched.candidateOnly) candidateOnly.push(item.id);
  }
  for (const remaining of right.byDigest.values()) for (const item of remaining) candidateOnly.push(item.id);
  return {
    content: { shared, observedBaselineOnly: baselineOnly.length, observedCandidateOnly: candidateOnly.length },
    contentCoverage: { baselineWithoutDigest: left.withoutDigest.length, candidateWithoutDigest: right.withoutDigest.length,
      sameContentDifferentIds: sameContentDifferentIds.length, missingDescriptions: missingDescriptions.length,
      changedDescriptions: changedDescriptions.length },
    ...(includeDetails ? { contentDifferences: { observedBaselineOnly: baselineOnly, observedCandidateOnly: candidateOnly,
      baselineWithoutDigest: left.withoutDigest, candidateWithoutDigest: right.withoutDigest,
      sameContentDifferentIds, missingDescriptions, changedDescriptions } } : {})
  };
}

function assessAssetComparison({ sameAccount, profile, friends, groups, favoriteEmoji }) {
  const blockers = [];
  if (!sameAccount) blockers.push('ACCOUNT_MISMATCH');
  if (profile.baseline !== 'extended' || profile.candidate !== 'extended' ||
      !profile.comparedFields || profile.observedBaselineOnly) blockers.push('PROFILE_INCOMPLETE');
  if (profile.changedFields) blockers.push('PROFILE_DIFFERENCE');
  for (const [name, list] of [['FRIENDS', friends], ['GROUPS', groups]]) {
    if (list.baseline.status !== 'complete' || list.candidate.status !== 'complete' || list.fieldCoverage?.baselineOnlyItems) {
      blockers.push(`${name}_INCOMPLETE`);
    }
    if (list.baseline.status === 'complete' && list.candidate.status === 'complete' &&
        (list.overlap.changed || list.overlap.observedBaselineOnly || list.overlap.observedCandidateOnly)) blockers.push(`${name}_DIFFERENCE`);
  }
  if (favoriteEmoji.baseline.status !== 'complete' || favoriteEmoji.candidate.status !== 'complete') {
    blockers.push('FAVORITE_EMOJI_INCOMPLETE');
  } else {
    const { baselineWithoutDigest, candidateWithoutDigest, missingDescriptions, changedDescriptions } = favoriteEmoji.contentCoverage;
    const { observedBaselineOnly, observedCandidateOnly } = favoriteEmoji.content;
    if (baselineWithoutDigest || candidateWithoutDigest) blockers.push('FAVORITE_EMOJI_DIGEST_UNVERIFIED');
    if (missingDescriptions) blockers.push('FAVORITE_EMOJI_DESCRIPTION_UNVERIFIED');
    if (changedDescriptions) blockers.push('FAVORITE_EMOJI_DESCRIPTION_DIFFERENCE');
    if (favoriteEmoji.baseline.items !== favoriteEmoji.candidate.items ||
        (!baselineWithoutDigest && !candidateWithoutDigest && (observedBaselineOnly || observedCandidateOnly))) {
      blockers.push('FAVORITE_EMOJI_CONTENT_DIFFERENCE');
    }
  }
  return { status: blockers.length ? 'blocked' : 'ready', blockers };
}

export function compareQqAssets(baseline, candidate, { includeDetails = false } = {}) {
  validateSnapshot(baseline);
  validateSnapshot(candidate);
  const left = baseline.profile.fields, right = candidate.profile.fields;
  const comparableFields = PROFILE_FIELDS.filter(key => Object.hasOwn(left, key) && Object.hasOwn(right, key));
  const changedFields = comparableFields.filter(key => left[key] !== right[key]);
  const observedBaselineOnly = PROFILE_FIELDS.filter(key => Object.hasOwn(left, key) && !Object.hasOwn(right, key));
  const observedCandidateOnly = PROFILE_FIELDS.filter(key => Object.hasOwn(right, key) && !Object.hasOwn(left, key));
  const comparison = {
    sameAccount: baseline.profile.id === candidate.profile.id,
    profile: { baseline: baseline.profile.status, candidate: candidate.profile.status, comparedFields: comparableFields.length,
      changedFields: changedFields.length, observedBaselineOnly: observedBaselineOnly.length,
      observedCandidateOnly: observedCandidateOnly.length,
      ...(includeDetails ? { differences: { changedFields, observedBaselineOnly, observedCandidateOnly } } : {}) },
    friends: compareLists(baseline.friends, candidate.friends, ['nickname', 'remark'], includeDetails),
    groups: compareLists(baseline.groups, candidate.groups, ['name', 'remark', 'description'], includeDetails),
    favoriteEmoji: { ...compareLists(baseline.favoriteEmoji, candidate.favoriteEmoji, ['md5', 'description'], includeDetails),
      ...compareEmojiContent(baseline.favoriteEmoji, candidate.favoriteEmoji, includeDetails) }
  };
  return { ...comparison, acceptance: assessAssetComparison(comparison) };
}
