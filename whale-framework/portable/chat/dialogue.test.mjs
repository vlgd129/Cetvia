import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { appendFile, mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createDshDialogue } from './dialogue.mjs';
import { startChatServer } from './server.mjs';

const fixtureToken = 'synthetic-chat-token-A';
const owner = '810061';
const notify = '/api/console/notify-ai';
const conn = '/api/panel/conn';
const json = (role, text, metadata = {}) => JSON.stringify({ role, text, at: 1795780000000, ...metadata }) + '\n';

async function setup(t, handleSend, clock = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'whale-chat-test-'));
  const tokenFile = path.join(root, 'state', 'console-token');
  const bridgeConfig = path.join(root, 'config.json');
  const historyFile = path.join(root, 'chat.jsonl');
  await mkdir(path.dirname(tokenFile));
  await writeFile(tokenFile, fixtureToken);
  await writeFile(bridgeConfig, JSON.stringify({ ownerQQ: Number(owner) }));
  const requests = [];
  const server = createServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    const call = { method: req.method, url: req.url, token: req.headers['x-console-token'], data: input && JSON.parse(input) };
    requests.push(call);
    const respond = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === conn) respond(200, { ok: true, bridge: true });
    else if (req.url === notify) await handleSend(call, respond);
    else respond(404, { ok: false });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const stop = () => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
  t.after(async () => {
    if (server.listening) await stop();
    const target = await realpath(root);
    assert.match(path.relative(await realpath(tmpdir()), target), /^whale-chat-test-[^\\/]+$/);
    await rm(target, { recursive: true, force: true });
  });
  const baseUrl = 'http://127.0.0.1:' + server.address().port;
  return { requests, tokenFile, bridgeConfig, historyFile, stop,
    dialogue: createDshDialogue({ baseUrl, bridgeConfig, historyFile }, clock) };
}

test('bridge absent and missing settings produce clear errors without a fallback reply', async t => {
  const { dialogue, stop } = await setup(t, () => assert.fail('unexpected send'));
  await stop();
  assert.deepEqual(await dialogue.state(), {
    connected: false, busy: false, messages: [], error: 'CHAT_BRIDGE_OFFLINE'
  });
  await assert.rejects(dialogue.send('测试'), { code: 'CHAT_BRIDGE_OFFLINE' });
  assert.equal((await createDshDialogue().state()).error, 'CHAT_NOT_CONFIGURED');
  assert.throws(() => createDshDialogue({ baseUrl: 'https://example.invalid:3100', bridgeConfig: path.join(tmpdir(), 'unused.json') }),
    { code: 'CHAT_NOT_CONFIGURED' });
});

test('notify-ai 200 is acceptance and a complete appended line reaches the unlocked page', async t => {
  const { dialogue, historyFile, requests, tokenFile } = await setup(t, (call, respond) => {
    respond(200, { ok: true, key: 'private:' + owner, sessionId: 'fixture-only', requestId: 'console-turn-1' });
  });
  await writeFile(historyFile, json('assistant', '已有回复'));
  const code = 'synthetic-unlock';
  const api = await startChatServer({ port: 0, code, dialogue });
  t.after(() => api.close());
  const url = new URL(api.url);
  const post = (suffix, body, cookie) => fetch(new URL(suffix, url), {
    method: 'POST', headers: { origin: url.origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body)
  });
  const unlock = await post('api/unlock', { code });
  const cookie = unlock.headers.get('set-cookie').split(';')[0];
  const state = () => fetch(new URL('api/state', url), { headers: { cookie } }).then(response => response.json());
  assert.equal((await state()).messages.length, 1);
  await writeFile(tokenFile, 'synthetic-chat-token-B');
  const accepted = await post('api/send', { text: '你好小鲸' }, cookie);
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { ok: true });
  const waiting = await state();
  assert.equal(waiting.busy, true);
  assert.equal(waiting.delivery, 'awaiting-log');
  assert.equal(waiting.messages.length, 1);
  const answer = json('assistant', '新增回复', { source: { kind: 'console', rpcId: 'console-turn-1' } });
  await appendFile(historyFile, answer.slice(0, -1));
  assert.equal((await state()).messages.length, 1);
  await appendFile(historyFile, '\n');
  const done = await state();
  assert.equal(done.busy, false);
  assert.equal(done.delivery, 'reply-observed');
  assert.deepEqual(done.messages.map(row => row.text), ['已有回复', '新增回复']);
  const posts = requests.filter(item => item.method === 'POST');
  assert.deepEqual(posts, [{ method: 'POST', url: notify, token: 'synthetic-chat-token-B',
    data: { key: 'private:' + owner, message: '你好小鲸', replyTo: 'console' } }]);
  assert.ok(requests.filter(item => item.method === 'GET').every(item => item.url === conn));
  assert.doesNotMatch(JSON.stringify(done), /synthetic|sessionId|private:/);
});

test('unknown sends never retry and a newly observed assistant row acknowledges the next accepted turn', async t => {
  let now = 100, accepted = false;
  const { dialogue, requests, historyFile } = await setup(t, (_, respond) => {
    if (accepted) respond(200, { ok: true });
    else respond(200, {});
  }, { now: () => now, waitMs: 1000 });
  await writeFile(historyFile, json('assistant', '旧回复'));
  const first = assert.rejects(dialogue.send('第一句'), { code: 'CHAT_OUTCOME_UNKNOWN' });
  await assert.rejects(dialogue.send('同时发送'), { code: 'CHAT_BUSY' });
  await first;
  assert.equal((await dialogue.state()).busy, true);
  now += 1100;
  assert.equal((await dialogue.state()).error, 'CHAT_OUTCOME_UNKNOWN');
  assert.equal(requests.filter(item => item.method === 'POST').length, 1);
  accepted = true;
  await dialogue.send('第二句');
  await rename(historyFile, historyFile + '.old');
  await writeFile(historyFile, json('assistant', '轮换后的存档'));
  const observed = await dialogue.state();
  assert.equal(observed.busy, false);
  assert.equal(observed.delivery, 'reply-observed');
  assert.equal(observed.messages.at(-1).text, '轮换后的存档');
  now += 1100;
  const delivered = await dialogue.state();
  assert.equal(delivered.delivery, 'reply-observed');
  assert.equal(delivered.busy, false);
  assert.equal(delivered.error, undefined);
  assert.equal(requests.filter(item => item.method === 'POST').length, 2);
});

test('200 without an assistant line clears the wait as delivered and allows one new submit', async t => {
  let now = 1000;
  let status = 200;
  const { dialogue, historyFile, requests } = await setup(t, (_, respond) => {
    respond(status, status === 200 ? { ok: true } : { ok: false, error: 'fixture rejection' });
  }, { now: () => now });
  const api = await startChatServer({ port: 0, code: 'synthetic-unlock', dialogue });
  t.after(() => api.close());
  const url = new URL(api.url);
  const post = (suffix, body, cookie) => fetch(new URL(suffix, url), {
    method: 'POST', headers: { origin: url.origin, 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    body: JSON.stringify(body)
  });
  const unlock = await post('api/unlock', { code: 'synthetic-unlock' });
  const cookie = unlock.headers.get('set-cookie').split(';')[0];
  const send = text => post('api/send', { text }, cookie);
  const state = () => fetch(new URL('api/state', url), { headers: { cookie } }).then(response => response.json());
  await writeFile(historyFile, json('assistant', '之前的回复'));
  assert.equal((await send('被当前回合吸收')).status, 200);
  assert.equal((await send('过早重复提交')).status, 409);
  assert.equal((await state()).delivery, 'awaiting-log');
  await appendFile(historyFile, json('user', '其他窗口的用户文字'));
  now += 29_999;
  const beforeDeadline = await state();
  assert.equal(beforeDeadline.delivery, 'awaiting-log');
  assert.equal(beforeDeadline.busy, true);
  now += 1;
  const result = await state();
  assert.equal(result.delivery, 'accepted-no-reply');
  assert.equal(result.busy, false);
  assert.equal(result.error, undefined);
  assert.equal(requests.filter(row => row.method === 'POST').length, 1);
  await appendFile(historyFile, json('assistant', '较迟的记录'));
  assert.equal((await state()).delivery, 'reply-observed');

  assert.equal((await send('下一条也被吸收')).status, 200);
  now += 30_000;
  assert.equal((await state()).delivery, 'accepted-no-reply');
  status = 403;
  const rejected = await send('没有新回复也能再发');
  assert.equal(rejected.status, 409);
  assert.deepEqual(await rejected.json(), { ok: false, code: 'CHAT_BRIDGE_REJECTED' });
  assert.equal((await state()).delivery, undefined);
  assert.equal(requests.filter(row => row.method === 'POST').length, 3);
  status = 500;
  const upstreamFailure = await send('上游明确拒绝');
  assert.equal(upstreamFailure.status, 409);
  assert.deepEqual(await upstreamFailure.json(), { ok: false, code: 'CHAT_BRIDGE_REJECTED' });
  assert.equal(requests.filter(row => row.method === 'POST').length, 4);
});
