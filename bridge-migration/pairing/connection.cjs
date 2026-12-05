'use strict';

const path = require('node:path');
const { createHash, createPublicKey, randomUUID, verify } = require('node:crypto');
const { watch } = require('node:fs');
// The installer bundles both shared helpers beside the plugin; tests run from the source tree.
const bundledHelpers = require('node:fs').existsSync(path.join(__dirname,'tool-receipts.cjs'));
const {createTurnReceipts} = require(bundledHelpers ? './tool-receipts.cjs' : '../../whale-framework/portable/chat/tool-receipts.cjs');
const {panelDelivery} = require(bundledHelpers ? './console-receipts.cjs' : '../console-receipts.cjs');
const { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } = require('node:fs/promises');

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const requestName = new RegExp('^(' + uuid + ')\\.json$');
const usedName = new RegExp('^\\.' + uuid + '\\.used$');
const tempName = new RegExp('^\\.' + uuid + '\\.tmp$');
const validity = 10_000;
const maxEnvelope = 400 * 1024;
const maxText = 65536;
const validUuid = new RegExp('^' + uuid + '$', 'i');
const chatActions = Object.freeze(['session/follow', 'session/prompt']);

async function ensureDirectory(directory, create = false) {
  if (create) {
    try { await mkdir(directory, { mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = await lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(directory, await realpath(directory))) {
    throw Error('配对目录无效。');
  }
}

async function remove(file) {
  try { await unlink(file); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function readEnvelope(file) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maxEnvelope || path.relative(file, await realpath(file))) return null;
  const handle = await open(file, 'r');
  try {
    const current = await handle.stat();
    if (!current.isFile() || current.nlink !== 1 || current.dev !== stat.dev || current.ino !== stat.ino) return null;
    const buffer = Buffer.alloc(maxEnvelope + 1);
    const { bytesRead } = await handle.read(buffer);
    if (bytesRead > maxEnvelope) return null;
    try { return JSON.parse(buffer.toString('utf8', 0, bytesRead)); }
    catch { return null; }
  } finally { await handle.close(); }
}

function validEnvelope(input, id, key) {
  if (!input || input.version !== 1 || input.id !== id || Object.keys(input).length !== 6) return false;
  const { createdAt, method, payload, signature } = input;
  const age = Date.now() - createdAt;
  if (!Number.isSafeInteger(createdAt) || age < 0 || age >= validity) return false;
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
  if (method === 'pairing/status') {
    if (Object.keys(payload).length) return false;
  } else if (method === 'pairing/chat' || method === 'chat/prompt') {
    if (Object.keys(payload).length !== (method === 'chat/prompt' ? 3 : 2) ||
        (method === 'chat/prompt' && !validUuid.test(payload.requestId)) || typeof payload.sessionId !== 'string' ||
        typeof payload.text !== 'string' || !payload.text.trim() || Buffer.byteLength(payload.text) > maxText) return false;
  } else if (method === 'chat/poll') {
    if (Object.keys(payload).length !== 3 || typeof payload.sessionId !== 'string') return false;
    if (payload.streamId === null ? payload.cursor !== null :
        !validUuid.test(payload.streamId) || !Number.isSafeInteger(payload.cursor) || payload.cursor < 0) return false;
  } else return false;
  if (typeof signature !== 'string' || !/^[A-Za-z0-9+/]{86}==$/.test(signature)) return false;
  return verify(null, Buffer.from(JSON.stringify([1, id, createdAt, method, payload])), key, Buffer.from(signature, 'base64'));
}

async function chat(ctx, peer, sessionId, envelope, lifetime, onAdmit, onEvents) {
  const controller = new AbortController();
  const signal = AbortSignal.any([lifetime, peer.signal, controller.signal, AbortSignal.timeout(180_000)]);
  const base = { namespace: 'session', peer, signal };
  let iterator;
  try {
    const follow = { address: { kind: 'session', sessionId }, maxMessages: 1 };
    const stream = await ctx.typertGateway.stream({ ...base, method: 'follow', args: { request: follow } });
    iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    if (first.done || first.value?.type !== 'snapshot') throw Error('FOLLOW_UNAVAILABLE');
    signal.throwIfAborted();
    const requestId = envelope.payload.requestId || envelope.id;
    const request = { requestId, sessionId, mode: 'queue', content: [{ type: 'text', text: envelope.payload.text }] };
    const ack = await ctx.typertGateway.invoke({ ...base, method: 'prompt', args: { request } });
    if (ack?.accepted !== true) throw Error('PROMPT_UNAVAILABLE');
    await onAdmit?.();
    let currentTurn, requestedTurn;
    let unrelatedPrompt = false;
    let text = '';
    let startEvent, messageEvent;
    let ownerEvent;
    const receipts = createTurnReceipts(), panelCalls = new Map(), panelIds = new Set();
    while (!signal.aborted) {
      const frame = await iterator.next();
      if (frame.done) break;
      if (frame.value?.type !== 'event') continue;
      const { type, data, time, seq } = frame.value.event;
      if (type === 'turn/start' && Number.isSafeInteger(data.turn)) {
        if (requestedTurn !== undefined) throw Error('AMBIGUOUS_TURN');
        currentTurn = data.turn;
        startEvent = { type, time, seq, data: { turn: currentTurn } };
        unrelatedPrompt = false;
      }
      if (type === 'user/message' && currentTurn !== undefined) {
        if (requestedTurn === undefined && (data.turn === undefined || data.turn === currentTurn) &&
            data.source?.kind === 'user' && data.source.rpcId === requestId && data.source.principal?.kind === peer.principal.kind &&
            data.source.principal?.fingerprint === peer.principal.fingerprint) {
          requestedTurn = currentTurn;
          ownerEvent = {type,time,seq,data:{turn:currentTurn,source:{kind:'user',rpcId:requestId}}};
        }
        else unrelatedPrompt = true;
        if (requestedTurn === currentTurn && unrelatedPrompt) throw Error('AMBIGUOUS_TURN');
      }
      if (requestedTurn === undefined || data.turn !== requestedTurn) continue;
      receipts.observe(frame.value.event);
      const delivery = panelDelivery(frame.value.event,panelCalls);
      if (delivery && panelIds.size < 24) panelIds.add(delivery);
      if (type === 'assistant/message') {
        messageEvent = { type, time, seq };
        for (const part of data.message?.content ?? []) {
          if (part.type === 'text' && typeof part.text === 'string') text += part.text;
        }
        if (text.length > 64 * 1024) throw Error('RESPONSE_TOO_LARGE');
      }
      if (type === 'turn/end') {
        const completed = data.reason?.kind === 'completed' && Boolean(text.trim() || panelIds.size);
        const events = [startEvent,ownerEvent];
        if (completed) events.push({ type:'assistant/message', ...messageEvent, data: { turn: requestedTurn,
          message: { content: text ? [{ type:'text', text }] : [] }, cetviaPairedReceipts:receipts.list(), cetviaPanelDeliveries:[...panelIds] } });
        events.push({ type, time, seq, data: { turn: requestedTurn, reason: { kind: completed ? 'completed' : 'error' } } });
        onEvents?.(events);
        if (data.reason?.kind !== 'completed' || !text.trim()) throw Error('INCOMPLETE_TURN');
        return { sessionId, text };
      }
    }
    throw Error('INCOMPLETE_TURN');
  } finally {
    controller.abort();
    await iterator?.return?.();
  }
}

async function probe(ctx, peer, lifetime) {
  const controller = new AbortController();
  const signal = AbortSignal.any([lifetime, peer.signal, controller.signal, AbortSignal.timeout(3000)]);
  let iterator;
  try {
    const stream = await ctx.typertGateway.stream({ namespace: 'remoteAccess', method: 'follow', args: {}, signal, peer });
    iterator = stream[Symbol.asyncIterator]();
    const { value, done } = await iterator.next();
    return !done && value?.type === 'baseline' && value.owner === false;
  } finally {
    controller.abort();
    await iterator?.return?.();
  }
}

// root is the installer's ACL-protected bridge directory. The owner UI calls this only
// after confirming the public key (or loading an existing owner-confirmed grant).
async function startConnection(ctx, { root, publicKey, sessionIds = [] }) {
  if (!path.isAbsolute(root)) throw Error('桥接目录须使用绝对路径。');
  if (!Array.isArray(sessionIds) || sessionIds.length > 64 || new Set(sessionIds).size !== sessionIds.length ||
      !sessionIds.every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/.test(id))) {
    throw Error('授权会话编号无效。');
  }
  const key = createPublicKey(publicKey);
  if (key.asymmetricKeyType !== 'ed25519') throw Error('配对身份需要 Ed25519 公钥。');
  const fingerprint = createHash('sha256').update(key.export({ type: 'spki', format: 'der' })).digest('hex');
  const directory = path.join(root, 'pairing');
  const requests = path.join(directory, 'requests');
  const responses = path.join(directory, 'responses');
  await ensureDirectory(root);
  await ensureDirectory(directory, true);
  await Promise.all([ensureDirectory(requests, true), ensureDirectory(responses, true)]);
  const peer = ctx.connection.createPeer({ principal: Object.freeze({ kind: 'cetvia-pairing', fingerprint }), interactions: 'none' });
  const lifetime = new AbortController();
  let removePolicy;
  const sessions = new Map(sessionIds.map(id => [id, {
    streamId: randomUUID(), cursor: 0, batches: [], admitted: new Map(), activeChat: undefined
  }]));
  if (sessions.size) {
    try {
      const bindings = Array.from(sessions.keys(), id => ({ resource: { kind: 'session', id }, role: { actions: chatActions } }));
      removePolicy = ctx.remoteAccess.registerPolicy('cetvia-pairing', {
        bindings(principal) {
          if (lifetime.signal.aborted || principal.kind !== peer.principal.kind || principal.fingerprint !== fingerprint) return [];
          return bindings;
        }
      });
    } catch (error) {
      await peer.dispose();
      throw error;
    }
  }
  function recordEvents(session, events, failure) {
    if (lifetime.signal.aborted) return;
    session.batches.push({ cursor: ++session.cursor, events, ...(failure ? { failure } : {}) });
    if (session.batches.length > 48) session.batches.shift();
  }

  async function readCursor(payload, session) {
    const { streamId, cursor, batches } = session;
    if (payload.streamId !== streamId || payload.cursor > cursor || (batches[0] && payload.cursor < batches[0].cursor - 1)) {
      // Also check that DSH can open this exact authorized Session before announcing a baseline.
      const controller = new AbortController();
      const signal = AbortSignal.any([lifetime.signal, peer.signal, controller.signal, AbortSignal.timeout(5000)]);
      let iterator;
      try {
        const request = { address: { kind: 'session', sessionId: payload.sessionId }, maxMessages: 1 };
        const stream = await ctx.typertGateway.stream({ namespace: 'session', method: 'follow', args: { request }, signal, peer });
        iterator = stream[Symbol.asyncIterator]();
        const first = await iterator.next();
        if (first.done || first.value?.type !== 'snapshot') throw Error('FOLLOW_UNAVAILABLE');
      } finally { controller.abort(); await iterator?.return?.(); }
      return { streamId, cursor, reset: true, events: [] };
    }
    // Keep each response within the client's limit, preserving a complete turn per page.
    const next = batches.find(batch => batch.cursor > payload.cursor);
    return { streamId, cursor: next?.cursor ?? cursor, reset: false, events: next?.events ?? [],
      ...(next?.failure ? { failure: next.failure } : {}) };
  }

  async function respond(id, body) {
    const temp = path.join(responses, '.' + randomUUID() + '.tmp');
    await writeFile(temp, JSON.stringify({ id, ...body }), { flag: 'wx', mode: 0o600 });
    try {
      if (!lifetime.signal.aborted) await rename(temp, path.join(responses, id + '.json'));
    } finally { await remove(temp); }
  }

  async function processRequest(file, id) {
    const input = path.join(requests, file);
    const envelope = await readEnvelope(input);
    if (!validEnvelope(envelope, id, key) || lifetime.signal.aborted) {
      await remove(input);
      return;
    }
    // Exclusive creation also prevents replay after a Host reload or racing readers.
    try { await writeFile(path.join(requests, '.' + id + '.used'), '', { flag: 'wx', mode: 0o600 }); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      await remove(input);
      return;
    }
    await remove(input);
    if (lifetime.signal.aborted) return;
    if (envelope.method !== 'pairing/status') {
      const sessionId = envelope.payload.sessionId;
      const session = sessions.get(sessionId);
      if (!session) {
        await respond(id, { ok: false, code: 'SESSION_NOT_AUTHORIZED' });
      } else if (envelope.method === 'chat/poll') {
        let result;
        try { result = { ok: true, value: await readCursor(envelope.payload, session) }; }
        catch { result = { ok: false, code: 'FOLLOW_UNAVAILABLE' }; }
        await respond(id, result);
      } else if (envelope.method === 'chat/prompt' && session.admitted.has(envelope.payload.requestId)) {
        const cached = session.admitted.get(envelope.payload.requestId);
        const same = cached === createHash('sha256').update(envelope.payload.text).digest('hex');
        await respond(id, same ? { ok: true, value: { accepted: true, requestId: envelope.payload.requestId } }
          : { ok: false, code: 'REQUEST_ID_CONFLICT' });
      } else if (session.activeChat) {
        await respond(id, { ok: false, code: 'SESSION_BUSY' });
      } else {
        // A prompt may take minutes. Keep status probes responsive and admit only one local turn at a time.
        const streaming = envelope.method === 'chat/prompt';
        let acknowledged = false;
        const acknowledge = streaming ? async () => {
          const requestId = envelope.payload.requestId;
          session.admitted.set(requestId, createHash('sha256').update(envelope.payload.text).digest('hex'));
          if (session.admitted.size > 1024) session.admitted.delete(session.admitted.keys().next().value);
          acknowledged = true;
          await respond(id, { ok: true, value: { accepted: true, requestId } });
        } : undefined;
        let terminalBatch = false;
        session.activeChat = chat(ctx, peer, sessionId, envelope, lifetime.signal, acknowledge,
          streaming ? events => { recordEvents(session, events); terminalBatch = true; } : undefined)
          .then(value => streaming ? undefined : respond(id, { ok: true, value }),
            () => {
              if (!acknowledged) return respond(id, { ok: false, code: 'CHAT_INCOMPLETE' });
              if (!terminalBatch) recordEvents(session, [], { requestId: envelope.payload.requestId, code: 'REPLY_INTERRUPTED' });
            })
          .catch(() => {}).finally(() => { session.activeChat = undefined; });
      }
      return;
    }
    let ready = false;
    try { ready = await probe(ctx, peer, lifetime.signal); }
    catch { /* Report only an unavailable connection on the local transport. */ }
    if (!lifetime.signal.aborted) await respond(id, ready ? { ok: true, value: { ready: true, sessionIds: [...sessions.keys()] } } : { ok: false });
  }

  let lastCleanup = -Infinity;
  async function cleanOld(folder, names) {
    for (const name of names) {
      const file = path.join(folder, name);
      const stat = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; });
      if (stat?.isFile() && Date.now() - stat.mtimeMs > 2 * validity) await remove(file);
    }
  }

  async function poll() {
    await Promise.all([ensureDirectory(requests), ensureDirectory(responses)]);
    const files = await readdir(requests);
    for (const name of files) {
      if (lifetime.signal.aborted) return;
      const match = requestName.exec(name);
      if (match) {
        try { await processRequest(name, match[1]); }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
      }
    }
    if (Date.now() - lastCleanup >= 60_000) {
      await cleanOld(requests, files.filter(name => usedName.test(name) || tempName.test(name)));
      await cleanOld(responses, (await readdir(responses)).filter(name => requestName.test(name) || tempName.test(name)));
      lastCleanup = Date.now();
    }
  }

  let pending;
  function wake() {
    if (pending || lifetime.signal.aborted) return;
    pending = poll().catch(() => {}).finally(() => { pending = null; });
  }
  const fallback = setInterval(wake, 1500);
  fallback.unref();
  let watcher;
  try {
    watcher = watch(requests, { persistent: false }, (_, name) => { if (!name || requestName.test(name)) wake(); });
    watcher.on('error', () => watcher.close());
  } catch { /* The periodic check also handles filesystems without directory notifications. */ }
  wake();
  let stopped;
  function stop() {
    if (!stopped) {
      lifetime.abort();
      removePolicy?.();
      clearInterval(fallback);
      watcher?.close();
      stopped = Promise.all([pending, ...Array.from(sessions.values(), session => session.activeChat), peer.dispose()]).then(() => {});
    }
    return stopped;
  }
  stop.isAlive = () => !lifetime.signal.aborted && !peer.signal.aborted;
  return stop;
}

module.exports = { startConnection };
