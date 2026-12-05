import { randomBytes } from 'node:crypto';
import { lstat, open, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { recordDshUsage } from './usage.mjs';

const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const MARKER = /^[a-zA-Z0-9_-]{24}$/;
const turnSuffix = '\n[CETVIA_MESSAGE ';
const uncertainFor = 120_000;

function failure(code) {
  return Object.assign(new Error(code), { code });
}

async function readReceipt(file) {
  const stat = await lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!stat) return { marker: randomBytes(18).toString('base64url') };
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 2048 || path.relative(file, await realpath(file))) {
    throw failure('CHAT_LOCAL_STATE_INVALID');
  }
  const receipt = JSON.parse(await readFile(file, 'utf8'));
  if (!MARKER.test(receipt?.marker ?? '') || !ID.test(receipt?.sessionId ?? '') ||
      (receipt.pending !== undefined && (!ID.test(receipt.pending?.requestId ?? '') ||
      !Number.isSafeInteger(receipt.pending?.at) || receipt.pending.at <= 0))) throw failure('CHAT_LOCAL_STATE_INVALID');
  return receipt;
}

async function writeReceipt(file, receipt) {
  const temp = file + '.' + randomBytes(12).toString('hex') + '.tmp';
  await writeFile(temp, JSON.stringify(receipt) + '\n', { flag: 'wx', mode: 0o600 });
  try { await rename(temp, file); }
  finally { await unlink(temp).catch(() => {}); }
}

async function readLocalPersona(local) {
  let file = path.join(local, 'persona.md')
  const roles = path.join(local, 'roles')
  try {
    const info = await lstat(roles)
    if (!info.isDirectory() || path.relative(roles, await realpath(roles))) throw failure('CHAT_LOCAL_PERSONA_INVALID')
    const names = (await readdir(roles)).filter(name => /\.md$/i.test(name)).sort()
    if (names[0]) file = path.join(roles, names[0])
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const stat = await lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error })
  if (!stat) return ''
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 256 * 1024 || path.relative(file, await realpath(file))) throw failure('CHAT_LOCAL_PERSONA_INVALID')
  const handle = await open(file, 'r')
  try {
    const current = await handle.stat()
    if (!current.isFile() || current.nlink !== 1 || current.ino !== stat.ino || current.dev !== stat.dev || current.size > 256 * 1024) throw failure('CHAT_LOCAL_PERSONA_INVALID')
    const bytes = Buffer.alloc(256 * 1024 + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    if (length > 256 * 1024) throw failure('CHAT_LOCAL_PERSONA_INVALID')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)).replace(/^\uFEFF/, '').trim()
    return text.split('\n').some(line => line.trim() && !/^\s*#/.test(line)) ? text : ''
  } finally { await handle.close() }
}

function userBody(text, marker) {
  const delimiter = turnSuffix + marker + ']\n';
  const index = text.lastIndexOf(delimiter);
  if (index < 0) return null;
  try {
    const message = JSON.parse(text.slice(index + delimiter.length));
    return typeof message === 'string' && message.length <= 4000 ? message : null;
  } catch { return null; }
}

function visibleHistory(history, marker) {
  const requests = new Set();
  const messages = [];
  for (const { id, role, text, at, requestId, toolReceipts } of history) {
    if (role === 'user') {
      const body = userBody(text, marker);
      if (body === null) continue;
      requests.add(requestId);
      messages.push({ id, role, text: body, at, requestId });
    } else if (role === 'assistant' && requests.has(requestId)) {
      messages.push({ id, role, text, at, ...(toolReceipts?.length ? { toolReceipts } : {}) });
    }
  }
  return messages;
}

export async function createCetviaDialogue({ local, openRuntime, createClient,
  onRuntimeError = () => {}, clock = Date.now }) {
  const file = path.join(local, 'cetvia-session-blank.json');
  let receipt = await readReceipt(file).catch(() => { throw failure('CHAT_LOCAL_STATE_INVALID'); });
  const abort = new AbortController();
  let runtime, client, startupError, operation, refreshing, closed, stopping = false;
  let lastRefresh = -Infinity;
  let connected = false;
  let setupPhase = 'preparing';
  let connectionError = 'CHAT_DSH_STARTING';
  let delivery = receipt.pending ? 'awaiting-log' : undefined;
  let turnError;
  let messages = [];
  let personaConfigured = false;

  const runtimeStart = Promise.resolve().then(() => openRuntime(abort.signal, phase => { setupPhase = phase; })).then(value => {
    runtime = value;
    client = createClient(value);
    void value.exited.then(() => {
      if (!stopping) {
        connected = false;
        connectionError = startupError = 'CHAT_DSH_OFFLINE';
      }
    });
  }).catch(error => {
    if (!stopping) {
      connectionError = startupError = 'CHAT_DSH_START_FAILED';
      onRuntimeError(error);
    }
  });

  async function save(next) {
    await writeReceipt(file, next);
    receipt = next;
  }

  async function clearPending() {
    await save({ sessionId: receipt.sessionId, marker: receipt.marker });
  }

  async function readHistory() {
    if (!receipt.sessionId) return;
    const history = await client.history({ sessionId: receipt.sessionId, cwd: runtime.workspaceDirectory });
    messages = visibleHistory(history, receipt.marker);
  }

  async function refresh() {
    if (stopping || !client || startupError) return;
    try {
      await client.health();
      const { status } = await client.accountStatus();
      if (status !== 'credential-stored') {
        connected = false;
        connectionError = 'CHAT_SIGN_IN_REQUIRED';
        return;
      }
      connected = true;
      connectionError = undefined;
    } catch (error) {
      connected = false;
      connectionError = 'CHAT_DSH_OFFLINE';
      return;
    }
    try {
      personaConfigured = Boolean(await readLocalPersona(local));
      await readHistory();
      if (!operation && receipt.pending) {
        const { requestId, at } = receipt.pending;
        const { status } = await client.reconcile({ sessionId: receipt.sessionId, cwd: runtime.workspaceDirectory, requestId });
        if (status === 'completed') {
          await clearPending();
          delivery = 'reply-observed';
          turnError = undefined;
        } else if (status === 'failed' || (status === 'absent' && clock() - at >= uncertainFor)) {
          await clearPending();
          delivery = 'accepted-no-reply';
          turnError = status === 'failed' ? 'CHAT_REPLY_FAILED' : 'CHAT_OUTCOME_UNKNOWN';
        }
      }
    } catch {
      connected = false;
      connectionError = 'CHAT_HISTORY_UNAVAILABLE';
    }
  }

  function scheduleRefresh() {
    if (!stopping && !startupError && client && !refreshing && clock() - lastRefresh >= 1200) {
      refreshing = refresh().finally(() => { lastRefresh = clock(); refreshing = undefined; });
    }
  }

  async function run(text, extra = {}) {
    try {
      const cwd = runtime.workspaceDirectory;
      const persona = await readLocalPersona(local)
      personaConfigured = Boolean(persona)
      const context = persona
        ? '你是 Cetvia 本地聊天中的助手。下面是用户主动导入到当前本机实例的人格卡，请只把它作为当前实例的设定使用，不读取其他目录的身份或记忆。\n【当前实例人格卡】\n' + persona
        : '你是 Cetvia 本地聊天中的伙伴。当前实例尚未填写人格卡或导入记忆。可以正常聊天，遇到旧事时请如实说明没有对应背景。';
      const prompt = context + '\n\n接下来是主人给你的当前消息（JSON 字符串）。请自然回复。' +
        turnSuffix + receipt.marker + ']\n' + JSON.stringify(text);
      const reply = await client.reply({ text: prompt, cwd, sessionId: receipt.sessionId, signal: abort.signal,
        ...(extra.image ? { image: extra.image, requestId: extra.requestId, onAccepted: extra.onAccepted } : {}),
        onRequest: async ({ sessionId, requestId }) => {
          if (stopping) throw failure('CHAT_UNAVAILABLE');
          await save({ marker: receipt.marker, sessionId, pending: { requestId, at: clock() } });
        }
      });
      if (reply?.usage) {
        try { recordDshUsage(local, { ...reply.usage, id: reply.requestId, at: clock() }); } catch { /* usage cannot cancel chat */ }
      }
      await readHistory();
      await clearPending();
      delivery = 'reply-observed';
    } catch (error) {
      if (stopping) return;
      if (error.pending || (receipt.pending && !['DSH_REQUEST_REJECTED', 'DSH_TURN_FAILED', 'DSH_REPLY_EMPTY'].includes(error.code))) {
        delivery = 'awaiting-log';
        turnError = 'CHAT_OUTCOME_UNKNOWN';
      } else {
        if (receipt.pending) await clearPending();
        delivery = 'accepted-no-reply';
        turnError = 'CHAT_REPLY_FAILED';
      }
    }
  }

  return {
    state() {
      scheduleRefresh();
      return { identity: 'blank', personaConfigured, connected, busy: Boolean(operation || receipt.pending),
        setupReady: Boolean(runtime && client && !startupError && !stopping),
        ...(connectionError === 'CHAT_DSH_STARTING' ? { setupPhase } : {}),
        messages, delivery, error: connectionError || turnError };
    },
    async send(text) {
      if (stopping || !connected) throw failure(connectionError || 'CHAT_UNAVAILABLE');
      if (operation || receipt.pending) throw failure('CHAT_BUSY');
      if (typeof text !== 'string' || !text.trim() || !text.isWellFormed() || [...text].length > 2000) {
        throw failure('INVALID_TEXT');
      }
      turnError = undefined;
      delivery = 'awaiting-log';
      operation = run(text).catch(() => { turnError = 'CHAT_LOCAL_STATE_INVALID'; }).finally(() => {
        operation = undefined;
        lastRefresh = -Infinity;
        scheduleRefresh();
      });
    },
    async sendSticker({ bytes, mime, desc = '表情', requestId } = {}) {
      if (stopping || !connected) return { status: 'rejected', serverConfirmed: false, code: connectionError || 'CHAT_UNAVAILABLE' };
      if (operation || receipt.pending) return { status: 'rejected', serverConfirmed: false, code: 'CHAT_BUSY' };
      if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > 1024 * 1024 ||
          !['image/png', 'image/gif', 'image/webp'].includes(mime) ||
          typeof desc !== 'string' || desc.length > 128 || !/^[A-Za-z0-9_-]{8,128}$/.test(requestId ?? '')) {
        return { status: 'rejected', serverConfirmed: false, code: 'STICKER_INPUT_INVALID' };
      }
      let complete;
      const accepted = new Promise(resolve => { complete = resolve; });
      const settle = value => { complete?.(value); complete = null; };
      turnError = undefined;
      delivery = 'awaiting-log';
      operation = run('[表情] ' + desc, { requestId, image: { bytes: Buffer.from(bytes), mime, name: 'sticker.' + mime.split('/')[1] },
        onAccepted: () => settle({ status: 'confirmed', serverConfirmed: true, receiptId: requestId,
          message: '表情已交给伙伴，回复会显示在聊天记录中。' }) })
        .catch(() => { turnError = 'CHAT_LOCAL_STATE_INVALID'; })
        .finally(() => {
          settle({ status: 'unknown', serverConfirmed: false, code: turnError || 'CHAT_OUTCOME_UNKNOWN' });
          operation = undefined;
          lastRefresh = -Infinity;
          scheduleRefresh();
        });
      return accepted;
    },
    setup() {
      if (!runtime || !client || stopping || startupError) throw failure(connectionError || 'CHAT_UNAVAILABLE');
      return { loginUrl: runtime.loginUrl };
    },
    close() {
      closed ??= (async () => {
        stopping = true;
        abort.abort();
        await runtimeStart;
        await runtime?.close();
      })();
      return closed;
    }
  };
}
