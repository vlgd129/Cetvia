import assert from 'node:assert/strict';
import test from 'node:test';
import receipts from './tool-receipts.cjs';

const { createTurnReceipts, cleanReceipt } = receipts;
const call = (callId, name = 'dy_search') => ({ type: 'tool/call', data: { turn: 1, step: 2, callId, name, arguments: 'private' } });
const result = (callId, content, isError) => ({ type: 'tool/result', data: { turn: 1, step: 2, message: {
  role: 'tool', source: { kind: 'tool', callId }, toolCallId: callId, content: [{ type: 'text', text: content }], isError
} } });

test('matches nested PTC results and excludes transport, arguments and tool output', () => {
  const turn = createTurnReceipts();
  const inner = { rootCallId: 'root', parentCallId: 'root', subCallId: 'inner', name: 'mcp__bridge__dy_search', arguments: 'private' };
  turn.observe(call('root', 'run_code'));
  turn.observe({ type: 'tool/ptc-dispatch-start', data: inner });
  turn.observe({ type: 'tool/ptc-dispatch', data: { ...inner, content: [{ type: 'text', text: 'private' }], meta: { cetviaReceipt: { count: 2 } }, isError: false } });
  turn.observe(result('root', 'private', false));
  assert.deepEqual(turn.list(), [{ name: inner.name, status: 'done', count: 2 }]);
});

test('a tool reply can only decorate its own call, and duplicate ids and text-only claims produce no success', () => {
  const turn = createTurnReceipts();
  turn.observe(call('a'));
  turn.observe(result('b', '已找到 9 条', false));
  turn.observe({ type: 'assistant/message', data: { turn: 1, text: '我已经调用工具' } });
  assert.deepEqual(turn.list(), []);
  turn.observe(call('a'));
  turn.observe(result('a', 'ok', false));
  assert.deepEqual(turn.list(), []);
  turn.observe(call('c', 'qq_feel'));
  turn.observe(result('c', 'private', true));
  assert.deepEqual(turn.list(), [{ name: 'qq_feel', status: 'failed' }]);
  assert.deepEqual(cleanReceipt({ name:'qq_feel', status:'failed', args:'secret', data:'secret' }), turn.list()[0]);
});

test('keeps only counts from the native result footer and the scoped verification ticket', () => {
  const turn = createTurnReceipts();
  const id = '70225d01-e6b5-4242-b5f8-347aa50c472e';
  turn.observe(call('one'));
  turn.observe(result('one', '私有文本\n列表编号 ' + id + '。本次显示 3 条，共可打开 27 条。\n选一条用 dy_view(list, index)，序号从 1 开始；继续看用 dy_next。', false));
  turn.observe(call('two'));
  turn.observe(result('two', '需要网页验证。 搜索编号 ' + id + '。', true));
  assert.deepEqual(turn.list(), [{ name: 'dy_search', status: 'done', count: 3 }, { name: 'dy_search', status: 'verification', ticket: id }]);
});

