import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { probeNapCat } from '../src/channels/napcat-probe.mjs';
import { oneBotGateway } from './fixtures/onebot-gateway.mjs';

const version = '4.18.41';
const token = 'fixture-secret';
const accountId = '9000';
const peerId = '123';
const privateText = 'fixture-private-text';
const privatePath = 'D:/fixture-private/voice.silk';
const privateImageUrl = 'https://example.invalid/private-image.png';
const setupActions = ['get_version_info', 'get_login_info', 'get_status'];

function succeed(respond, data) {
  respond({ status: 'ok', retcode: 0, data });
  return true;
}

function napCatGateway(t, onAction) {
  return oneBotGateway(t, { onAction(packet, respond) {
    if (onAction?.(packet, respond)) return true;
    if (packet.action === 'get_version_info') {
      return succeed(respond, { app_name: 'NapCat.Onebot', protocol_version: 'v11', app_version: version });
    }
    if (packet.action === 'get_login_info') {
      return succeed(respond, { user_id: Number(accountId), nickname: 'fixture-private-nickname' });
    }
    return false;
  } });
}

function options(gateway, extra = {}) {
  return { url: gateway.url, accessToken: token, accountId, peerId, ...extra };
}

function row(messageId, message, extra = {}) {
  return {
    self_id: Number(accountId), user_id: Number(peerId), time: 1795600000,
    message_id: messageId, message_seq: messageId, real_id: messageId, real_seq: '5',
    message_type: 'private', post_type: 'message', sub_type: 'friend',
    sender: { user_id: Number(peerId), nickname: 'fixture-private-nickname', card: '' },
    message, message_format: typeof message === 'string' ? 'string' : 'array',
    raw_message: privateText, font: 14, ...extra
  };
}

function forward(id, content) {
  return { type: 'forward', data: content === undefined ? { id } : { id, content } };
}

function totals(seen, usable = seen) {
  return { seen, usable };
}

function assertRedacted(result, ...additionalValues) {
  const json = typeof result === 'string' ? result : JSON.stringify(result);
  for (const value of [token, accountId, peerId, privateText, privatePath, privateImageUrl,
    'fixture-private-nickname', ...additionalValues]) {
    assert.ok(!json.includes(value), 'the report excludes private gateway data');
  }
}

test('NapCat history keeps media statistics and resolves at most three distinct forward IDs as exact strings', async t => {
  const ids = ['9007199254740993', '9007199254740995', '9007199254740997', '9007199254740999'];
  const nested = row(441, [{ type: 'text', data: { text: privateText } }]);
  const history = [
    row(-2147483648, [
      { type: 'reply', data: { id: '-338374905' } },
      { type: 'image', data: { file: 'private.png', url: privateImageUrl, sub_type: 0, file_size: '10842', summary: '' } },
      { type: 'record', data: { file: 'fixture-opaque-voice-id', path: privatePath, file_size: '5900' } },
      forward('9007199254741001', [nested]),
      { type: 'text', data: { text: privateText } }
    ]),
    row(402, [forward(ids[0]), forward(ids[0]), forward(ids[1])]),
    row(403, [forward(ids[2]), forward(ids[3])]),
    row(404, '[CQ:reply,id=-338374905][CQ:image,file=private.png]'),
    row('9007199254740979', [null])
  ];
  const gateway = await napCatGateway(t, (packet, respond) => {
    if (packet.action === 'get_friend_msg_history') return succeed(respond, { messages: history });
    if (packet.action === 'get_forward_msg') {
      if (packet.params.message_id === ids[1]) {
        respond({ status: 'failed', retcode: 1200, message: `${privateText} ${privatePath}`, data: null });
        return true;
      }
      return succeed(respond, { messages: [nested] });
    }
    return false;
  });

  const result = await probeNapCat(options(gateway, { historyCount: history.length, checkForwards: true }));

  assert.deepEqual(result, {
    status: 'checked', gateway: { version, online: true, good: true },
    history: {
      status: 'checked', messages: 5, usableMessageIds: 4, arrayMessages: 4, stringMessages: 1, invalidMessages: 1,
      segments: { reply: totals(1), image: totals(1), record: totals(1), forward: totals(6) },
      inlineForwards: 1
    },
    live: null,
    forwardLookup: { requested: 3, resolved: 2, unavailable: 1 }
  });
  assert.deepEqual(gateway.actions.map(({ action, params }) => ({ action, params })), [
    ...setupActions.map(action => ({ action, params: {} })),
    { action: 'get_friend_msg_history', params: { user_id: peerId, count: 5, disable_get_url: true, parse_mult_msg: true } },
    ...ids.slice(0, 3).map(message_id => ({ action: 'get_forward_msg', params: { message_id } }))
  ]);
  assertRedacted(result, ...ids, 'fixture-opaque-voice-id', '-338374905', '-2147483648', '9007199254740979');
});

test('NapCat live input accepts the peer as target and filters other conversations', async t => {
  let gateway;
  let broadcast;
  t.after(() => clearTimeout(broadcast));
  gateway = await napCatGateway(t, (packet, respond) => {
    if (packet.action !== 'get_status') return false;
    broadcast = setTimeout(() => {
      gateway.broadcast(row(501, [forward('9007199254741003')], { target_id: Number(peerId) }));
      gateway.broadcast(row(502, [{ type: 'reply', data: { id: '45' } }], {
        user_id: 456, target_id: 456, sender: { user_id: 456 }
      }));
    }, 120);
    return succeed(respond, { online: true, good: true });
  });

  const result = await probeNapCat(options(gateway, { listenSeconds: 1 }));

  assert.deepEqual(result.live, {
    status: 'checked', messages: 1, usableMessageIds: 1, arrayMessages: 1, stringMessages: 0, invalidMessages: 0,
    segments: { reply: totals(0), image: totals(0), record: totals(0), forward: totals(1) }, inlineForwards: 0
  });
  assert.equal(result.history, null);
  assert.equal(result.forwardLookup, null);
  assert.deepEqual(gateway.actions.map(({ action }) => action), setupActions);
  assertRedacted(result, '9007199254741003');
});

test('NapCat probe rejects invalid endpoints, unexpected providers and mismatched logins before reading history', async t => {
  const unexpected = await napCatGateway(t, (packet, respond) => {
    if (packet.action !== 'get_version_info') return false;
    return succeed(respond, { app_name: 'Another Gateway', protocol_version: 'v11', app_version: version });
  });
  await assert.rejects(probeNapCat(options(unexpected, { url: unexpected.url.replace('ws:', 'http:') })), {
    code: 'INVALID_NAPCAT_ENDPOINT'
  });
  for (const pathname of ['/api', '/api/']) {
    await assert.rejects(probeNapCat(options(unexpected, { url: new URL(pathname, unexpected.url).href, listenSeconds: 1 })), {
      code: 'INVALID_NAPCAT_ENDPOINT'
    });
  }
  assert.deepEqual(unexpected.upgrades, []);
  await assert.rejects(probeNapCat(options(unexpected, { historyCount: 2 })), { code: 'UNEXPECTED_NAPCAT_GATEWAY' });
  assert.deepEqual(unexpected.actions.map(({ action }) => action), ['get_version_info']);

  const otherAccount = await napCatGateway(t, (packet, respond) => {
    if (packet.action !== 'get_login_info') return false;
    return succeed(respond, { user_id: 9001, nickname: 'fixture-private-nickname' });
  });
  await assert.rejects(probeNapCat(options(otherAccount, { historyCount: 2 })), { code: 'ACCOUNT_MISMATCH' });
  assert.deepEqual(otherAccount.actions.map(({ action }) => action), ['get_version_info', 'get_login_info']);
});

test('NapCat probe rejects history rows from a different peer before checking forwards', async t => {
  const gateway = await napCatGateway(t, (packet, respond) => {
    if (packet.action !== 'get_friend_msg_history') return false;
    return succeed(respond, { messages: [row(601, [forward('9007199254741005')], {
      user_id: 456, sender: { user_id: 456 }
    })] });
  });

  await assert.rejects(probeNapCat(options(gateway, { historyCount: 2, checkForwards: true })), {
    code: 'HISTORY_SCOPE_MISMATCH'
  });
  assert.deepEqual(gateway.actions.map(({ action }) => action), [...setupActions, 'get_friend_msg_history']);
});

test('NapCat CLI reads the configured gateway and writes only a redacted summary', async t => {
  const gateway = await napCatGateway(t, (packet, respond) => {
    if (packet.action !== 'get_friend_msg_history') return false;
    return succeed(respond, { messages: [row(701, '[CQ:record,file=fixture-opaque-voice-id]')] });
  });
  const cli = fileURLToPath(new URL('../scripts/probe-napcat.mjs', import.meta.url));
  const { stdout } = await promisify(execFile)(process.execPath, [cli, '--history', '2'], {
    env: {
      ...process.env, WHALE_NAPCAT_WS_URL: gateway.url, WHALE_NAPCAT_WS_TOKEN: token,
      WHALE_NAPCAT_SELF_ID: accountId, WHALE_NAPCAT_PEER_ID: peerId
    },
    timeout: 5000
  });
  const result = JSON.parse(stdout);
  assert.deepEqual(result.gateway, { version, online: true, good: true });
  assert.equal(result.history.stringMessages, 1);
  assert.equal(result.forwardLookup, null);
  assert.deepEqual(gateway.upgrades, [{ tokenMatched: true }]);
  assert.deepEqual(gateway.actions.map(({ action }) => action), [...setupActions, 'get_friend_msg_history']);
  assertRedacted(stdout, 'fixture-opaque-voice-id');
});
