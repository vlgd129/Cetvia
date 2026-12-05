import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createCetviaMemory } from '../../modular-source/cetviabridge/memory.mjs';
import * as localModule from '../../modular-source/cetviabridge/local-tools.mjs';
import { installCetviaToolGuard, memoryConversation } from '../portable/integrated/tool-guard.mjs';

const fixtureParent = realpathSync.native(path.dirname(fileURLToPath(import.meta.url)));
const signal = new AbortController().signal;

test('star provenance follows the current verified chat request and excludes tool output and model reasoning', () => {
  const receipt = { sessionId: 'local-1', marker: 'abcdefghijklmnopqrstuvwx', pending: { requestId: 'current' } };
  const user = (seq, id, value) => ({ seq, time: 1000 + seq, type: 'user/message', data: {
    source: { kind: 'user', rpcId: id }, content: [{ type: 'text',
      text: 'Private persona\n[CETVIA_MESSAGE ' + receipt.marker + ']\n' + JSON.stringify(value) }] } });
  const events = [
    { type: 'turn/start', data: { turn: 1 } }, user(1, 'previous', '昨晚下雨了'),
    { type: 'assistant/message', time: 1002, data: { turn: 1, message: { content: [
      { type: 'reasoning', text: 'private' }, { type: 'text', text: '喜欢听雨吗？' }] } } },
    { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { type: 'turn/start', data: { turn: 2 } }, user(5, 'current', '记住我喜欢雨声。'),
    { type: 'tool/result', data: { content: 'private' } },
  ];
  const session = { id: 'local-1', seq: events.length, snapshotEvents: start => events.slice(start) };
  const origin = memoryConversation(session, receipt);
  assert.deepEqual(origin.messages.map(m => m.text), ['昨晚下雨了', '喜欢听雨吗？', '记住我喜欢雨声。']);
  assert.equal(origin.seq, 5);
  assert.equal(memoryConversation(session, { ...receipt, sessionId: 'external' }), null);
  assert.equal(memoryConversation(session, { ...receipt, marker: 'xxxxxxxxxxxxxxxxxxxxxxxx' }), null);
  assert.equal(memoryConversation(session, { ...receipt, pending: { requestId: 'previous' } }), null);
  events.push(user(7, 'another', '其他并行输入'));
  assert.equal(memoryConversation(session, receipt), null);
});

function useFixture(t, { validHome = true, missingModule = false, loadLocalTools } = {}) {
  const root = mkdtempSync(path.join(fixtureParent, 'cetvia-tool-guard-fixture-'));
  const local = path.join(root, 'local');
  const home = path.join(local, 'dsh-home');
  const workspace = path.join(local, 'dsh-workspace');
  mkdirSync(home, { recursive: true });
  mkdirSync(workspace);
  let guard, restricted, dispose, loads = 0, opens = 0, closes = 0;
  const tools = new Map();
  const entries = [];
  const state = { enabled: false };
  const ready = installCetviaToolGuard({
    tools: {
      restrict(value) { restricted = value; },
      guard(fn) { guard = fn; },
      register(tool, options) {
        tools.set(tool.name, { ...tool, ...options });
        return () => tools.delete(tool.name);
      },
    },
    on(event, fn) { assert.equal(event, 'dispose'); dispose = fn; },
  }, {
    root,
    dshHome: validHome ? home : path.join(root, 'unrelated-dsh-home'),
    loadLocalTools,
    async loadMemory() {
      loads++;
      if (missingModule) throw new Error('module unavailable');
      return {
        createCetviaMemory(options) {
          opens++;
          assert.deepEqual(options, { local });
          return {
            status: () => ({ enabled: state.enabled }),
            list: ({ query, level, limit }) => ({ enabled: state.enabled,
              items: entries.filter(row => (!level || row.level === level) && row.content.includes(query)).slice(0, limit) }),
            remember(row) {
              assert.equal(state.enabled, true);
              const { level, content } = row;
              const id = 'fixture-' + (entries.length + 1);
              entries.push({ id, level, content });
              return { id };
            },
            close() { closes++; },
          };
        },
      };
    },
  });
  t.after(() => {
    if (tools.size) dispose?.();
    const resolved = realpathSync.native(root);
    assert.equal(path.dirname(resolved), fixtureParent);
    assert.ok(path.basename(resolved).startsWith('cetvia-tool-guard-fixture-'));
    rmSync(resolved, { recursive: true, force: true, maxRetries: 5 });
  });
  const agent = { session: { header: { cwd: workspace, origin: 'user' } } };
  return { root, local, state, tools, guard, restricted, agent, dispose, ready, counts: () => ({ loads, opens, closes }) };
}

test('leaves external DSH and all inherited tools blocked', async t => {
  const fixture = useFixture(t, { validHome: false });
  assert.deepEqual(fixture.restricted, { allow: [] });
  assert.equal(fixture.tools.size, 0);
  assert.ok(fixture.guard({ name: 'memory_search', agent: fixture.agent }));
  assert.deepEqual(fixture.counts(), { loads: 0, opens: 0, closes: 0 });
});

test('only loads the memory store for the real bundled workspace', async t => {
  const fixture = useFixture(t);
  const search = fixture.tools.get('memory_search');
  for (const header of [
    { cwd: fixture.local, origin: 'user' },
    { ...fixture.agent.session.header, origin: 'subagent' },
    { cwd: '', origin: 'user' },
  ]) {
    assert.equal(await search.when({ signal, agent: { session: { header } } }), false);
  }
  assert.equal(fixture.counts().opens, 0);
  assert.equal(await search.when({ agent: fixture.agent, signal }), false);
  assert.deepEqual(fixture.counts(), { loads: 1, opens: 1, closes: 0 });
  assert.ok(fixture.guard({ name: 'memory_search', agent: fixture.agent }));
});

test('reads and writes bounded local memory when enabled and revokes access on OFF', async t => {
  const fixture = useFixture(t);
  fixture.state.enabled = true;
  const search = fixture.tools.get('memory_search');
  const remember = fixture.tools.get('memory_remember');
  const scope = { agent: fixture.agent, signal };
  assert.deepEqual(await Promise.all([search.when(scope), remember.when(scope)]), [true, true]);
  assert.equal(fixture.counts().opens, 1);
  assert.equal(fixture.guard({ name: 'memory_search', agent: fixture.agent }), undefined);
  assert.ok(fixture.guard({ name: 'bash', agent: fixture.agent }));
  assert.ok(fixture.guard({ name: 'memory_dream', agent: fixture.agent }));
  const content = 'synthetic fixture ' + '字'.repeat(612);
  assert.deepEqual(await remember.execute({ level: 'fact', content }, scope), { id: 'fixture-1' });
  assert.deepEqual(await search.execute({ query: 'synthetic' }, scope), {
    items: [{ id: 'fixture-1', level: 'fact', content: content.slice(0, 600) }],
  });
  await assert.rejects(search.execute({ query: ' ', limit: 1 }, scope));
  await assert.rejects(remember.execute({ level: 'fact', content: '字'.repeat(1001) }, scope));

  fixture.state.enabled = false;
  assert.equal(await search.when(scope), false);
  await assert.rejects(remember.execute({ level: 'fact', content: 'denied' }, scope));
  await assert.rejects(search.execute({ query: 'synthetic' }, scope));
  fixture.dispose();
  assert.deepEqual(fixture.counts(), { loads: 1, opens: 1, closes: 1 });
  assert.equal(fixture.tools.size, 0);
});

test('a missing memory module preserves text chat and admits no memory tool', async t => {
  const fixture = useFixture(t, { missingModule: true });
  const remember = fixture.tools.get('memory_remember');
  assert.equal(await remember.when({ agent: fixture.agent, signal }), false);
  assert.ok(fixture.guard({ name: 'memory_remember', agent: fixture.agent }));
  assert.deepEqual(fixture.counts(), { loads: 1, opens: 0, closes: 0 });
});

test('bundled tools use the real isolated stores and are disabled outside their workspace', async t => {
  const fixture = useFixture(t, { loadLocalTools: () => localModule });
  await fixture.ready;
  const scope = { agent: fixture.agent, signal };
  const caller = name => fixture.tools.get(name);
  const invoke = async (name, args) => {
    const tool = caller(name);
    assert.equal(await tool.when(scope), true);
    assert.equal(fixture.guard({ ...scope, name }), undefined);
    return JSON.parse((await tool.execute(args, scope)).json);
  };
  for (const name of ['memory_update', 'memory_remove', 'memory_clear', 'qq_memory_remove', 'qq_memory_clear', 'qq_send', 'bash']) {
    assert.equal(caller(name), undefined);
    assert.ok(fixture.guard({ ...scope, name }));
  }
  const qqScope = { ...scope, agent: { session: { header: { cwd: path.join(fixture.local, 'cetviabridge', 'qq-dsh-workspace') } } } };
  assert.equal(await caller('diary').when(qqScope), false);
  assert.ok(fixture.guard({ ...qqScope, name: 'diary' }));
  await assert.rejects(caller('diary').execute({ action: 'add', content: 'denied' }, qqScope));
  const subagent = { ...scope, agent: { session: { header: { cwd: fixture.agent.session.header.cwd, origin: 'subagent' } } } };
  assert.equal(await caller('memory_status').when(subagent), false);
  assert.equal((await invoke('memory_status', {})).enabled, false);
  assert.equal(await caller('memory_query').when(scope), false);
  assert.equal((await invoke('diary', { action: 'add', content: 'fixture diary', date: '2026-11-28' })).content, 'fixture diary');
  assert.equal((await invoke('diary', { action: 'list' })).items[0].tag, '2026-11-28');
  assert.deepEqual(caller('pending_note').parameters.properties.action.enum, ['add', 'list']);
  await assert.rejects(caller('pending_note').execute({ action: 'complete', id: 'fixture-item' }, scope));
  const journal = await invoke('qq_feel', { action: 'set', mood: 'fixture local feeling' });
  assert.equal(journal.kind, 'feeling');
  assert.equal((await invoke('qq_costs', {})).measured, false);
  const memory = createCetviaMemory({ local: fixture.local });
  try {
    memory.setEnabled(true);
    await invoke('memory_note', { content: 'fixture content' });
    assert.equal((await invoke('memory_query', { query: 'fixture' })).items[0].content, 'fixture content');
    memory.setEnabled(false);
    assert.equal(await caller('memory_query').when(scope), false);
    await assert.rejects(caller('memory_note').execute({ content: 'blocked' }, scope));
  } finally { memory.close(); }
  fixture.dispose();
  assert.equal(fixture.tools.size, 0);
});

test('caps output, honors abort and keeps running after a missing or malformed optional module', async t => {
  let close = 0;
  const fixture = useFixture(t, { loadLocalTools: () => ({
    ...localModule,
    localToolDefinitions: { ...localModule.localToolDefinitions,
      pending_note: { ...localModule.localToolDefinitions.pending_note, parameters: { type: 'object' } },
    },
    createCetviaLocalTools: () => ({
      available: () => true,
      invoke: () => ({ items: Array.from({ length: 20 }, () => ({ content: '字'.repeat(1000) })), total: 20 }),
      close() { close++; },
    }),
  }) });
  await fixture.ready;
  const tool = fixture.tools.get('diary');
  assert.equal(fixture.tools.get('pending_note'), undefined);
  const scope = { agent: fixture.agent, signal };
  assert.equal(await tool.when(scope), true);
  const result = await tool.execute({ action: 'list' }, scope);
  assert.ok(Buffer.byteLength(result.json, 'utf8') <= 8192);
  const value = JSON.parse(result.json);
  assert.equal(value.truncated, true);
  assert.equal(value.total, 20);
  assert.ok(value.items.length > 0 && value.items.length < 20);
  const aborted = { ...scope, signal: AbortSignal.abort() };
  await assert.rejects(tool.when(aborted), { name: 'AbortError' });
  await assert.rejects(tool.execute({ action: 'list' }, aborted), { name: 'AbortError' });
  fixture.dispose();
  assert.equal(close, 1);

  const missing = useFixture(t, { loadLocalTools: () => { throw new Error('Optional module unavailable'); } });
  await missing.ready;
  assert.deepEqual([...missing.tools.keys()], ['memory_search', 'memory_remember']);
});

test('model tool definitions and samples pass the pinned DSH SDK schema validator', {
  skip: !process.env.CETVIA_TEST_DSH_TOOL_VALIDATOR,
}, async t => {
  const { assertSupportedJsonSchema, validateJsonSchemaValue } = await import(pathToFileURL(process.env.CETVIA_TEST_DSH_TOOL_VALIDATOR));
  const fixture = useFixture(t, { loadLocalTools: () => localModule });
  await fixture.ready;
  assert.ok(fixture.tools.size >= 14);
  for (const tool of fixture.tools.values()) {
    assert.doesNotThrow(() => assertSupportedJsonSchema(tool.parameters), tool.name);
    assert.doesNotThrow(() => assertSupportedJsonSchema(tool.output.schema), tool.name);
  }
  const diary = fixture.tools.get('diary');
  const scope = { agent: fixture.agent, signal };
  const args = { action: 'add', content: 'synthetic' };
  assert.deepEqual(validateJsonSchemaValue(diary.parameters, args), []);
  assert.equal(await diary.when(scope), true);
  const output = await diary.execute(args, scope);
  assert.deepEqual(validateJsonSchemaValue(diary.output.schema, output), []);
  assert.equal(diary.output.render(args, output)[0].text, output.json);
});
