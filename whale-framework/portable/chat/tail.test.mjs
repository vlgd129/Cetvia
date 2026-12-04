import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createChatTail } from './tail.mjs';

async function fixture(t) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'whale-chat-tail-'));
  const file = path.join(directory, 'chat.jsonl');
  const rotated = path.join(directory, 'chat-old.jsonl');
  t.after(async () => {
    await Promise.all([file, rotated].map(entry =>
      unlink(entry).catch(error => { if (error.code !== 'ENOENT') throw error; })));
    await rmdir(directory);
  });
  return { file, rotated, tail: createChatTail({ file }) };
}

function line(text, { role = 'assistant', at = 42, id = 'same-source-id' } = {}) {
  return Buffer.from(JSON.stringify({ id, role, text, at }) + '\n');
}

test('waits for a complete UTF-8 line and retains stable unique IDs', async t => {
  const { file, tail } = await fixture(t);
  assert.deepEqual(await tail.read(), { messages: [], revision: 0, generation: 0 });
  const row = line('鲸🐋的回答');
  const partialAt = row.indexOf(Buffer.from('鲸')) + 1;
  await writeFile(file, row.subarray(0, partialAt));
  assert.deepEqual(await tail.read(), { messages: [], revision: 0, generation: 0 });
  await appendFile(file, row.subarray(partialAt, -1));
  assert.deepEqual(await tail.read(), { messages: [], revision: 0, generation: 0 });
  await appendFile(file, row.subarray(-1));
  const first = await tail.read();
  const twin = line('鲸🐋的回答');
  await appendFile(file, twin);
  const [second, concurrent] = await Promise.all([tail.read(), tail.read()]);
  assert.deepEqual(second, concurrent);
  assert.equal(second.revision, first.revision + 1);
  assert.equal(second.generation, 0);
  assert.equal(first.messages[0].text, '鲸🐋的回答');
  assert.equal(second.messages[0].id, first.messages[0].id);
  assert.notEqual(second.messages[0].id, second.messages[1].id);
  assert.deepEqual(await tail.read(), second);
});

test('retains only validated source and request correlation metadata', async t => {
  const { file, tail } = await fixture(t);
  await writeFile(file, Buffer.from(JSON.stringify({ role: 'assistant', text: '面板回复', at: 42,
    source: { kind: 'console', rpcId: 'request-123' }, replyTo: 'console' }) + '\n' +
    JSON.stringify({ role: 'assistant', text: '普通回复', at: 43, source: 'qq', replyTo: 'qq', requestId: 'request-456' }) + '\n' +
    JSON.stringify({ role: 'assistant', text: '伪造来源', at: 44, source: { kind: '<script>' }, requestId: ' bad ' }) + '\n'));
  const { messages } = await tail.read();
  assert.deepEqual(messages.map(({ text, source, requestId, replyTo }) => ({ text, source, requestId, replyTo })), [
    { text: '面板回复', source: 'console', requestId: 'request-123', replyTo: 'console' },
    { text: '普通回复', source: 'qq', requestId: 'request-456', replyTo: undefined },
    { text: '伪造来源', source: undefined, requestId: undefined, replyTo: undefined },
  ]);
});

test('skips malformed, meta and oversized rows without parsing their suffixes', async t => {
  const { file, tail } = await fixture(t);
  await writeFile(file, Buffer.concat([
    line('first', { role: 'user' }),
    Buffer.from('\u0000{}\n{"role":"assistant","text":"'),
    Buffer.from([0xff]),
    Buffer.from('","at":42}\n'),
    line('private meta', { role: 'meta' }),
    Buffer.alloc(18_000, 32),
    line('valid JSON but part of oversized row'),
    line('last')
  ]));
  assert.deepEqual((await tail.read()).messages.map(row => [row.role, row.text]), [
    ['user', 'first'], ['assistant', 'last']
  ]);
});

test('reads a bounded suffix and retains only 100 recent rows', async t => {
  const { file, tail } = await fixture(t);
  const rows = Array.from({ length: 150 }, (_, index) => line('recent ' + index));
  await writeFile(file, Buffer.concat([line('ancient'), Buffer.alloc(256 * 1024, 32),
    line('oversized prefix'), ...rows]));
  const { messages } = await tail.read();
  assert.equal(messages.length, 100);
  assert.equal(messages[0].text, 'recent 50');
  assert.equal(messages.at(-1).text, 'recent 149');
  assert.equal(new Set(messages.map(row => row.id)).size, 100);
});

test('discards pending bytes and old history on rename, truncate or disappearance', async t => {
  const { file, rotated, tail } = await fixture(t);
  const pending = line('stale carry');
  await writeFile(file, Buffer.concat([line('old text'), pending.subarray(0, 15)]));
  const old = await tail.read();
  await rename(file, rotated);
  await writeFile(file, Buffer.concat([pending.subarray(15), line('new text')]));
  const next = await tail.read();
  assert.equal(next.revision, old.revision + 1);
  assert.equal(next.generation, old.generation + 1);
  assert.deepEqual(next.messages.map(row => row.text), ['new text']);
  assert.notEqual(next.messages[0].id, old.messages[0].id);
  await writeFile(file, line('rewrite is larger than the previous file cursor '.repeat(3)));
  const rewritten = await tail.read();
  assert.equal(rewritten.revision, next.revision + 1);
  assert.equal(rewritten.generation, next.generation + 1);
  assert.equal(rewritten.messages.length, 1);
  assert.notEqual(rewritten.messages[0].id, next.messages[0].id);
  await unlink(file);
  assert.deepEqual(await tail.read(), { messages: [], revision: rewritten.revision + 1, generation: rewritten.generation + 1 });
  await writeFile(file, line('created again'));
  assert.equal((await tail.read()).generation, rewritten.generation + 1);
});
