import assert from 'node:assert/strict';
import test from 'node:test';
import { OllamaChat } from '../src/chat/ollama.mjs';

const messages = [{ role: 'user', content: '小鲸，今天怎么样？' }];

function fixture({
  tags = { models: [{ name: 'whale-chat:latest' }] },
  details = { capabilities: ['completion'] },
  chat = () => new Response('{"message":{"content":"你好"},"done":true}'),
  ...options
} = {}) {
  const calls = [];
  const fetchImpl = async (address, request) => {
    calls.push({ address, request });
    const { pathname } = new URL(address);
    if (pathname === '/api/tags') return Response.json(tags);
    if (pathname === '/api/show') return Response.json(details);
    assert.equal(pathname, '/api/chat');
    return chat(request);
  };
  const model = new OllamaChat({ model: 'whale-chat:local', fetchImpl, ...options });
  return { model, calls };
}

test('Ollama verifies the installed model and decodes streamed UTF-8 across chunk boundaries', async () => {
  const encoded = Buffer.from([
    '{"message":{"thinking":"hidden","content":"你好"},"done":false}\r\n',
    '{"message":{"content":"，小鲸在。"},"done":false}\n',
    '{"message":{"content":""},"done":true}'
  ].join(''));
  const { model, calls } = fixture({
    details: { capabilities: ['completion', 'thinking'] },
    url: 'http://localhost:11600',
    chat: () => new Response(new ReadableStream({
      start(controller) {
        for (const byte of encoded) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      }
    }))
  });

  assert.deepEqual(await model.status(), { name: 'whale-chat', ready: true });
  assert.deepEqual(await Array.fromAsync(model.stream({ messages })), ['你好', '，小鲸在。']);
  assert.deepEqual(calls.map(({ address }) => new URL(address).pathname), [
    '/api/tags', '/api/show', '/api/tags', '/api/show', '/api/chat'
  ]);
  assert.ok(calls.every(({ address, request }) =>
    address.startsWith('http://127.0.0.1:11600/') && request.redirect === 'error'));
  assert.deepEqual(JSON.parse(calls[1].request.body), { model: 'whale-chat:local' });
  assert.deepEqual(JSON.parse(calls.at(-1).request.body), {
    model: 'whale-chat:local',
    messages,
    stream: true,
    options: { num_ctx: 8192, num_predict: 500 },
    think: false
  });
});

test('Ollama rejects remote origins and cloud model names during configuration', () => {
  for (const url of [
    'http://192.168.1.2:11434',
    'http://127.0.0.1.example.com',
    'http://remote.test@127.0.0.1:11434',
    'http://[::ffff:127.0.0.1]/',
    'http://127.0.0.1/passthrough'
  ]) assert.throws(() => fixture({ url }), /本机 HTTP/);

  for (const model of ['qwen:cloud', 'qwen:32b-CLOUD', 'qwen-cloud:latest', 'qwen:cloud:local']) {
    assert.throws(() => fixture({ model }), /本地 Ollama/);
  }
});

test('Ollama keeps the prompt private when installed metadata is missing, remote, or embedding-only', async () => {
  const entries = [
    { tags: { models: [] } },
    { tags: { models: [{ name: 'whale-chat:latest', remote_model: 'upstream' }] } },
    { details: { capabilities: ['completion'], remote_host: 'https://remote.test' } },
    { details: { capabilities: ['embedding'] } }
  ];
  for (const options of entries) {
    const { model, calls } = fixture(options);
    assert.deepEqual(await model.status(), { name: 'whale-chat', ready: false });
    await assert.rejects(Array.fromAsync(model.stream({ messages })), /本地|本机/);
    assert.ok(calls.every(({ address, request }) =>
      !address.endsWith('/api/chat') && !request.body?.includes(messages[0].content)));
  }
});

test('Ollama distinguishes model failures, incomplete or empty responses and malformed records', async () => {
  const cases = [
    [new Response('fixture-private-response', { status: 500 }), /HTTP 500/],
    [new Response('{"error":"fixture-private-response"}'), /未能完成/],
    [new Response('{"message":{"content":"你好"},"done":false}\n'), /提前中断/],
    [new Response('{"message":{"content":" "},"done":true}'), /没有生成回复/],
    [new Response('fixture-private-response'), /无效的聊天数据/]
  ];
  for (const [response, expected] of cases) {
    const { model } = fixture({ chat: () => response });
    await assert.rejects(Array.fromAsync(model.stream({ messages })), expected);
  }
});

test('Ollama honors caller abort before starting and while awaiting the chat response', async () => {
  const controller = new AbortController();
  const reason = new Error('cancelled');
  const { model, calls } = fixture({
    chat({ signal }) {
      controller.abort(reason);
      signal.throwIfAborted();
    }
  });
  await assert.rejects(Array.fromAsync(model.stream({ messages, signal: AbortSignal.abort(reason) })), reason);
  assert.deepEqual(calls, []);
  await assert.rejects(Array.fromAsync(model.stream({ messages, signal: controller.signal })), reason);
  assert.equal(calls.length, 3);
});

test('Ollama bounds the response wait even when a model never sends response headers', async t => {
  const keepAlive = setInterval(() => {}, 100);
  t.after(() => clearInterval(keepAlive));
  const { model } = fixture({
    timeoutMs: 25,
    chat: ({ signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    })
  });
  await assert.rejects(Array.fromAsync(model.stream({ messages })), /回复超时/);
});
