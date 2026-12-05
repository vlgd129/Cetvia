import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createCetviaMemory } from './memory.mjs';
import { createCetviaLocalTools, localToolDefinitions } from './local-tools.mjs';

const parent = realpathSync.native(path.dirname(fileURLToPath(import.meta.url)));

function fixture(t, extra) {
  const root = mkdtempSync(path.join(parent, 'local-tool-fixture-'));
  const local = path.join(root, 'local');
  mkdirSync(local);
  const memory = createCetviaMemory({ local });
  const tools = createCetviaLocalTools({ local, ...extra });
  t.after(() => {
    tools.close();
    memory.close();
    const resolved = realpathSync.native(root);
    assert.equal(path.dirname(resolved), parent);
    assert.ok(path.basename(resolved).startsWith('local-tool-fixture-'));
    rmSync(resolved, { recursive: true, force: true });
  });
  return { local, memory, tools };
}

test('uses the existing seven-layer database and responds to the live memory switch', t => {
  const { memory, tools } = fixture(t);
  assert.equal(tools.available('memory_note'), false);
  assert.throws(() => tools.invoke('memory_note', { content: 'Store this when enabled' }), { code: 'CETVIA_MEMORY_DISABLED' });
  assert.equal(tools.invoke('memory_status').enabled, false);
  memory.setEnabled(true);
  const first = tools.invoke('memory_append', { level: 'project', content: 'Synthetic plan', project: 'QA' });
  const second = tools.invoke('qq_learn', { term: 'Fixture', meaning: 'Synthetic record', project: 'QA' });
  assert.equal(tools.invoke('qq_memory_note', { content: 'Aux note' }).level, 'fact');
  assert.equal(tools.invoke('memory_read', { level: 'project', id: first.id }).item.content, 'Synthetic plan');
  assert.equal(tools.invoke('memory_project', { project: 'QA' }).total, 2);
  assert.equal(tools.invoke('memory_search', { query: 'synthetic', project: 'QA', limit: 1 }).items.length, 1);
  assert.equal(tools.invoke('memory_list', { level: 'fact', project: 'QA' }).items[0].id, second.id);
  assert.equal(tools.invoke('memory_update', { level: 'project', id: first.id, content: 'Revised', importance: 3 }).item.importance, 3);
  assert.equal(tools.invoke('memory_read', { level: 'project', id: first.id }).item.content, 'Revised');
  assert.equal(tools.invoke('entity_judge', { entityId: 'quality', judgment: 'relevant' }).judgment, 'relevant');
  memory.setEnabled(false);
  assert.equal(tools.available('qq_learn'), false);
  assert.throws(() => tools.invoke('memory_read', { level: 'project', id: first.id }), { code: 'CETVIA_MEMORY_DISABLED' });
  assert.equal(tools.invoke('memory_status').count, 0);
  memory.setEnabled(true);
  assert.equal(tools.invoke('memory_query').total, 3);
});

test('only the local star editor reads provenance and stale edits cannot overwrite a newer memory', t => {
  const { memory, tools } = fixture(t);
  memory.setEnabled(true);
  const origin = { sessionId: 'local-session', requestId: 'current-turn', seq: 12,
    messages: [{ role: 'user', text: '记住我喜欢雨声。', at: 1770000000000 }] };
  const args = { level: 'user', content: '喜欢雨声' };
  const row = tools.invoke('qq_memory_append', args, { origin });
  assert.deepEqual(memory.read(row, { withOrigin: true }).origin, origin);
  assert.equal(memory.read(row).origin, undefined);
  assert.equal(tools.invoke('memory_query', {}).items[0].origin, undefined);
  assert.equal(memory.read(memory.remember({ ...args, origin }), { withOrigin: true }).origin, null);
  const edited = memory.update({ ...row, content: '喜欢雨天读书', title: '', project: undefined }, row.updatedAt);
  assert.equal(edited.content, '喜欢雨天读书');
  assert.equal(memory.update({ ...row, content: 'stale', project: undefined }, row.updatedAt), null);
  assert.deepEqual(memory.read(row, { withOrigin: true }).origin, origin);
  memory.setEnabled(false);
  assert.throws(() => memory.read(row, { withOrigin: true }), { code: 'CETVIA_MEMORY_DISABLED' });
});

test('destructive tools require trusted opt-in and never partially delete IDs', t => {
  const { memory, tools } = fixture(t);
  memory.setEnabled(true);
  const first = tools.invoke('memory_remember', { level: 'fact', content: 'Keep until confirmed' });
  const second = tools.invoke('memory_remember', { level: 'fact', content: 'Also scoped' });
  const request = { level: 'fact', ids: [first.id, second.id], confirm: 'DELETE_LOCAL_MEMORY' };
  assert.equal(localToolDefinitions.qq_memory_clear.destructive, true);
  assert.equal(tools.available('memory_clear'), false);
  assert.throws(() => tools.invoke('memory_clear', request), { code: 'CETVIA_LOCAL_TOOL_CONFIRMATION_REQUIRED' });
  const options = { allowDestructive: true };
  assert.throws(() => tools.invoke('memory_clear', { ...request, ids: [first.id, 'missing'] }, options),
    { code: 'CETVIA_MEMORY_ENTRY_NOT_FOUND' });
  assert.equal(tools.invoke('memory_query').total, 2);
  assert.throws(() => tools.invoke('memory_clear', { ...request, ids: [] }, options), { code: 'CETVIA_MEMORY_INPUT_INVALID' });
  assert.throws(() => tools.invoke('memory_clear', { ...request, ids: [first.id, first.id] }, options),
    { code: 'CETVIA_MEMORY_INPUT_INVALID' });
  assert.equal(tools.invoke('memory_remove', { level: 'fact', id: first.id, confirm: request.confirm }, options).removed, 1);
  assert.equal(tools.invoke('qq_memory_clear', { ...request, ids: [second.id] }, options).removed, 1);
  assert.equal(tools.invoke('memory_query').total, 0);
});

test('keeps diary, pending note, feeling and local moment separate from memory', t => {
  const { local, tools } = fixture(t, { clock: () => Date.UTC(2026, 10, 28) });
  assert.equal(tools.available('diary'), true);
  assert.equal(tools.invoke('diary', { action: 'add', content: 'A local note' }).tag, '2026-11-28');
  assert.throws(() => tools.invoke('diary', { action: 'add', content: 'Invalid date', date: '2026-02-30' }),
    { code: 'CETVIA_LOCAL_TOOL_INPUT_INVALID' });
  assert.equal(tools.invoke('diary', { action: 'list' }).items.length, 1);
  const pending = tools.invoke('pending_note', { action: 'add', content: 'Write test' });
  assert.equal(tools.invoke('pending_note', { action: 'complete', id: pending.id }).updated, true);
  assert.equal(tools.invoke('pending_note', { action: 'list' }).items[0].completed, true);
  assert.equal(tools.invoke('qq_feel', { action: 'get' }).item, null);
  tools.invoke('qq_feel', { action: 'set', mood: 'Calm' });
  assert.equal(tools.invoke('qq_feel', { action: 'get' }).item.content, 'Calm');
  tools.invoke('local_moment', { action: 'set', content: 'First' });
  tools.invoke('local_moment', { action: 'set', content: 'Second' });
  assert.equal(tools.invoke('local_moment', { action: 'get' }).item.content, 'Second');
  assert.ok(lstatSync(path.join(local, 'cetvia-tools.db')).isFile());
  assert.equal(tools.invoke('memory_status').count, 0);
});

test('usage stays unknown without a source and preserves measured amounts and real zeroes', async t => {
  const { tools } = fixture(t);
  assert.deepEqual(tools.invoke('qq_costs'), {
    days: 7, measured: false, inputTokens: null, outputTokens: null, amount: null, currency: null,
  });
  const { tools: measured } = fixture(t, { readUsage: async ({ days }) => {
    assert.equal(days, 3);
    return { inputTokens: 138, outputTokens: 0, amount: 0.03, currency: 'CNY' };
  } });
  assert.deepEqual(await measured.invoke('qq_costs', { days: 3 }), {
    days: 3, measured: true, inputTokens: 138, outputTokens: 0, amount: 0.03, currency: 'CNY',
  });
});
