import { lstat, open, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createChatTail } from './tail.mjs';
import receipts from './tool-receipts.cjs';

const NOTIFY = '/api/console/notify-ai';
const CONNECTION = '/api/panel/conn';
const TURN_STATE = '/api/console/turn-state';
// CETVIA_CHAT_HTTP_HISTORY_V1（2026-11-30 主人要求「聊天页数据源换成 cetvia 的」）：
// 连接外部桥接（existing-bridge）时，历史从桥接的 /api/console/messages 读，
// 不再读 see-now 的 chat.jsonl 文件协议。
const HISTORY = '/api/console/messages';
const TURN_STATES = new Set(['delivered', 'thinking', 'channel_down']);
const TOKEN = /^[a-zA-Z0-9_-]{16,128}$/;
const OWNER = /^[1-9]\d{0,15}$/;
export const DELIVERY_WINDOW_MS = 30_000;
const MAX_REPLY_BYTES = 64 * 1024;
const MAX_HISTORY_BYTES = 4 * 1024 * 1024;

function chatError(code) {
  return Object.assign(new Error(code), { code });
}

function loopback(value) {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/.exec(value);
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535 || Number(match[1]) === 3333) {
    throw chatError('CHAT_NOT_CONFIGURED');
  }
  return new URL(value);
}

function localPath(file) {
  return typeof file === 'string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file) &&
    (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(file));
}

async function readPlainText(file, maxBytes) {
  const stat = await lstat(file, { bigint: true });
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > maxBytes ||
      path.relative(file, await realpath(file))) throw chatError('CHAT_NOT_CONFIGURED');
  const handle = await open(file, 'r');
  try {
    const current = await handle.stat({ bigint: true });
    if (!current.isFile() || current.nlink !== 1n || current.size > maxBytes ||
        current.dev !== stat.dev || current.ino !== stat.ino) throw chatError('CHAT_NOT_CONFIGURED');
    const buffer = Buffer.alloc(Number(current.size) + 1);
    let size = 0;
    while (size < buffer.length) {
      const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size);
      if (!bytesRead) break;
      size += bytesRead;
    }
    if (size !== Number(current.size)) throw chatError('CHAT_NOT_CONFIGURED');
    return buffer.toString('utf8', 0, size).replace(/^\uFEFF/, '');
  } finally {
    await handle.close();
  }
}

async function readReply(response, maxBytes = MAX_REPLY_BYTES) {
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw chatError('CHAT_UNAVAILABLE');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) throw chatError('CHAT_UNAVAILABLE');
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function createDshDialogue(options = {}, { fetchImpl = fetch, now = Date.now, waitMs = DELIVERY_WINDOW_MS } = {}) {
  const { baseUrl = 'http://127.0.0.1:3100', bridgeConfig, tokenFile, ownerQQ, key: expectedKey,
    historyFile = path.join(os.homedir(), '.dsh', 'see-now', 'chat.jsonl'), existingBridge = false } = options;
  const configured = typeof bridgeConfig === 'string' || (typeof tokenFile === 'string' && ownerQQ !== undefined);
  const origin = configured ? loopback(baseUrl) : null;
  if (![bridgeConfig, tokenFile, historyFile].every(file => file === undefined || localPath(file))) {
    throw chatError('CHAT_NOT_CONFIGURED');
  }
  const tail = createChatTail({ file: historyFile, strictLocalFile: existingBridge });
  const shutdown = new AbortController();
  let snapshot = { messages: [], generation: 0 };
  const consoleRequestIds = new Set();
  let submitting = false;
  let lastSubmission;
  let stateRead;
  let sending;
  let turnState;

  const authCode = existingBridge ? 'CHAT_BRIDGE_AUTH_FAILED' : 'CHAT_NOT_CONFIGURED';

  async function credentials() {
    let config;
    let key;
    try {
      if (bridgeConfig) config = JSON.parse(await readPlainText(bridgeConfig, 1024 * 1024));
      const owner = String(ownerQQ ?? config?.ownerQQ ?? '').trim();
      const number = Number(owner);
      if (!(existingBridge ? /^\d+$/.test(owner) : OWNER.test(owner)) || !Number.isSafeInteger(number) || number <= 0) {
        throw chatError('CHAT_NOT_CONFIGURED');
      }
      key = 'private:' + number;
      if (expectedKey !== undefined && expectedKey !== key) throw chatError('CHAT_NOT_CONFIGURED');
    } catch {
      throw chatError('CHAT_NOT_CONFIGURED');
    }
    try {
      const configuredToken = typeof config?.consoleToken === 'string' ? config.consoleToken.trim() : '';
      const filename = tokenFile ?? (bridgeConfig && path.join(path.dirname(bridgeConfig), 'state', 'console-token'));
      const token = !tokenFile && TOKEN.test(configuredToken) ? configuredToken : (await readPlainText(filename, 512)).trim();
      if (!TOKEN.test(token)) throw chatError(authCode);
      return { key, token };
    } catch {
      throw chatError(authCode);
    }
  }

  function call(route, token, data, timeoutMs) {
    return fetchImpl(new URL(route, origin), {
      redirect: 'error',
      cache: 'no-store',
      headers: { 'x-console-token': token, accept: 'application/json',
        ...(data ? { 'content-type': 'application/json' } : {}) },
      ...(data ? { method: 'POST', body: JSON.stringify(data) } : {}),
      signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(timeoutMs ?? (data ? 8000 : 2000))])
    });
  }

  // CETVIA_CHAT_HTTP_HISTORY_V1：走桥接 HTTP 读面板历史（替代 chat.jsonl 文件）
  async function readHistoryFromBridge(token, key) {
    let response;
    try {
      response = await call(HISTORY + '?limit=200&key=' + encodeURIComponent(key), token, undefined, 4000);
    } catch {
      throw chatError('CHAT_HISTORY_UNAVAILABLE');
    }
    if (response.status === 401 || response.status === 403) {
      void response.body?.cancel().catch(() => {});
      throw chatError(authCode);
    }
    if (response.status !== 200) {
      void response.body?.cancel().catch(() => {});
      throw chatError('CHAT_HISTORY_UNAVAILABLE');
    }
    const value = await readReply(response, MAX_HISTORY_BYTES).catch(() => {
      throw chatError('CHAT_HISTORY_UNAVAILABLE');
    });
    if (value?.ok !== true || !Array.isArray(value.messages)) throw chatError('CHAT_HISTORY_UNAVAILABLE');
    const rows = value.messages.map((row, index) => {
      const source = typeof row?.source === 'string' ? row.source : row?.source?.channel;
      const scoped = row?.role === 'assistant' && source === 'console' && row.key === key &&
        typeof row.requestId === 'string' && /^[a-f0-9-]{36}$/i.test(row.requestId) &&
        row.source?.rpcId === row.requestId;
      const toolReceipts = scoped && Array.isArray(row.toolReceipts)
        ? row.toolReceipts.slice(0, 24).map(receipts.cleanReceipt).filter(Boolean) : [];
      return {
        id: String(row?.id ?? `${row?.role}:${row?.at}:${index}`),
        role: row?.role === 'user' ? 'user' : 'assistant',
        text: typeof row?.text === 'string' ? row.text : '',
        at: Number(row?.at) || 0,
        ...(typeof row?.requestId === 'string' ? { requestId: row.requestId } : {}),
        ...(typeof source === 'string' ? { source } : {}),
        ...(typeof row?.replyTo === 'string' ? { replyTo: row.replyTo } : {}),
        ...(toolReceipts.length ? { toolReceipts } : {}),
      };
    }).filter(row => row.text);
    const previous = new Set(snapshot.messages.map(row => row.id));
    const grew = rows.some(row => !previous.has(row.id));
    snapshot = { messages: rows, generation: snapshot.generation + (grew ? 1 : 0) };
    return snapshot;
  }

  async function readHistory() {
    if (existingBridge && origin) {
      const { token, key } = await credentials();
      return readHistoryFromBridge(token, key);
    }
    snapshot = await tail.read();
    return snapshot;
  }

  function isConsoleMessage(row, entry = lastSubmission) {
    return row.replyTo === 'console' || row.source === 'console' || row.source === 'cetvia-console' ||
      (row.requestId !== undefined && consoleRequestIds.has(row.requestId)) ||
      (entry?.requestId !== undefined && row.requestId === entry.requestId);
  }

  async function readConnection(token) {
    let response;
    try { response = await call(CONNECTION, token); }
    catch { throw chatError('CHAT_BRIDGE_OFFLINE'); }
    if (response.status === 401 || response.status === 403) {
      void response.body?.cancel().catch(() => {});
      throw chatError(authCode);
    }
    const value = await readReply(response);
    if (response.status !== 200 || value?.ok !== true || value.bridge !== true) throw chatError('CHAT_UNAVAILABLE');
    if (existingBridge && value.dshReady !== true) throw chatError('CHAT_DSH_OFFLINE');
  }

  async function readTurnState(token, key) {
    let response;
    try { response = await call(TURN_STATE + '?key=' + encodeURIComponent(key), token); }
    catch { throw chatError('CHAT_BRIDGE_OFFLINE'); }
    if (response.status === 401 || response.status === 403) {
      void response.body?.cancel().catch(() => {}); throw chatError(authCode);
    }
    const value = await readReply(response);
    if (response.status !== 200 || value?.ok !== true || value.key !== key || !TURN_STATES.has(value.state)) {
      throw chatError('CHAT_UNAVAILABLE');
    }
    return value.state;
  }

  function delivery() {
    const entry = lastSubmission;
    if (!entry || entry.uncertain) return undefined;
    // DELIVERY_HTTP_V1（2026-11-30 修 0.2.9 已知问题 #1）：
    // 历史改走 HTTP 后 generation 每轮都会增长，原来「generation 必须相等」的判定
    // 让「她回了」永远认不出来（界面会一直显示"可能不回"）。改成只看新出现的助手行：
    // 有新助手行、且（无可比 requestId 或对得上）、且属于面板通道。
    entry.replyObserved ||= snapshot.messages.some(row => row.role === 'assistant' && !entry.previous.has(row.id) &&
      (entry.requestId === undefined || row.requestId === undefined || row.requestId === entry.requestId) &&
      (!existingBridge || isConsoleMessage(row, entry)));
    if (entry.replyObserved) return 'reply-observed';
    return now() < entry.until ? 'awaiting-log' : 'accepted-no-reply';
  }

  function stateData(connected, error) {
    const result = delivery();
    const checkingUnknown = lastSubmission?.uncertain === true && now() < lastSubmission.until;
    const resultError = lastSubmission?.uncertain && !checkingUnknown ? 'CHAT_OUTCOME_UNKNOWN' : undefined;
    const visibleMessages = existingBridge ? snapshot.messages.filter(row => isConsoleMessage(row)) : snapshot.messages;
    return {
      connected, busy: submitting || result === 'awaiting-log' || checkingUnknown,
      ...(existingBridge && turnState ? { turnState } : {}),
      messages: visibleMessages.map(({ id, role, text, at, requestId, toolReceipts }) => ({
        id, role, text, at, ...(requestId ? { requestId } : {}),
        ...(toolReceipts?.length ? { toolReceipts } : {}),
        ...(existingBridge ? { panelScoped: true } : {}),
      })),
      ...(existingBridge && visibleMessages.length < snapshot.messages.length ? { historyUnscoped: true } : {}),
      ...(result ? { delivery: result } : {}),
      ...(error || resultError ? { error: error || resultError } : {})
    };
  }

  async function inspect() {
    if (shutdown.signal.aborted) return stateData(false, 'CHAT_UNAVAILABLE');
    if (!origin) return stateData(false, 'CHAT_NOT_CONFIGURED');
    const history = readHistory().then(() => null, () => 'CHAT_HISTORY_UNAVAILABLE');
    try {
      const { token, key } = await credentials();
      await readConnection(token);
      if (existingBridge) {
        turnState = await readTurnState(token, key);
        if (turnState === 'channel_down') throw chatError('CHAT_DSH_OFFLINE');
      }
      const historyError = await history;
      return stateData(!historyError, historyError);
    } catch (error) {
      if (existingBridge) turnState = 'channel_down';
      await history;
      return stateData(false, error?.code ?? 'CHAT_UNAVAILABLE');
    }
  }

  function state() {
    stateRead ??= inspect().finally(() => { stateRead = undefined; });
    return stateRead;
  }

  async function send(text) {
    if (shutdown.signal.aborted) throw chatError('CHAT_UNAVAILABLE');
    if (!origin) throw chatError('CHAT_NOT_CONFIGURED');
    if (submitting) throw chatError('CHAT_BUSY');
    if (typeof text !== 'string' || !text.trim() || !text.isWellFormed() || Array.from(text).length > 2000) {
      throw chatError('INVALID_TEXT');
    }
    submitting = true;
    sending = deliver(text).finally(() => {
      submitting = false;
      sending = undefined;
    });
    return sending;
  }

  async function deliver(text) {
    await readHistory().catch(() => { throw chatError('CHAT_HISTORY_UNAVAILABLE'); });
    if (delivery() === 'awaiting-log' || (lastSubmission?.uncertain && now() < lastSubmission.until)) {
      throw chatError('CHAT_BUSY');
    }
    const { token, key } = await credentials();
    if (existingBridge) {
      await readConnection(token);
      // A health request can take time. Refresh the cursor immediately before
      // posting so rows produced while checking readiness are baseline history.
      await readHistory().catch(() => { throw chatError('CHAT_HISTORY_UNAVAILABLE'); });
    }
    if (shutdown.signal.aborted) throw chatError('CHAT_UNAVAILABLE');
    const attempt = { generation: snapshot.generation, previous: new Set(snapshot.messages.map(row => row.id)) };
    lastSubmission = undefined;
    function uncertain() {
      lastSubmission = { ...attempt, until: now() + waitMs, uncertain: true };
      throw chatError('CHAT_OUTCOME_UNKNOWN');
    }
    let response, body;
    try {
      response = await call(NOTIFY, token, { key, message: text, replyTo: 'console' });
    } catch (error) {
      if (error?.cause?.code === 'ECONNREFUSED') throw chatError('CHAT_BRIDGE_OFFLINE');
      uncertain();
    }
    if (existingBridge && response.status === 401) {
      void response.body?.cancel().catch(() => {});
      throw chatError(authCode);
    }
    try { body = await readReply(response); }
    catch { uncertain(); }
    if (response.status === 200 && body?.ok === true && (body.key === undefined || body.key === key)) {
      if (typeof body.requestId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(body.requestId)) {
        consoleRequestIds.add(body.requestId);
        while (consoleRequestIds.size > 100) consoleRequestIds.delete(consoleRequestIds.values().next().value);
      }
      lastSubmission = { ...attempt, until: now() + waitMs,
        ...(typeof body.requestId === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(body.requestId)
          ? { requestId: body.requestId } : {}) };
      if (existingBridge) turnState = 'delivered';
      return;
    }
    if (body?.ok === false) {
      if (response.status === 400 || response.status === 403) throw chatError('CHAT_BRIDGE_REJECTED');
      if (response.status === 401) throw chatError('CHAT_NOT_CONFIGURED');
      if (response.status === 503) throw chatError(existingBridge ? 'CHAT_DSH_OFFLINE' : 'CHAT_UNAVAILABLE');
      if (response.status >= 400) throw chatError('CHAT_BRIDGE_REJECTED');
      throw chatError('CHAT_BRIDGE_REJECTED');
    }
    uncertain();
  }

  async function close() {
    shutdown.abort();
    await Promise.allSettled([stateRead, sending]);
  }

  async function stickerAccess() {
    if (!origin || shutdown.signal.aborted) throw chatError('CHAT_NOT_CONFIGURED');
    const { key, token } = await credentials();
    return { origin: origin.origin, consoleToken: token, key, scope: key + '|user-to-dsh' };
  }
  return { state, send, close, stickerAccess };
}
