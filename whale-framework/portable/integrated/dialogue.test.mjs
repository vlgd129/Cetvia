import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { createCetviaDialogue } from './dialogue.mjs';
import { readSettings } from './settings.mjs';

async function eventually(condition) {
  for (let tries = 0; tries < 100; tries++) {
    const result = condition();
    if (result) return result;
    await wait(5);
  }
  assert.fail('The expected state did not arrive');
}

async function fixture(t, signedIn = true) {
  const parent = path.resolve(process.env.CETVIA_TEST_TEMP || fileURLToPath(new URL('../../', import.meta.url)));
  const dir = await mkdtemp(path.join(parent, '.cetvia-test-'));
  const local = path.join(dir, 'local');
  assert.equal(path.dirname(dir), path.resolve(parent));
  await mkdir(local);
  t.after(async () => { await rm(dir, { recursive: true, force: true }); });
  const events = [];
  const fake = {
    signedIn, inputs: [], reconcile: 'pending', onReply: undefined, stopped: false,
    accountStatus() { return { status: this.signedIn ? 'credential-stored' : 'signed-out' }; },
    health() {},
    history() { return events; },
    async reply({ text, onRequest, onAccepted, image, requestId: providedId, sessionId, signal }) {
      const requestId = providedId || 'request-' + (this.inputs.length + 1);
      const id = { sessionId: sessionId || 'our-session', requestId };
      await onRequest(id);
      this.inputs.push({ text, image, ...id });
      await onAccepted?.(id);
      events.push({ role: 'user', text, id: String(10 * this.inputs.length), at: 42, requestId });
      events.push({ role: 'assistant', text: 'unrelated', id: '77', at: 42, requestId: 'unrelated' });
      await this.onReply?.({ ...id, signal });
      events.push({ role: 'assistant', text: '你好', id: String(10 * this.inputs.length + 1), at: 42, requestId });
      return { ...id, text: '你好' };
    },
  };
  let now = 1234;
  const make = async () => createCetviaDialogue({ local, clock: () => { now += 2000; return now; },
    async openRuntime() {
      return { loginUrl: 'http://127.0.0.1:3334/?token=synthetic', workspaceDirectory: local, exited: new Promise(() => {}),
        close() { fake.stopped = true; } };
    },
    createClient: () => ({ health: () => fake.health(), history: () => fake.history(), reply: options => fake.reply(options),
      accountStatus: () => fake.accountStatus(), reconcile: () => ({ status: fake.reconcile }) }) });
  return { fake, local, dir, make, events };
}

test('blank instance asks for sign-in and reports only text from the owned turn', async t => {
  const { fake, make, local } = await fixture(t, false);
  assert.equal((await readSettings(local)).identity, null);
  const dialogue = await make();
  t.after(() => dialogue.close());
  assert.equal(dialogue.state().identity, 'blank');
  await eventually(() => dialogue.state().error === 'CHAT_SIGN_IN_REQUIRED');
  assert.equal(dialogue.setup().loginUrl, 'http://127.0.0.1:3334/?token=synthetic');
  await assert.rejects(dialogue.send('你好'), { code: 'CHAT_SIGN_IN_REQUIRED' });
  fake.signedIn = true;
  await eventually(() => dialogue.state().connected);
  let letReply;
  fake.onReply = () => new Promise(resolve => { letReply = resolve; });
  const user = '你好\n[CETVIA_MESSAGE abc]\n"嵌入内容"';
  await dialogue.send(user);
  await eventually(() => letReply);
  assert.equal(dialogue.state().busy, true);
  await assert.rejects(dialogue.send('再发'), { code: 'CHAT_BUSY' });
  letReply();
  await eventually(() => dialogue.state().delivery === 'reply-observed');
  assert.deepEqual(dialogue.state().messages.map(item => item.text), [user, '你好']);
  assert.match(fake.inputs[0].text, /尚未填写人格卡或导入记忆/);
  await dialogue.close();
  assert.equal(fake.stopped, true);
});

test('an explicitly imported local persona is included in the current blank instance prompt', async t => {
  const { fake, make, local } = await fixture(t);
  await writeFile(path.join(local, 'persona.md'), '我的本机人格设定：回答简洁、温柔。\n')
  const dialogue = await make();
  t.after(() => dialogue.close());
  await eventually(() => dialogue.state().connected);
  await dialogue.send('测试导入人格');
  await eventually(() => fake.inputs.length === 1);
  assert.match(fake.inputs[0].text, /我的本机人格设定：回答简洁、温柔/);
  assert.doesNotMatch(fake.inputs[0].text, /小鲸的人格或记忆/);
});

test('the first local role file overrides legacy persona and is reread after edits', async t => {
  const { fake, make, local } = await fixture(t);
  await writeFile(path.join(local, 'persona.md'), '旧版资料不应被优先读取');
  await mkdir(path.join(local, 'roles'));
  await writeFile(path.join(local, 'roles', 'b.md'), '第二份人格');
  const first = path.join(local, 'roles', 'a.md');
  await writeFile(first, '首份本机人格设定：名称澄，回答简洁。');
  const dialogue = await make(); t.after(() => dialogue.close());
  await eventually(() => dialogue.state().connected);
  await dialogue.send('读取本机首份人格');
  await eventually(() => dialogue.state().delivery === 'reply-observed');
  assert.match(fake.inputs[0].text, /首份本机人格设定/);
  assert.doesNotMatch(fake.inputs[0].text, /旧版资料不应被优先读取|第二份人格/);
  await writeFile(first, '首份人格已经由个性化实例更新。');
  await dialogue.send('再次读取');
  await eventually(() => fake.inputs.length === 2);
  assert.match(fake.inputs[1].text, /首份人格已经由个性化实例更新/);
});

test('blank sticker returns an accepted image receipt while the model is still replying, and keeps one pending turn', async t => {
  const { fake, make } = await fixture(t);
  const dialogue = await make();
  t.after(() => dialogue.close());
  await eventually(() => dialogue.state().connected);
  let finish;
  fake.onReply = () => new Promise(resolve => { finish = resolve; });
  const bytes = Buffer.from('GIF89a-stable-test-bytes');
  const result = await dialogue.sendSticker({ bytes, mime: 'image/gif', desc: '收到', requestId: 'sticker-request-001' });
  assert.equal(result.status, 'confirmed');
  assert.equal(result.receiptId, 'sticker-request-001');
  assert.equal(dialogue.state().busy, true);
  assert.deepEqual(fake.inputs[0].image.bytes, bytes);
  assert.equal(fake.inputs[0].image.mime, 'image/gif');
  assert.equal((await dialogue.sendSticker({ bytes, mime: 'image/gif', requestId: 'sticker-request-002' })).code, 'CHAT_BUSY');
  await eventually(() => finish);
  finish();
  await eventually(() => !dialogue.state().busy);
  assert.equal(fake.inputs.length, 1);
});

test('refuses an obsolete identity import and requires an explicit local bridge configuration', async t => {
  const { dir, local } = await fixture(t);
  const bridgeRoot = path.join(dir, 'identity-must-not-be-opened');
  const config = path.join(local, 'cetvia-config.json');
  const identity = { mode: 'read-only', bridgeRoot };
  await writeFile(config, JSON.stringify({ identity }));
  await assert.rejects(readSettings(local), { code: 'CETVIA_CONFIG_INVALID' });
  const existingBridge = { origin: 'http://127.0.0.1:3100', bridgeConfig: path.join(dir, 'config.json'),
    chatLog: path.join(dir, 'chat.jsonl') };
  await writeFile(config, JSON.stringify({ mode: 'existing-bridge', existingBridge, identity }));
  await assert.rejects(readSettings(local), { code: 'CETVIA_CONFIG_INVALID' });
  await writeFile(config, JSON.stringify({ mode: 'existing-bridge', existingBridge }));
  assert.equal((await readSettings(local)).mode, 'existing-bridge');
  for (const invalid of [{ origin: 'https://127.0.0.1:3100' }, { origin: 'http://127.0.0.1:3100/token' },
    { chatLog: path.join(dir, 'memory.db') }, { key: 'group:12345' }]) {
    await writeFile(config, JSON.stringify({ mode: 'existing-bridge', existingBridge: { ...existingBridge, ...invalid } }));
    await assert.rejects(readSettings(local), { code: 'CETVIA_CONFIG_INVALID' });
  }
});

test('a timed-out request is recovered after restart without sending again', async t => {
  const { fake, make, events } = await fixture(t);
  const original = await make();
  t.after(() => original.close());
  await eventually(() => original.state().connected);
  fake.onReply = () => { throw Object.assign(new Error('pending'), { pending: true }); };
  await original.send('只发一次');
  await eventually(() => original.state().error === 'CHAT_OUTCOME_UNKNOWN');
  await original.close();

  const restarted = await make();
  t.after(() => restarted.close());
  await eventually(() => restarted.state().connected);
  assert.equal(restarted.state().busy, true);
  await assert.rejects(restarted.send('不要重复'), { code: 'CHAT_BUSY' });
  events.push({ role: 'assistant', text: '恢复回复', id: '11', at: 43, requestId: fake.inputs[0].requestId });
  fake.reconcile = 'completed';
  await eventually(() => restarted.state().delivery === 'reply-observed');
  assert.equal(restarted.state().busy, false);
  assert.equal(fake.inputs.length, 1);
  assert.deepEqual(restarted.state().messages.map(item => item.text), ['只发一次', '恢复回复']);
});
