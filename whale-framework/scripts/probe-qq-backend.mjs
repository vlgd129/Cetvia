import { parseArgs } from 'node:util';
import { OneBotClient } from '../src/channels/onebot-client.mjs';
import { captureQqAssets, compareQqAssets, summarizeQqAssets } from '../src/channels/qq-assets.mjs';
import { readQqAssetSnapshot } from '../src/channels/qq-asset-snapshot-file.mjs';
import { normalizeOneBotHistoryPage } from '../src/channels/private-history.mjs';

const QQ_ID = /^[1-9]\d{0,31}$/;
const TIMEOUT = 5000;
const SAFE_ERROR_CODES = new Set([
  'ACCOUNT_MISMATCH', 'API_REJECTED', 'APPLICATION_MISMATCH', 'APPLICATION_UNVERIFIED', 'ASYNC_RESULT',
  'CONNECTION_CHANGED', 'CONNECT_FAILED', 'CONNECT_TIMEOUT',
  'DISCONNECTED', 'HISTORY_SCOPE_MISMATCH', 'INVALID_APPLICATION_NAME', 'INVALID_EVENT', 'INVALID_HISTORY_ORDER', 'INVALID_HISTORY_PAGE',
  'INVALID_HISTORY_ROW', 'INVALID_QQ_ASSETS_PATH', 'INVALID_QQ_ASSETS_SNAPSHOT', 'INVALID_QQ_ASSETS_SNAPSHOT_FILE',
  'INVALID_RESPONSE', 'NOT_CONNECTED', 'QQ_ASSETS_PROFILE_MISMATCH', 'REQUEST_TIMEOUT', 'SOCKET_ERROR', 'STOPPED'
]);
const ASSET_ACTIONS = {
  get_stranger_info: 'profile', get_friend_list: 'friends', get_group_list: 'groups', fetch_custom_face_detail: 'favoriteEmoji'
};
const evidence = { liveSendVerified: false, mediaDeliveryVerified: false, productionSwitched: false };

function configuration(env, args) {
  const { values } = parseArgs({ args, options: {
    baseline: { type: 'string' }, 'require-match': { type: 'boolean', default: false },
    'history-count': { type: 'string', default: '10' }, 'emoji-count': { type: 'string', default: '300' }
  } });
  const { WHALE_ONEBOT_WS_URL: url, WHALE_ONEBOT_WS_TOKEN: accessToken, WHALE_ONEBOT_SELF_ID: accountId,
    WHALE_ONEBOT_EXPECT_APP: expectedApplication,
    WHALE_QQ_BACKEND_PRIVATE_ID: privateId = '', WHALE_QQ_BACKEND_GROUP_ID: groupId = '' } = env;
  const endpoint = new URL(url);
  const historyCount = values['history-count'];
  const emojiCount = values['emoji-count'];
  if (!['ws:', 'wss:'].includes(endpoint.protocol) || !['127.0.0.1', '[::1]'].includes(endpoint.hostname) ||
      endpoint.username || endpoint.password || endpoint.search || endpoint.hash ||
      !accessToken?.trim() || !QQ_ID.test(accountId ?? '') ||
      (privateId && (!QQ_ID.test(privateId) || privateId === accountId)) || (groupId && !QQ_ID.test(groupId)) ||
      !/^[1-9]\d?$/.test(historyCount) || Number(historyCount) > 20 ||
      !/^[1-9]\d{0,2}$/.test(emojiCount) || Number(emojiCount) > 500 ||
      (values['require-match'] && values.baseline === undefined)) throw new TypeError('Invalid QQ backend probe configuration');
  return { endpoint, accessToken, accountId, expectedApplication, privateId, groupId, historyCount: Number(historyCount),
    emojiCount: Number(emojiCount), baselinePath: values.baseline, requireMatch: values['require-match'] };
}

function checkFailure(error, fallback = 'CHECK_FAILED') {
  if (error?.code === 'API_REJECTED' && error.retcode === 1404) return { status: 'not-provided', code: 'ACTION_NOT_AVAILABLE' };
  return { status: 'confirmation-failed', code: SAFE_ERROR_CODES.has(error?.code) ? error.code : fallback };
}

function confirmed(extra = {}) { return { status: 'confirmed', ...extra }; }
function insufficient(code) { return { status: 'insufficient-sample', code }; }
function failed(code) { return { status: 'confirmation-failed', code }; }

async function read(client, action, params, options) {
  try { return { data: await client.call(action, params, options) }; }
  catch (error) { return { check: checkFailure(error) }; }
}

function matchesAccount(body, accountId) {
  const id = body?.user_id;
  return (typeof id === 'string' || Number.isSafeInteger(id)) && String(id) === accountId;
}

function listEvidence(list) {
  const count = list.items.length;
  if (list.status === 'unavailable' || list.invalidRows || list.duplicates) return failed('INVALID_ASSET_RESPONSE');
  if (list.status !== 'complete') return { ...insufficient('ASSET_LIMIT_REACHED'), items: count };
  return count ? confirmed({ items: count }) : { ...insufficient('EMPTY_ASSET_LIST'), items: 0 };
}

async function historyCheck(client, { accountId, kind, peer, limit, options }) {
  if (!peer) return insufficient('HISTORY_SCOPE_NOT_CONFIGURED');
  const privateChat = kind === 'private';
  const wirePeer = Number.isSafeInteger(Number(peer)) ? Number(peer) : peer;
  const result = await read(client, privateChat ? 'get_friend_msg_history' : 'get_group_msg_history',
    { [privateChat ? 'user_id' : 'group_id']: wirePeer, count: limit }, options);
  if (result.check) return result.check;
  try {
    const { packets, orderAmbiguous } = normalizeOneBotHistoryPage(result.data, { accountId, kind, peer, limit });
    if (!packets.length) return { ...insufficient('EMPTY_HISTORY'), messages: 0 };
    const identities = new Set(packets.map(({ identity }) => JSON.stringify([identity.direction, identity.messageId])));
    if (identities.size !== packets.length) return failed('DUPLICATE_HISTORY_MESSAGES');
    if (orderAmbiguous) return { ...insufficient('HISTORY_ORDER_AMBIGUOUS'), messages: packets.length };
    return confirmed({ messages: packets.length });
  } catch (error) { return checkFailure(error, 'INVALID_HISTORY_PAGE'); }
}

async function probe(settings, baseline) {
  const { endpoint, accessToken, accountId, expectedApplication, privateId, groupId, emojiCount, historyCount, requireMatch } = settings;
  const capabilities = Object.fromEntries(['account', 'online', 'oneBot11', 'profile', 'friends', 'groups', 'favoriteEmoji',
    'privateHistory', 'groupHistory'].map(name => [name, { status: 'not-checked' }]));
  if (expectedApplication !== undefined) capabilities.application = { status: 'not-checked' };
  let assetComparison = { status: 'not-checked', required: requireMatch };
  const report = () => {
    const ready = Object.values(capabilities).every(check => check.status === 'confirmed') &&
      (!requireMatch || assetComparison.status === 'ready');
    return { status: ready ? 'ready' : 'blocked', readOnly: true, applicationPinned: expectedApplication !== undefined,
      capabilities, assetComparison, ...evidence };
  };
  if (baseline && baseline.profile.id !== accountId) {
    assetComparison = { status: 'blocked', required: requireMatch, blockers: ['ACCOUNT_MISMATCH'] };
    return report();
  }

  const client = new OneBotClient({ connection: () => ({ url: endpoint.href, accessToken }), expectedSelfId: accountId, expectedApplication,
    readOnly: true, reconnect: false, connectTimeoutMs: TIMEOUT, requestTimeoutMs: TIMEOUT });
  try {
    try { await client.start(); } catch (error) {
      const key = ['APPLICATION_MISMATCH', 'APPLICATION_UNVERIFIED'].includes(error?.code) ? 'application' : 'account';
      capabilities[key] = checkFailure(error, 'CONNECT_FAILED');
      return report();
    }
    if (expectedApplication !== undefined) {
      // In pinned mode the client verifies both app_name and OneBot 11 before it opens the connection to callers.
      capabilities.application = confirmed();
      capabilities.oneBot11 = confirmed();
    }
    const options = { connectionGeneration: client.connectionGeneration };
    const login = await read(client, 'get_login_info', {}, options);
    capabilities.account = login.check ?? (matchesAccount(login.data, accountId) ? confirmed() : failed('ACCOUNT_MISMATCH'));
    if (capabilities.account.status !== 'confirmed') return report();

    const status = await read(client, 'get_status', {}, options);
    const { online, good } = status.data ?? {};
    if (status.check) capabilities.online = status.check;
    else if (typeof online !== 'boolean' || typeof good !== 'boolean') capabilities.online = failed('INVALID_ONLINE_STATUS');
    else if (!online || !good) capabilities.online = failed(online ? 'RECEIVE_DEGRADED' : 'ACCOUNT_OFFLINE');
    else capabilities.online = confirmed();
    if (online !== true) return report();

    if (expectedApplication === undefined) {
      const version = await read(client, 'get_version_info', {}, options);
      capabilities.oneBot11 = version.check ?? (['11', 'v11'].includes(String(version.data?.protocol_version).toLowerCase())
        ? confirmed() : failed('ONEBOT_11_UNVERIFIED'));
    }

    const reads = {};
    let snapshot;
    try {
      snapshot = await captureQqAssets(client, { accountId, login: login.data, options, emojiCount,
        async readOptional(source, action, params, requestOptions) {
          const result = await read(source, action, params, requestOptions);
          if (result.check || result.data == null) reads[ASSET_ACTIONS[action]] = result.check ?? failed('INVALID_ASSET_RESPONSE');
          return result.data ?? null;
        } });
    } catch (error) {
      if (error?.code === 'QQ_ASSETS_PROFILE_MISMATCH') capabilities.profile = checkFailure(error);
      else capabilities.account = checkFailure(error);
      return report();
    }
    const profile = summarizeQqAssets(snapshot).profile;
    capabilities.profile = reads.profile ?? (profile.status === 'extended' && profile.fields
      ? confirmed({ fields: profile.fields }) : insufficient('PROFILE_FIELDS_UNVERIFIED'));
    for (const name of ['friends', 'groups', 'favoriteEmoji']) capabilities[name] = reads[name] ?? listEvidence(snapshot[name]);

    const context = { accountId, limit: historyCount, options };
    capabilities.privateHistory = await historyCheck(client, { ...context, kind: 'private', peer: privateId });
    capabilities.groupHistory = await historyCheck(client, { ...context, kind: 'group', peer: groupId });
    const after = await read(client, 'get_login_info', {}, options);
    if (after.check || !matchesAccount(after.data, accountId) || client.connectionGeneration !== options.connectionGeneration) {
      capabilities.account = after.check ?? failed('ACCOUNT_MISMATCH');
    } else if (baseline) {
      assetComparison = { ...compareQqAssets(baseline, snapshot).acceptance, required: requireMatch };
    }
    return report();
  } finally { client.stop(); }
}

try {
  const settings = configuration(process.env, process.argv.slice(2));
  let baseline = null;
  if (settings.baselinePath !== undefined) {
    baseline = await readQqAssetSnapshot(settings.baselinePath);
    summarizeQqAssets(baseline);
  }
  const report = await probe(settings, baseline);
  console.log(JSON.stringify(report, null, 2));
  if (report.status !== 'ready') process.exitCode = 2;
} catch (error) {
  const check = checkFailure(error, 'INVALID_QQ_BACKEND_PROBE_CONFIGURATION');
  console.error(JSON.stringify({ status: 'failed', code: check.code, readOnly: true, ...evidence }));
  process.exitCode = 1;
}
