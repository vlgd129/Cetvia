import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { once } from 'node:events';
import { Conversation } from '../src/chat/conversation.mjs';
import { buildChatPrompt } from '../src/chat/prompt.mjs';
import { createChatServer } from '../src/chat/server.mjs';
import { Inbox } from '../src/storage/inbox.mjs';

const identity = { name: '温柔小鲸鱼', persona: '偏好短句，语气自然。', notebook: '主人喜欢海边散步。' };
const memory = {
  identity,
  stats: { indexedMemories: 2 },
  search(query) {
    if (!query.includes('银杏')) return [];
    return [
      { content: '银杏叶是那次秋游的纪念。', evidence: 'active-memory' },
      { content: '银杏书签可能还夹在书里。', evidence: 'legacy-evidence-needs-review' }
    ];
  }
};

async function start(conversation, model) {
  const server = createChatServer({ conversation, model, memory, snapshotDate: '2026-11-25' });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const root = `http://127.0.0.1:${server.address().port}`;
  return {
    root,
    close: async () => { const closed = once(server, 'close'); server.close(); server.closeAllConnections(); await closed; }
  };
}

function post(root, route, body, options = {}) {
  return fetch(root + route, { method: 'POST', body: JSON.stringify(body),
    ...options, headers: { 'content-type': 'application/json', ...options.headers } });
}

test('the prompt separates uncertain memories from evidence and keeps recent complete turns', () => {
  const previous = { message: '刚才的话', reply: '上一条回复' };
  const messages = buildChatPrompt({ memory, message: '你还记得银杏什么吗？', turns: [
    { message: '太长'.repeat(3000), reply: 'fixture' }, previous
  ] });
  assert.match(messages[0].content, /偏好短句/);
  assert.match(messages[0].content, /主人喜欢海边散步/);
  assert.match(messages[0].content, /银杏叶.*有效记录/);
  assert.match(messages[0].content, /银杏书签.*待核对线索/);
  assert.deepEqual(messages.slice(1).map(item => item.content), [previous.message, previous.reply, '你还记得银杏什么吗？']);
  const unknown = buildChatPrompt({ memory, turns: [], message: '我们记得吗？' });
  assert.match(unknown[0].content, /资料没有相关内容时/);
  assert.match(unknown[0].content, /旧记录】\n\[\]/);
});

test('streamed chat saves a complete turn and reloads history after a fresh database handle', async t => {
  const base = fs.realpathSync.native(os.tmpdir());
  const temporary = fs.mkdtempSync(path.join(base, 'whale-chat-'));
  t.after(() => {
    assert.match(path.relative(base, fs.realpathSync.native(temporary)), /^whale-chat-[^/\\]+$/);
    fs.rmSync(temporary, { recursive: true, force: true });
  });
  const file = path.join(temporary, 'chat.db');
  let conversation = new Conversation(file);
  const captured = [];
  const model = { status: async () => ({ name: 'fixture', ready: true }), async *stream({ messages }) {
    captured.push(messages);
    yield '你好';
    yield '呀。';
  } };
  let app = await start(conversation, model);
  try {
    const res = await post(app.root, '/api/chat', { message: '你还记得银杏吗？' });
    const events = (await res.text()).trim().split('\n').map(JSON.parse);
    assert.equal(res.status, 200);
    assert.deepEqual(events.slice(0, 2), [{ type: 'delta', text: '你好' }, { type: 'delta', text: '呀。' }]);
    assert.equal(events[2].type, 'done');
    assert.match(captured[0][0].content, /银杏叶/);
  } finally { await app.close(); conversation.close(); }
  conversation = new Conversation(file);
  app = await start(conversation, model);
  try {
    const state = await (await fetch(app.root + '/api/state')).json();
    assert.equal(state.personaName, identity.name);
    assert.equal(state.snapshotDate, '2026-11-25');
    assert.deepEqual(state.messages.map(item => item.content), ['你还记得银杏吗？', '你好呀。']);
    const second = await post(app.root, '/api/chat', { message: '再说一次。' });
    await second.text();
    assert.deepEqual(captured[1].slice(1).map(item => item.content), ['你还记得银杏吗？', '你好呀。', '再说一次。']);
    const before = conversation.session();
    assert.deepEqual(await (await post(app.root, '/api/clear', {})).json(), { messages: [] });
    assert.equal(conversation.messages().length, 0);
    assert.equal(conversation.messages(before).length, 4);
  } finally { await app.close(); conversation.close(); }
});

test('a failed model stream leaves no partial turn and cross-site requests cannot read or mutate the chat', async () => {
  const conversation = new Conversation(':memory:');
  const model = { status: async () => ({ name: 'fixture', ready: true }), async *stream() {
    yield '半条';
    throw new Error('PRIVATE_RAW_BACKEND_DATA');
  } };
  const app = await start(conversation, model);
  try {
    const foreign = { origin: 'http://127.0.0.1:3333' };
    assert.equal((await fetch(app.root + '/api/state', { headers: foreign })).status, 403);
    assert.equal((await post(app.root, '/api/clear', {}, { headers: foreign })).status, 403);
    assert.equal((await post(app.root, '/api/chat', { message: 'x'.repeat(16500) })).status, 413);
    const response = await post(app.root, '/api/chat', { message: '重试检查' });
    const data = await response.text();
    assert.match(data, /"type":"error"/);
    assert.doesNotMatch(data, /PRIVATE_RAW_BACKEND_DATA/);
    assert.deepEqual(conversation.messages(), []);
  } finally { await app.close(); conversation.close(); }
});

test('the conversation database refuses to initialize over a QQ message database', t => {
  const base = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(base, 'whale-chat-fence-'));
  const file = path.join(root, 'qq.db');
  t.after(() => {
    assert.match(path.relative(base, fs.realpathSync.native(root)), /^whale-chat-fence-[^/\\]+$/);
    fs.rmSync(root, { recursive: true, force: true });
  });
  const inbox = new Inbox({ file, provider: 'fixture', accountId: '123' });
  inbox.close();
  const original = fs.readFileSync(file);
  assert.throws(() => new Conversation(file), /不是 Cetvia 本地聊天数据库/);
  assert.deepEqual(fs.readFileSync(file), original);
});
