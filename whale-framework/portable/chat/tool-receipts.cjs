'use strict';

const validName = /^[a-zA-Z][a-zA-Z0-9_.:-]{0,127}$/;
const validTicket = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const labels = {
  dy_search: '抖音搜索', dy_view: '查看抖音视频', dy_next: '查看下一条视频', dy_feed: '浏览抖音精选',
  dy_login: '打开抖音验证窗口', dy_comments: '读取视频评论', dy_learn: '保存观看心得',
  bili_search: '搜索哔哩哔哩视频', bili_watch: '查看哔哩哔哩视频', bili_video: '读取视频资料',
  memory_search: '检索记忆', memory_query: '查询记忆', memory_read: '读取记忆', memory_remember: '保存记忆',
  qq_memory_query: '查询伙伴记忆', qq_feel: '读取伙伴状态', qq_status: '读取 QQ 状态',
  qq_say_panel: '回复聊天窗口', qq_get_unread_messages: '查看未读消息', qq_costs: '查看用量',
};

function shortName(name) {
  return name.split('__').at(-1);
}

function cleanReceipt(value) {
  if (typeof value?.name !== 'string' || !validName.test(value.name) ||
      !['done', 'failed', 'verification'].includes(value.status)) return null;
  const { name, status } = value;
  const search = shortName(name) === 'dy_search';
  if (status === 'verification' && !search) return null;
  const receipt = { name, status };
  if (search && status === 'done' && Number.isSafeInteger(value.count) && value.count >= 0 && value.count <= 100) receipt.count = value.count;
  if (search && status === 'verification' && typeof value.ticket === 'string' && validTicket.test(value.ticket)) receipt.ticket = value.ticket;
  return receipt;
}

function describeReceipt(value) {
  const receipt = cleanReceipt(value);
  if (!receipt) return null;
  const name = shortName(receipt.name);
  const label = Object.hasOwn(labels, name) ? labels[name] : receipt.name;
  const summary = receipt.status === 'failed' ? '执行失败' : receipt.status === 'verification' ? '需要网页验证'
    : Number.isInteger(receipt.count) ? '找到 ' + receipt.count + ' 条' : '已执行';
  return { ...receipt, label, summary };
}

function fromResult(name, data) {
  const message = data.message;
  const failed = message.isError === true || data.error != null;
  if (shortName(name) !== 'dy_search') return { name, status: failed ? 'failed' : 'done' };
  const native = data.meta?.cetviaReceipt;
  if (typeof native?.ticket === 'string' && validTicket.test(native.ticket)) return { name, status: 'verification', ticket: native.ticket };
  if (!failed && Number.isInteger(native?.count) && native.count >= 0 && native.count <= 100) return { name, status: 'done', count: native.count };
  const text = message.content?.find(block => block?.type === 'text')?.text;
  const receipt = { name, status: failed ? 'failed' : 'done' };
  if (typeof text !== 'string' || text.length > 64 * 1024) return receipt;
  // Only inspect the tool's fixed-format footer. Never return its query, titles, arguments or raw error.
  const ticket = / 搜索编号 ([a-f0-9-]{36})。$/.exec(text)?.[1];
  if (ticket && validTicket.test(ticket) && (failed || text.startsWith('搜索抖音「') && text.includes('」失败：'))) {
    return { name, status: 'verification', ticket };
  }
  if (failed) return receipt;
  if (text.startsWith('搜索抖音「') && text.includes('」失败：')) return { name, status: 'failed' };
  const match = /\n列表编号 [a-f0-9-]{36}。本次显示 (\d{1,3}) 条，共可打开 \d+ 条。\n选一条用 dy_view\(list, index\)，序号从 1 开始；继续看用 dy_next。$/.exec(text);
  if (match && Number(match[1]) <= 100) receipt.count = Number(match[1]);
  else if (text.startsWith('抖音没有找到与「') && text.endsWith('」相关的视频。')) receipt.count = 0;
  return receipt;
}

// The caller creates one accumulator per DSH turn and checks that the turn belongs to the displayed request.
function createTurnReceipts() {
  const calls = new Map();
  let turn;
  function observe(event) {
    const data = event?.data;
    if (event?.type === 'tool/ptc-dispatch-start' || event?.type === 'tool/ptc-dispatch') {
      // PTC sub-events have no turn/step. Their root must be a run_code call observed in this turn.
      const root = calls.get(data?.rootCallId);
      if (!root || root.name !== 'run_code' || root.receipt ||
          typeof data.subCallId !== 'string' || !data.subCallId.length || data.subCallId.length > 256 ||
          typeof data.name !== 'string' || !validName.test(data.name)) return;
      if (event.type === 'tool/ptc-dispatch-start') {
        if (calls.size >= 64) return;
        calls.set(data.subCallId, calls.has(data.subCallId) ? null : { name: data.name, root: data.rootCallId, parent: data.parentCallId });
      } else {
        const sub = calls.get(data.subCallId);
        if (!sub || sub.root !== data.rootCallId || sub.parent !== data.parentCallId || sub.name !== data.name || typeof data.isError !== 'boolean') return;
        if (sub.receipt) { calls.set(data.subCallId, null); return; }
        sub.receipt = fromResult(sub.name, { message: data, meta: data.meta, error: data.error });
      }
      return;
    }
    if (!Number.isSafeInteger(data?.turn) || (turn !== undefined && data.turn !== turn)) return;
    const message = data.message;
    if (event.type === 'tool/call') {
      if (typeof data.name !== 'string' || !validName.test(data.name) || typeof data.callId !== 'string' ||
          !data.callId.length || data.callId.length > 256 || calls.size >= 64) return;
      turn = data.turn;
      calls.set(data.callId, calls.has(data.callId) ? null : { name: data.name, step: data.step });
    } else if (event.type === 'tool/result' && message?.source?.kind === 'tool' && message.role === 'tool' &&
               (message.toolCallId === undefined || message.toolCallId === message.source.callId)) {
      const call = calls.get(message.source.callId);
      if (!call || call.root || call.step !== data.step) return;
      if (call.receipt) { calls.set(message.source.callId, null); return; }
      call.receipt = fromResult(call.name, data);
    }
  }
  function list() {
    const parents = new Set([...calls.values()].filter(call => call?.root && call.receipt).map(call => call.root));
    return [...calls.entries()].flatMap(([id, call]) =>
      call?.receipt && !(parents.has(id) && call.receipt.status === 'done') ? [call.receipt] : []).slice(-24);
  }
  return { observe, list };

}

module.exports = { createTurnReceipts, cleanReceipt, describeReceipt };

