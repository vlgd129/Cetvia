import { mkdir, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createQqActions } from './qq-actions.mjs';
import { createQqLocalState } from './qq-local-state.mjs';

const providers = new Set(['onebot', 'snowluma', 'napcat', 'llonebot', 'lagrange']);
const accountPattern = /^[1-9]\d{0,15}$/;
const tokenPattern = /^[\x21-\x7e]{1,512}$/;
const wsPattern = /^ws:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/;
const eventAgeMs = 180_000;
const refreshMs = 3000;
const maxText = 2000;
const maxQueuedMessages = 8;
const dshFreshMs = 12_000;
const root = fileURLToPath(new URL('../', import.meta.url));

function invalidConfig() {
  return Object.assign(new Error('CETVIA_QQ_DIALOGUE_CONFIG_INVALID'), { code: 'CETVIA_QQ_DIALOGUE_CONFIG_INVALID' });
}

function qqId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && accountPattern.test(value) && Number.isSafeInteger(Number(value)) ? value : null;
}

function optionsFor({ provider = 'onebot', botQQ, ownerQQ, whitelist = [], connection }) {
  const accountId = qqId(botQQ);
  const owner = qqId(ownerQQ);
  const port = typeof connection?.url === 'string' ? Number(wsPattern.exec(connection.url)?.[1]) : NaN;
  const { accessToken = '' } = connection ?? {};
  if (!providers.has(provider) || !accountId || !owner || owner === accountId ||
      !Array.isArray(whitelist) || whitelist.length > 20 ||
      whitelist.some(value => !qqId(value) || qqId(value) === accountId) ||
      !Number.isInteger(port) || port < 1024 || port > 65535 ||
      typeof accessToken !== 'string' || (accessToken !== '' && !tokenPattern.test(accessToken))) throw invalidConfig();
  return { accountId, provider, peers: new Set([owner, ...whitelist.map(qqId)]),
    socket: { url: 'ws://127.0.0.1:' + port + '/', accessToken } };
}

function plainText(value) {
  if (typeof value !== 'string' || value.length > maxText * 2 || !value.isWellFormed() ||
      /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(value)) return null;
  const text = value.trim();
  return text && [...text].length <= maxText ? text : null;
}

function packetText(packet) {
  if (Array.isArray(packet?.message)) {
    if (!packet.message.length || packet.message.length > 32) return null;
    if (!packet.message.every(segment => segment?.type === 'text' && typeof segment.data?.text === 'string' &&
      segment.data.text.length <= maxText * 2)) return null;
    return plainText(packet.message.map(segment => segment.data.text).join(''));
  }
  if (typeof packet?.message !== 'string' || /\[CQ:/i.test(packet.message)) return null;
  return plainText(packet.message);
}

async function verifyPath(file, directory) {
  const [stat, resolved] = await Promise.all([lstat(file), realpath(file)]);
  if (path.relative(file, resolved) || (directory ? !stat.isDirectory() : (!stat.isFile() || stat.nlink !== 1))) {
    throw invalidConfig();
  }
}

async function localStorage(packageRoot) {
  if (!path.isAbsolute(packageRoot) || /^[\\/]{2}/.test(packageRoot)) throw invalidConfig();
  await verifyPath(packageRoot, true);
  const local = path.join(packageRoot, 'local');
  const own = path.join(local, 'cetviabridge');
  const workspace = path.join(own, 'qq-dsh-workspace');
  for (const directory of [local, own, workspace]) {
    await mkdir(directory).catch(error => { if (error.code !== 'EEXIST') throw error; });
    await verifyPath(directory, true);
  }
  const file = path.join(own, 'qq-outbox.db');
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    await verifyPath(file + suffix, false).catch(error => { if (error.code !== 'ENOENT') throw error; });
  }
  return { file, workspace };
}

async function loadRuntime() {
  const [transport, events, plans, delivery, ledger, messages] = await Promise.all([
    import('../framework/src/channels/onebot-client.mjs'),
    import('../framework/src/gateway/upstream-events.mjs'),
    import('../framework/src/channels/private-reply-plan.mjs'),
    import('../framework/src/channels/onebot-delivery.mjs'),
    import('../framework/src/storage/outbox.mjs'),
    import('../framework/src/storage/message-database.mjs'),
  ]);
  return { ...transport, ...events, ...plans, ...delivery, ...ledger, ...messages };
}

function rememberIncoming(database) {
  database.exec('CREATE TABLE IF NOT EXISTS cetvia_qq_incoming (event_key TEXT PRIMARY KEY, observed_at INTEGER NOT NULL) STRICT');
  return database.prepare('INSERT OR IGNORE INTO cetvia_qq_incoming (event_key, observed_at) VALUES (?, ?)');
}

function disabled() {
  return { state: () => ({ enabled: false, ready: false, state: 'disabled', lastOutcome: null }), async close() {} };
}

export async function startQqDialogue({
  enabled, toolsEnabled = false, groupTargets = [], groupAdminTargets = [], sendingEnabled = true, selfHeal = true,
  media, provider, botQQ, ownerQQ, whitelist, connection, dsh, getDsh, recordUsage, packageRoot = root, signal,
  qqEnabled = () => true,
} = {}, { modules, WebSocketImpl, clock = Date.now } = {}) {
  if (enabled !== true && toolsEnabled !== true) return disabled();
  if ((getDsh !== undefined && typeof getDsh !== 'function') || (enabled && !getDsh && !dsh)) throw invalidConfig();
  const config = optionsFor({ provider, botQQ, ownerQQ, whitelist, connection });
  if (signal?.aborted) return disabled();
  const { file, workspace } = await localStorage(packageRoot);
  const {
    OneBotClient, createVerifiedQqEvents, planPrivateReply, oneBotDelivery, Outbox, openMessageDatabase,
  } = modules ?? await loadRuntime();
  const mediaWireBytes = toolsEnabled ? 14 * 1024 * 1024 : undefined;
  const stop = new AbortController();
  const client = new OneBotClient({
    connection: () => config.socket, expectedSelfId: config.accountId, readOnly: false,
    connectTimeoutMs: 5000, requestTimeoutMs: 5000, maxFrameBytes: mediaWireBytes ?? 64 * 1024,
    maxQueuedFrames: toolsEnabled ? 8 : 32, reconnect: selfHeal,
    ...(WebSocketImpl ? { WebSocketImpl } : {}),
  });
  const events = createVerifiedQqEvents(client, config.accountId);
  const transport = oneBotDelivery(client, { timeoutMs: toolsEnabled ? 10000 : 5000, maxBytes: mediaWireBytes });
  let outbox, handle, database, reserve, localState;
  try {
    outbox = new Outbox({ file, provider: config.provider, accountId: config.accountId, maxBytes: mediaWireBytes });
    const claimed = outbox.senderState();
    handle = claimed.claimed
      ? outbox.recoverSender({ owner: 'cetvia-qq-dialogue', expectedGeneration: claimed.generation })
      : outbox.claimSender({ owner: 'cetvia-qq-dialogue' });
    database = openMessageDatabase(file);
    reserve = rememberIncoming(database);
    if (toolsEnabled) localState = createQqLocalState(database, { accountId: config.accountId, groups: groupTargets,
      peers: config.peers, clock });
  } catch {
    events.close();
    client.stop();
    try { if (handle) outbox.releaseSender(handle); } finally { database?.close(); outbox?.close(); }
    throw Object.assign(new Error('CETVIA_QQ_LEDGER_UNAVAILABLE'), { code: 'CETVIA_QQ_LEDGER_UNAVAILABLE' });
  }

  let operation;
  let active;
  let closing;
  let refreshing;
  let dshState = 'checking-dsh';
  let lastOutcome = null;
  let lastReadyAt = 0;
  const queue = [];
  const requests = new Set();
  let sending = Promise.resolve();
  let gateOpen = sendingEnabled;

  function write({ key, action, params, generation, signal: actionSignal }) {
    if (!gateOpen) {
      localState?.audit(action, 'blocked', key);
      return Promise.resolve({ status: 'rejected', code: 'CETVIA_QQ_WRITE_GATE_CLOSED' });
    }
    const scheduled = sending.then(async () => {
      if (!gateOpen) return { status: 'rejected', code: 'CETVIA_QQ_WRITE_GATE_CLOSED' };
      const retryKey = 'animation-retry:' + key;
      const previous = outbox.get(retryKey) ?? outbox.get(key);
      if ((!current(generation) || actionSignal?.aborted) && !previous) return { status: 'rejected', code: 'CETVIA_QQ_CANCELLED' };
      const serviceRequest = { key, action, params };
      if (localState) localState.audit(action, 'requested', key);
      outbox.enqueue(serviceRequest);
      const dispatch = request => transport(request, { isCurrent: () => gateOpen && current(generation) && !actionSignal?.aborted });
      const first = await outbox.dispatch(handle, key, dispatch);
      const animated = params.message?.some?.(segment => segment.type === 'image' &&
        (segment.data?.file?.startsWith('base64://R0lG') || segment.data?.file?.startsWith('base64://UklGR')));
      let result = outbox.get(retryKey) ?? first;
      // These failures happen before a gateway accepts any message bytes.
      if (animated && (result === first || result.status === 'pending') && first.status === 'rejected' &&
          ['NOT_CONNECTED', 'ACCOUNT_CHECK_FAILED'].includes(first.code) &&
          gateOpen && current(generation) && !actionSignal?.aborted) {
        outbox.enqueue({ ...serviceRequest, key: retryKey });
        result = await outbox.dispatch(handle, retryKey, dispatch);
      }
      try { localState?.audit(action, result.status, key); } catch { /* keep the durable result */ }
      return { status: result.status, messageId: result.messageId, code: result.code };
    });
    sending = scheduled.catch(() => {});
    return scheduled;
  }

  const qqActions = toolsEnabled ? createQqActions({ client, accountId: config.accountId, provider: config.provider,
    privateTargets: [...config.peers], groupTargets, groupAdminTargets, dispatchWrite: write,
    resolveMedia: media?.resolveMedia, importSticker: media && (asset => media.importAsset({ ...asset, kind: 'sticker' })),
    readState: localState,
  }) : null;

  function checkDsh() {
    if (refreshing) return refreshing;
    refreshing = (async () => {
      try {
        const current = getDsh ? await getDsh() : dsh;
        if (!current || stop.signal.aborted) { dshState = 'dsh-unavailable'; return null; }
        if ((await current.health())?.ok !== true) throw invalidConfig();
        if ((await current.accountStatus())?.status !== 'credential-stored') {
          dshState = 'dsh-login-required';
          return null;
        }
        dshState = 'ready';
        lastReadyAt = clock();
        return current;
      } catch {
        dshState = 'dsh-unavailable';
        return null;
      }
    })().finally(() => { refreshing = undefined; });
    return refreshing;
  }

  function current(generation) {
    return !stop.signal.aborted && qqEnabled() && events.getVerifiedGeneration() === generation;
  }

  function dshReady() {
    return dshState === 'ready' && clock() - lastReadyAt <= dshFreshMs;
  }

  function timely(packet) {
    if (!Number.isSafeInteger(packet.time)) return false;
    const age = clock() - packet.time * 1000;
    return age >= -30_000 && age <= eventAgeMs;
  }

  function plan(packet, peer, replyText) {
    return planPrivateReply({ inboxEvent: packet, provider: config.provider,
      accountId: config.accountId, ownerPeerId: peer, replyText });
  }

  async function reply({ packet, generation, peer, text, key }, turnSignal) {
    try {
      if (!current(generation) || !timely(packet)) { lastOutcome = 'not-sent'; return; }
      const model = await checkDsh();
      if (!model || !current(generation)) { lastOutcome = 'not-ready'; return; }
      if (reserve.run(key, clock()).changes !== 1) return;
      const answer = await model.reply({ cwd: workspace, signal: turnSignal,
        text: '你在回答一条 QQ 私聊。直接用纯文字回答，不调用工具。以下是对方的消息（JSON 字符串）：\n' + JSON.stringify(text) });
      if (answer?.usage && recordUsage) {
        try { await recordUsage({ ...answer.usage, id: answer.requestId, at: clock() }); } catch { /* reply still proceeds */ }
      }
      const answerText = plainText(answer?.text);
      if (!answerText || !current(generation)) { lastOutcome = 'not-sent'; return; }
      const send = plan(packet, peer, answerText);
      if (!send || send.key !== key) { lastOutcome = 'not-sent'; return; }
      const result = await write({ ...send, generation, signal: turnSignal });
      lastOutcome = ['confirmed', 'rejected', 'unknown'].includes(result?.status) ? result.status : 'unknown';
    } catch {
      lastOutcome = turnSignal.aborted ? 'not-sent' : 'unknown';
    }
  }

  function drain() {
    if (operation || stop.signal.aborted || !queue.length) return;
    const entry = queue.shift();
    active = { key: entry.key, controller: new AbortController() };
    operation = reply(entry, active.controller.signal).finally(() => {
      active = undefined;
      operation = undefined;
      drain();
    });
  }

  function clearPending() {
    queue.length = 0;
    active?.controller.abort();
  }

  const offClose = client.on('close', clearPending);
  const off = events.subscribeEvents((packet, generation) => {
    if (!current(generation)) return;
    localState?.observe(packet);
    if (!enabled || !gateOpen || !dshReady() || queue.length >= maxQueuedMessages ||
        packet?.post_type !== 'message' || packet.message_type !== 'private') return;
    const peer = qqId(packet.user_id ?? packet.sender?.user_id);
    if (!config.peers.has(peer) || !timely(packet)) return;
    const text = packetText(packet);
    if (!text) return;
    const selected = plan(packet, peer, text);
    if (!selected || active?.key === selected.key || queue.some(entry => entry.key === selected.key)) return;
    queue.push({ packet, generation, peer, text, key: selected.key });
    drain();
  });

  void client.start().catch(() => {});
  if (enabled) void checkDsh();
  const timer = enabled ? setInterval(() => { void checkDsh(); }, refreshMs) : undefined;
  timer?.unref?.();

  function close() {
    return closing ??= (async () => {
      stop.abort();
      clearInterval(timer);
      signal?.removeEventListener('abort', abort);
      off();
      offClose();
      clearPending();
      events.close();
      client.stop();
      try {
        await Promise.allSettled([operation, refreshing, sending, ...requests]);
        outbox.releaseSender(handle);
      } finally { database.close(); outbox.close(); }
    })();
  }

  function abort() { void close().catch(() => {}); }
  signal?.addEventListener('abort', abort, { once: true });
  if (signal?.aborted) abort();

  return {
    runAction(action, args, signal) {
      if (!qqActions || !qqEnabled() || stop.signal.aborted) throw Object.assign(new Error('CETVIA_QQ_TOOLS_DISABLED'), { code: 'CETVIA_QQ_TOOLS_DISABLED' });
      if (requests.size >= 4) throw Object.assign(new Error('CETVIA_QQ_BUSY'), { code: 'CETVIA_QQ_BUSY' });
      const actionSignal = signal ? AbortSignal.any([stop.signal, signal]) : stop.signal;
      const pending = qqActions.run(action, args, { signal: actionSignal }).finally(() => { requests.delete(pending); });
      requests.add(pending);
      return pending;
    },
    audit: (action, status) => localState?.audit(action, status),
    logs: limit => localState?.logs(limit) ?? [],
    receipt(requestId) {
      const key = 'cetvia-qq:' + requestId;
      const item = outbox.get('animation-retry:' + key) ?? outbox.get(key);
      return item ? { status: item.status, messageId: item.messageId, code: item.code } : null;
    },
    setWriteGate(open) {
      if (open === false) { gateOpen = false; clearPending(); }
      return { sendingEnabled: gateOpen };
    },
    state() {
      const upstream = events.state().status;
      const verified = upstream === 'verified';
      const ready = enabled && gateOpen && !stop.signal.aborted && verified && dshReady();
      const modelState = dshState === 'ready' && !dshReady() ? 'checking-dsh' : dshState;
      return { enabled, ready, toolsReady: !!qqActions && verified, sendingEnabled: gateOpen, selfHeal, lastOutcome,
        state: stop.signal.aborted ? 'closed' : verified ? modelState : upstream };
    },
    close,
  };
}
