import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createExistingBridgeDialogue } from './existing-bridge.mjs';

const owner = 810061;
const token = 'synthetic-existing-token';
const nextToken = 'synthetic-updated-token';
const origin = 'http://127.0.0.1:3100';
const health = '/api/panel/conn';
const notify = '/api/console/notify-ai';
const turnRoute = '/api/console/turn-state';
const historyRoute = '/api/console/messages';
const line = (text, role = 'assistant', metadata = {}) => JSON.stringify({ role, text, at: 1795780000000, ...metadata }) + '\n';
const json = (data, status = 200) => Response.json(data, { status });

async function fixture(t, hooks) {
  const parent = await realpath(tmpdir());
  const root = await mkdtemp(path.join(parent, 'cetvia-existing-bridge-'));
  assert.match(path.relative(parent, await realpath(root)), /^cetvia-existing-bridge-[^\\/]+$/);
  t.after(async () => {
    assert.match(path.relative(parent, await realpath(root)), /^cetvia-existing-bridge-[^\\/]+$/);
    await rm(root, { recursive: true, force: true });
  });
  const bridgeConfig = path.join(root, 'config.json');
  const chatLog = path.join(root, 'chat.jsonl');
  await writeFile(bridgeConfig, JSON.stringify({ ownerQQ: owner, consoleToken: token }));
  const config = { origin, bridgeConfig, chatLog };
  const turn = { state: 'delivered', calls: [], response: undefined };
  const history = { rows: [], calls: [], status: 200 };
  const fetchImpl = hooks?.fetchImpl ?? fetch;
  return { config, root, turn, history, dialogue: createExistingBridgeDialogue(config, { ...hooks, fetchImpl: (url, options) => {
    if (url.pathname === historyRoute) {
      history.calls.push({ url: url.href, options });
      assert.equal(url.searchParams.get('key'), 'private:' + owner);
      assert.equal(url.searchParams.get('limit'), '200');
      assert.ok([token, nextToken].includes(options.headers['x-console-token']));
      assert.equal(options.redirect, 'error');
      return json({ ok: history.status === 200, messages: history.rows }, history.status);
    }
    if (url.pathname === turnRoute) {
      turn.calls.push({ url: url.href, options });
      return turn.response ?? json({ ok: true, key: 'private:' + owner, state: turn.state });
    }
    return fetchImpl(url, options);
  } }) };
}

test('existing turn state is authenticated, scoped to the configured owner and reports all three states', async t => {
  const { dialogue, turn } = await fixture(t, { fetchImpl: url => {
    assert.equal(url.pathname, health);
    return json({ ok: true, bridge: true, dshReady: true });
  } });
  for (const state of ['delivered', 'thinking', 'channel_down', 'delivered']) {
    turn.state = state;
    const result = await dialogue.state();
    assert.equal(result.turnState, state);
    assert.equal(result.connected, state !== 'channel_down');
    assert.doesNotMatch(JSON.stringify(result), /synthetic|private:810061/);
  }
  assert.equal(turn.calls.length, 4);
  for (const call of turn.calls) {
    assert.equal(new URL(call.url).searchParams.get('key'), 'private:' + owner);
    assert.equal(call.options.headers['x-console-token'], token);
    assert.equal(call.options.redirect, 'error');
  }
  turn.response = json({ ok: true, key: 'private:99999', state: 'delivered' });
  assert.equal((await dialogue.state()).turnState, 'channel_down');
  turn.response = json({ ok: false }, 401);
  assert.equal((await dialogue.state()).error, 'CHAT_BRIDGE_AUTH_FAILED');
});

test('existing bridge sends exactly one owner-private notify and observes a correlated HTTP history reply', async t => {
  const calls = [];
  const { config, dialogue, history } = await fixture(t, { fetchImpl: (url, options) => {
    calls.push([url.origin, url.pathname, options.headers['x-console-token'], options.body && JSON.parse(options.body)]);
    if (url.pathname === health) return json({ ok: true, bridge: true, dshReady: true });
    assert.equal(url.pathname, notify);
    return json({ ok: true, key: 'private:' + owner, sessionId: 'internal-session', requestId: 'console-turn-1' });
  } });
  await writeFile(config.chatLog, line('之前的回复'));
  history.rows.push({ id: 'old-qq', role: 'assistant', text: '之前的回复', source: { channel: 'qq' } });
  const before = await dialogue.state();
  assert.deepEqual(before.messages, []);
  assert.equal(before.historyUnscoped, true);
  assert.equal((await dialogue.state()).setupReady, false);
  await dialogue.send('从 Cetvia 来');
  assert.equal((await dialogue.state()).delivery, 'awaiting-log');
  assert.equal((await dialogue.state()).delivery, 'awaiting-log');
  history.rows.push({ id: 'console-reply', role: 'assistant', text: '小鲸🐋看到了',
    source: { channel: 'console' }, requestId: 'console-turn-1' });
  const observed = await dialogue.state();
  assert.equal(observed.delivery, 'reply-observed');
  assert.deepEqual(observed.messages.map(row => row.text), ['小鲸🐋看到了']);
  assert.deepEqual(calls.filter(call => call[1] !== health), [
    [origin, notify, token, { key: 'private:' + owner, message: '从 Cetvia 来', replyTo: 'console' }]
  ]);
  assert.ok(calls.every(call => call[0] === origin));
  assert.doesNotMatch(JSON.stringify(observed), /internal-session|synthetic-existing-token/);
  assert.equal(await readFile(config.chatLog, 'utf8'), line('之前的回复'));
  await dialogue.close();
  assert.equal((await dialogue.state()).connected, false);
  await assert.rejects(dialogue.send('关闭后不发'), { code: 'CHAT_UNAVAILABLE' });
});

test('only a receipt attributed to this owner and assistant request is returned in panel history', async t => {
  const { dialogue, history } = await fixture(t, { fetchImpl: () => json({ ok: true, bridge: true, dshReady: true }) });
  const requestId = 'c4925c3a-12f3-4f37-8617-8ba02420ae39';
  const item = { name: 'dy_search', status: 'done', count: 3, arguments: 'private-input' };
  const row = { role: 'assistant', text: '合成回复', key: 'private:' + owner,
    source: { channel: 'console', rpcId: requestId }, requestId, toolReceipts: [item] };
  history.rows.push({ ...row, id:'valid' }, { ...row, id:'other-owner', key:'private:99999' },
    { ...row, id:'other-rpc', source:{ channel:'console', rpcId:'different' } },
    { ...row, id:'user-row', role:'user' });
  const { messages } = await dialogue.state();
  assert.deepEqual(messages.find(m => m.id === 'valid').toolReceipts, [{ name:'dy_search', status:'done', count:3 }]);
  assert.ok(messages.filter(m => m.id !== 'valid').every(m => !m.toolReceipts));
  assert.ok(!JSON.stringify(messages).includes('private-input'));
});

test('existing bridge hides unscoped QQ rows and requires request correlation for reply status', async t => {
  let now = 1000;
  const { config, dialogue, history } = await fixture(t, { now: () => now, waitMs: 10, fetchImpl: url => {
    if (url.pathname === health) return json({ ok: true, bridge: true, dshReady: true });
    return json({ ok: true, key: 'private:' + owner, sessionId: 'internal-session' });
  } });
  await writeFile(config.chatLog, line('QQ 旧消息', 'user') + line('QQ 旧回复'));
  history.rows.push({ id: 'old-qq', role: 'assistant', text: 'QQ 旧回复', source: { channel: 'qq' } });
  const before = await dialogue.state();
  assert.deepEqual(before.messages, []);
  assert.equal(before.historyUnscoped, true);
  await dialogue.send('控制台消息');
  history.rows.push({ id: 'new-qq', role: 'assistant', text: 'QQ 新回复', source: { channel: 'qq' } });
  now += 11;
  const after = await dialogue.state();
  assert.deepEqual(after.messages, []);
  assert.equal(after.delivery, 'accepted-no-reply');
  assert.equal(after.historyUnscoped, true);
});

test('the retained HTTP delivery patch observes a new explicitly console-scoped row even without requestId', async t => {
  let now = 1000;
  const { dialogue, history } = await fixture(t, { now: () => now, waitMs: 10, fetchImpl: url => {
    if (url.pathname === health) return json({ ok: true, bridge: true, dshReady: true });
    return json({ ok: true, key: 'private:' + owner, sessionId: 'internal-session' });
  } });
  await dialogue.send('控制台消息');
  history.rows.push({ id: 'uncorrelated', role: 'assistant', text: '有 console 来源但无回合编号', source: 'console' });
  now += 11;
  const after = await dialogue.state();
  assert.deepEqual(after.messages.map(row => row.text), ['有 console 来源但无回合编号']);
  assert.equal(after.delivery, 'reply-observed');
});

test('existing bridge distinguishes offline, missing DSH, failed auth and busy-without-reply', async t => {
  let mode = 'offline';
  let now = 1000;
  let posts = 0;
  const { config, root, dialogue } = await fixture(t, { now: () => now, fetchImpl: (url, options) => {
    if (mode === 'offline') throw new TypeError('fixture offline');
    if (mode === 'unauthorized') return json({ ok: false }, 401);
    if (url.pathname === health) {
      if (mode === 'online') assert.equal(options.headers['x-console-token'], nextToken);
      return json({ ok: true, bridge: true, dshReady: mode !== 'no-dsh' });
    }
    assert.equal(url.pathname, notify);
    posts++;
    return json({ ok: true, key: 'private:' + owner });
  } });
  assert.equal((await dialogue.state()).error, 'CHAT_BRIDGE_OFFLINE');
  await assert.rejects(dialogue.send('离线'), { code: 'CHAT_BRIDGE_OFFLINE' });
  mode = 'no-dsh';
  assert.equal((await dialogue.state()).error, 'CHAT_DSH_OFFLINE');
  await assert.rejects(dialogue.send('服务未就绪'), { code: 'CHAT_DSH_OFFLINE' });
  mode = 'unauthorized';
  assert.equal((await dialogue.state()).error, 'CHAT_BRIDGE_AUTH_FAILED');
  await assert.rejects(dialogue.send('无令牌'), { code: 'CHAT_BRIDGE_AUTH_FAILED' });
  mode = 'online';
  await writeFile(config.bridgeConfig, JSON.stringify({ ownerQQ: '0' + owner }));
  await mkdir(path.join(root, 'state'));
  await writeFile(path.join(root, 'state', 'console-token'), nextToken);
  assert.equal((await dialogue.state()).connected, true);
  await dialogue.send('忙时送达');
  await assert.rejects(dialogue.send('不重复发'), { code: 'CHAT_BUSY' });
  now += 30_000;
  assert.equal((await dialogue.state()).delivery, 'accepted-no-reply');
  await dialogue.send('下一条允许');
  assert.equal(posts, 2);
});

test('existing bridge restricts conversation target and never falls back to local history on HTTP failure', async t => {
  const { config, dialogue, history } = await fixture(t, { fetchImpl: url => {
    assert.equal(url.pathname, health);
    return json({ ok: true, bridge: true, dshReady: true });
  } });
  const wrongOwner = createExistingBridgeDialogue({ ...config, key: 'private:99999' }, {
    fetchImpl: () => assert.fail('wrong owner must not make any bridge request')
  });
  assert.equal((await wrongOwner.state()).error, 'CHAT_NOT_CONFIGURED');
  // The retained HTTP-history patch checks scoped history before delivering;
  // configuration rejection is safely surfaced as unavailable history here.
  await assert.rejects(wrongOwner.send('目标不符'), { code: 'CHAT_HISTORY_UNAVAILABLE' });
  await writeFile(config.chatLog, line('不应读取的数据', 'assistant', { source: 'console' }));
  history.status = 503;
  const state = await dialogue.state();
  assert.equal(state.error, 'CHAT_HISTORY_UNAVAILABLE');
  assert.deepEqual(state.messages, []);
  await assert.rejects(dialogue.send('拒绝写入或读取'), { code: 'CHAT_HISTORY_UNAVAILABLE' });
  history.status = 200;
  assert.equal((await dialogue.state()).connected, true);
  assert.equal(await readFile(config.chatLog, 'utf8'), line('不应读取的数据', 'assistant', { source: 'console' }));
  assert.throws(() => createExistingBridgeDialogue({ ...config, chatLog: path.join(path.dirname(config.chatLog), 'memory.db') }), { code: 'CHAT_NOT_CONFIGURED' });
});

test('existing bridge treats POST with lost acknowledgement as uncertain and never resends it', async t => {
  let posts = 0;
  let now = 100;
  const { dialogue } = await fixture(t, { now: () => now, fetchImpl: url => {
    if (url.pathname === health) return json({ ok: true, bridge: true, dshReady: true });
    posts++;
    throw new Error('connection lost after possible delivery');
  } });
  await assert.rejects(dialogue.send('已投递与否不确定'), { code: 'CHAT_OUTCOME_UNKNOWN' });
  await assert.rejects(dialogue.send('立刻再试被拒'), { code: 'CHAT_BUSY' });
  now += 30_000;
  assert.equal((await dialogue.state()).error, 'CHAT_OUTCOME_UNKNOWN');
  assert.equal(posts, 1);
});
