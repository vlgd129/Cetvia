import { createHash, randomUUID } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import receipts from '../chat/tool-receipts.cjs';
import { presetId as trustedId, presetName as trustedName, presetDocument as trustedDocument } from './profile.mjs';

const MAX_RPC_BYTES = 2 * 1024 * 1024;
const MAX_PROMPT_CHARS = 32_000;
const MAX_TEXT_CHARS = 32_000;
const ID = /^[a-zA-Z0-9_-]{1,128}$/;
const CODE = /^[a-zA-Z0-9_:/-]{1,96}$/;

function fail(code, info = {}) {
  return Object.assign(new Error(code), { code, ...info });
}

function bounded(value, fallback, minimum, maximum) {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || value < minimum || value > maximum) throw fail('DSH_CONFIG_INVALID');
  return value;
}

function loopbackOrigin(value) {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:\d{1,5}\/?$/.test(value)) {
    throw fail('DSH_ORIGIN_INVALID');
  }
  let origin;
  try { origin = new URL(value); } catch { throw fail('DSH_ORIGIN_INVALID'); }
  if ((!origin.port && !/:80\/?$/.test(value)) || origin.port === '0') throw fail('DSH_ORIGIN_INVALID');
  return origin.origin;
}

function isAbsoluteLocal(value) {
  return typeof value === 'string' && path.isAbsolute(value) && !/^[\\/]{2}/.test(value);
}

async function localDirectory(cwd) {
  if (!isAbsoluteLocal(cwd) || path.resolve(cwd) === path.parse(cwd).root) throw fail('DSH_CWD_INVALID');
  try {
    const [stat, resolved] = await Promise.all([lstat(cwd), realpath(cwd)]);
    if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(cwd, resolved)) throw fail('DSH_CWD_INVALID');
    return resolved;
  } catch { throw fail('DSH_CWD_INVALID'); }
}

function normalizeDocument(value) {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : null;
}

async function readCookie(file, name) {
  if (!isAbsoluteLocal(file)) throw fail('DSH_AUTH_CONFIG_INVALID');
  try {
    const [before, resolved] = await Promise.all([lstat(file), realpath(file)]);
    if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 ||
        path.relative(file, resolved) || before.size > 4096) throw fail('DSH_AUTH_CONFIG_INVALID');
    const handle = await open(file, 'r');
    try {
      const current = await handle.stat();
      if (!current.isFile() || current.nlink !== 1 || current.dev !== before.dev || current.ino !== before.ino) {
        throw fail('DSH_AUTH_CONFIG_INVALID');
      }
      const bytes = Buffer.alloc(4097);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead > 4096) throw fail('DSH_AUTH_CONFIG_INVALID');
      const cookie = bytes.subarray(0, bytesRead).toString('utf8').trim();
      if (!validCookie(cookie, name)) throw fail('DSH_AUTH_CONFIG_INVALID');
      return cookie;
    } finally { await handle.close(); }
  } catch { throw fail('DSH_AUTH_CONFIG_INVALID'); }
}

function validCookie(cookie, name) {
  return typeof cookie === 'string' && cookie.startsWith(name + '=') &&
    /^[a-zA-Z0-9._~-]{12,3500}$/.test(cookie.slice(name.length + 1));
}

async function boundedJson(response) {
  if (!response.body) throw fail('DSH_BAD_RESPONSE');
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RPC_BYTES) {
        await reader.cancel().catch(() => {});
        throw fail('DSH_RESPONSE_TOO_LARGE');
      }
      chunks.push(Buffer.from(value));
    }
    try { return JSON.parse(Buffer.concat(chunks, size).toString('utf8')); }
    catch { throw fail('DSH_BAD_RESPONSE'); }
  } finally { reader.releaseLock(); }
}

function messageText(message) {
  if (!Array.isArray(message?.content)) return '';
  return message.content.filter(item => item?.type === 'text' && typeof item.text === 'string')
    .map(item => item.text).join('\n').trim().slice(0, MAX_TEXT_CHARS);
}

function eventPage(value, top) {
  if (!Array.isArray(value?.records) || typeof value.hasMore !== 'boolean' ||
      (value.records.length === 0 && (top >= 0 || value.hasMore))) throw fail('DSH_BAD_HISTORY');
  const events = value.records.map(({ type, event }) => {
    if (type !== 'event' || !event || typeof event.type !== 'string' ||
        !Number.isSafeInteger(event.seq) || event.seq < 0) throw fail('DSH_BAD_HISTORY');
    return event;
  });
  if (events.length && (events.at(-1).seq !== top || events.some((event, index) =>
    index > 0 && event.seq !== events[index - 1].seq + 1) || value.hasMore !== (events[0].seq > 0))) {
    throw fail('DSH_BAD_HISTORY');
  }
  return events;
}

function visibleTurns(events) {
  const turns = [];
  let current;
  for (const event of events) {
    if (event.type === 'turn/start') {
      const turn = event.data?.turn;
      current = Number.isSafeInteger(turn) && turn > 0 ? { turn, users: [], assistants: [], end: null, receipts: receipts.createTurnReceipts() } : undefined;
      if (current) turns.push(current);
      continue;
    }
    if (!current || current.end) continue;
    if (current.users.length === 1 && (event.data?.turn === undefined || event.data.turn === current.turn)) current.receipts.observe(event);
    if (event.type === 'user/message' && event.data?.source?.kind === 'user') {
      current.users.push(event);
    } else if (event.type === 'assistant/message' && event.data?.turn === current.turn && current.users.length) {
      const content = event.data.message?.content;
      const text = Array.isArray(content) && content.length > 0 &&
        content.every(block => (block?.type === 'text' || block?.type === 'reasoning') && typeof block.text === 'string')
        ? messageText(event.data.message) : '';
      current.assistants.push({ event, text });
    } else if (event.type === 'turn/end' && event.data?.turn === current.turn) {
      current.end = event;
    }
  }
  return turns;
}

function turnText(turn) {
  return turn.assistants.map(item => item.text).filter(Boolean).join('\n').slice(0, MAX_TEXT_CHARS);
}

function turnsForRequest(turns, requestId) {
  return turns.filter(turn => turn.users.some(user => user.data.source.rpcId === requestId));
}

function turnForRequest(turns, requestId) {
  const matches = turnsForRequest(turns, requestId);
  if (matches.length > 1 || matches[0]?.users.length > 1) throw fail('DSH_REPLY_UNCORRELATED');
  return matches[0];
}

function matchedReply(events, requestId) {
  const turn = turnForRequest(visibleTurns(events), requestId);
  if (!turn?.end) return null;
  if (turn.end.data.reason?.kind !== 'completed') throw fail('DSH_TURN_FAILED');
  const text = turnText(turn);
  if (!text) throw fail('DSH_REPLY_EMPTY');
  const counters = turn.assistants.map(item => item.event.data.usage);
  const valid = value => Number.isSafeInteger(value) && value >= 0;
  let usage;
  if (counters.length && counters.every(row => valid(row?.inputTokens) && valid(row?.outputTokens) &&
      [row.cacheReadTokens, row.cacheWriteTokens].every(value => value === undefined || valid(value)))) {
    const inputTokens = counters.reduce((sum, row) => sum + row.inputTokens + (row.cacheReadTokens ?? 0) + (row.cacheWriteTokens ?? 0), 0);
    const outputTokens = counters.reduce((sum, row) => sum + row.outputTokens, 0);
    if (valid(inputTokens) && valid(outputTokens)) usage = { inputTokens, outputTokens };
  }
  return { text, ...(usage ? { usage } : {}) };
}

export function createDshClient(config = {}, { fetchImpl = globalThis.fetch } = {}) {
  const origin = loopbackOrigin(config.origin);
  const presetDocument = normalizeDocument(trustedDocument);
  if (config.presetId !== trustedId || (config.presetName ?? trustedName) !== trustedName ||
      (config.presetDocument !== undefined && normalizeDocument(config.presetDocument) !== presetDocument)) {
    throw fail('DSH_PRESET_UNTRUSTED');
  }
  const { launchToken, cookieFile } = config;
  if (typeof fetchImpl !== 'function' ||
      (launchToken === undefined ? !isAbsoluteLocal(cookieFile)
        : cookieFile !== undefined || typeof launchToken !== 'string' || !/^[a-zA-Z0-9_-]{16,1024}$/.test(launchToken))) {
    throw fail('DSH_AUTH_CONFIG_INVALID');
  }
  const callTimeout = bounded(config.timeoutMs, 8000, 100, 30_000);
  const replyTimeout = bounded(config.replyTimeoutMs, 90_000, 100, 300_000);
  const pollInterval = bounded(config.pollIntervalMs, 450, 10, 5000);
  const cookieName = 'dsh-auth-' + createHash('sha256').update(new URL(origin).host).digest('base64url');
  let cookiePromise;
  let busy = false;

  async function ensureCookie() {
    if (!cookiePromise) {
      const acquisition = (async () => {
        if (cookieFile !== undefined) return readCookie(cookieFile, cookieName);
        const exchange = new URL('/', origin);
        exchange.searchParams.set('token', launchToken);
        let response;
        try {
          response = await fetchImpl(exchange, { redirect: 'manual', signal: AbortSignal.timeout(callTimeout) });
        } catch { throw fail('DSH_AUTH_UNAVAILABLE'); }
        const location = response.headers.get('location');
        let sameOrigin = true;
        if (location) {
          try { sameOrigin = new URL(location, origin).origin === origin; } catch { sameOrigin = false; }
        }
        const cookies = response.headers.getSetCookie()
          .map(value => value.split(';', 1)[0])
          .filter(value => validCookie(value, cookieName));
        await response.body?.cancel().catch(() => {});
        if (response.status < 200 || response.status >= 400 || cookies.length !== 1 || !sameOrigin) {
          throw fail('DSH_AUTH_UNAVAILABLE');
        }
        return cookies[0];
      })();
      cookiePromise = acquisition;
      void acquisition.catch(() => { if (cookiePromise === acquisition) cookiePromise = undefined; });
    }
    return cookiePromise;
  }

  async function rpc(method, args, signal, mutation = false) {
    const cookie = await ensureCookie();
    const rpcId = randomUUID();
    const timeout = AbortSignal.timeout(callTimeout);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    if (combined.aborted) throw fail('DSH_TIMEOUT');
    let response, envelope;
    try {
      response = await fetchImpl(new URL('/api/' + method, origin), {
        method: 'POST', redirect: 'error', signal: combined,
        headers: { cookie, origin, 'content-type': 'application/json' },
        body: JSON.stringify({ type: 'client-request', rpcId, method, payload: { args } })
      });
      if (response.status === 401 || response.status === 403) {
        await response.body?.cancel().catch(() => {});
        cookiePromise = undefined;
        throw fail('DSH_AUTH_REQUIRED');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw fail('DSH_HTTP_ERROR');
      }
      envelope = await boundedJson(response);
      if (envelope?.type !== 'server-response' || envelope.rpcId !== rpcId || typeof envelope.result?.ok !== 'boolean') {
        throw fail('DSH_BAD_RESPONSE');
      }
    } catch (error) {
      if (error.code === 'DSH_AUTH_REQUIRED') throw error;
      if (mutation) throw fail('DSH_SUBMISSION_UNCERTAIN', { pending: true });
      throw fail(combined.aborted ? 'DSH_TIMEOUT' : 'DSH_UNAVAILABLE');
    }
    if (!envelope.result.ok) {
      const remoteCode = envelope.result.error?.code;
      throw fail('DSH_REQUEST_REJECTED', { remoteCode: typeof remoteCode === 'string' && CODE.test(remoteCode) ? remoteCode : undefined });
    }
    return envelope.result.value;
  }

  const sessionRpc = (method, request, signal, mutation) => rpc('session/' + method, { request }, signal, mutation);

  async function health() {
    const read = await rpc('agentPresets/read', { agentPreset: trustedId });
    if (read?.agentPreset !== trustedId || read.name !== trustedName || normalizeDocument(read.content) !== presetDocument) {
      throw fail('DSH_PRESET_UNTRUSTED');
    }
    const roster = await rpc('agentPresets/list', {});
    const entries = Array.isArray(roster?.presets) ? roster.presets.filter(item => item?.id === trustedId) : [];
    if (entries.length !== 1 || entries[0].broken !== undefined || entries[0].name !== trustedName) {
      throw fail('DSH_PRESET_UNAVAILABLE');
    }
    return { ok: true };
  }

  async function accountStatus() {
    const state = await rpc('account/getState', {});
    if (!['credential-stored', 'signed-out'].includes(state?.status)) throw fail('DSH_ACCOUNT_STATUS_INVALID');
    return { status: state.status };
  }

  async function verifiedProjection(sessionId, cwd, signal) {
    if (typeof sessionId !== 'string' || !ID.test(sessionId)) throw fail('DSH_SESSION_INVALID');
    const result = await sessionRpc('projections', { sessionId }, signal);
    if (result?.kind !== 'sequenced' || !Number.isSafeInteger(result.asOfSeq) || result.asOfSeq < -1 ||
        result?.values?.agentPreset !== trustedId || typeof result?.values?.workingDirectory !== 'string' ||
        !isAbsoluteLocal(result.values.workingDirectory) || path.relative(cwd, result.values.workingDirectory)) {
      throw fail('DSH_SESSION_UNVERIFIED');
    }
    const selected = result.values.modelSelection?.next;
    if (selected != null && selected.provider !== 'deepseek-account') throw fail('DSH_PROVIDER_UNVERIFIED');
    return result.asOfSeq;
  }

  async function openSession({ cwd, sessionId, signal } = {}) {
    const verifiedCwd = await localDirectory(cwd);
    await health();
    if (signal?.aborted) throw fail('DSH_CANCELLED');
    if (sessionId === undefined) {
      const result = await sessionRpc('create', { cwd: verifiedCwd, agentPreset: trustedId }, signal, true);
      if (result?.agentPreset !== trustedId || typeof result?.sessionId !== 'string' || !ID.test(result.sessionId)) {
        throw fail('DSH_SESSION_UNVERIFIED');
      }
      sessionId = result.sessionId;
    }
    await verifiedProjection(sessionId, verifiedCwd, signal);
    return { sessionId };
  }

  async function page(sessionId, top, beforeSeq, signal, maxMessages = 60) {
    const request = { address: { kind: 'session', sessionId }, throughSeq: top, maxMessages };
    if (beforeSeq !== undefined) request.beforeSeq = beforeSeq;
    const result = await sessionRpc('page', request, signal);
    return eventPage(result, beforeSeq === undefined ? top : beforeSeq - 1);
  }

  async function after(sessionId, from, top, signal) {
    if (from > top) throw fail('DSH_BAD_HISTORY');
    const pages = [];
    let beforeSeq;
    for (let index = 0; index < 8; index++) {
      const events = await page(sessionId, top, beforeSeq, signal);
      pages.unshift(events);
      if (!events.length || events[0].seq <= from + 1) return pages.flat().filter(event => event.seq > from);
      beforeSeq = events[0].seq;
    }
    throw fail('DSH_HISTORY_LIMIT');
  }

  async function recentTurns({ sessionId, cwd }) {
    const verifiedCwd = await localDirectory(cwd);
    await health();
    const top = await verifiedProjection(sessionId, verifiedCwd);
    const latest = await page(sessionId, top);
    // A message-aligned page can start mid-turn. Include one preceding page so
    // turns at that boundary have an opportunity to include their start event.
    const older = latest[0]?.seq > 0 ? await page(sessionId, top, latest[0].seq) : [];
    return visibleTurns([...older, ...latest]);
  }

  async function history({ sessionId, cwd } = {}) {
    if (sessionId === undefined) return [];
    const turns = await recentTurns({ sessionId, cwd });
    const rows = [];
    for (const turn of turns) {
      for (const event of turn.users) {
        const requestId = event.data.source.rpcId;
        const text = messageText(event.data);
        if (typeof requestId === 'string' && ID.test(requestId) && text && Number.isFinite(event.time)) {
          rows.push({ id: String(event.seq), role: 'user', text, at: event.time, requestId });
        }
      }
      const requestId = turn.users[0]?.data.source.rpcId;
      if (turn.users.length !== 1 || typeof requestId !== 'string' || !ID.test(requestId) ||
          turn.end?.data?.reason?.kind !== 'completed' || !Number.isFinite(turn.end.time) ||
          turnsForRequest(turns, requestId).length !== 1) continue;
      const text = turnText(turn);
      const toolReceipts = turn.receipts.list();
      if (text) rows.push({ id: String(turn.end.seq), role: 'assistant', text, at: turn.end.time, requestId,
        ...(toolReceipts.length ? { toolReceipts } : {}) });
    }
    return rows.slice(-100);
  }

  async function reconcile({ sessionId, cwd, requestId } = {}) {
    if (typeof requestId !== 'string' || !ID.test(requestId)) throw fail('DSH_INPUT_INVALID');
    const turns = await recentTurns({ sessionId, cwd });
    const matches = turnsForRequest(turns, requestId);
    if (!matches.length) return { status: 'absent' };
    if (matches.length !== 1 || matches[0].users.length !== 1) return { status: 'pending' };
    const [turn] = matches;
    if (!turn.end) return { status: 'pending' };
    const text = turnText(turn);
    if (turn.end.data.reason?.kind !== 'completed' || !text) return { status: 'failed' };
    return { status: 'completed', text };
  }

  async function reply({ text, cwd, sessionId, onSession, onRequest, onAccepted, image, requestId: suppliedId, signal: callerSignal } = {}) {
    if (typeof text !== 'string' || !text.trim() || text.length > MAX_PROMPT_CHARS ||
        (onSession !== undefined && typeof onSession !== 'function') ||
        (onRequest !== undefined && typeof onRequest !== 'function') ||
        (onAccepted !== undefined && typeof onAccepted !== 'function') ||
        (callerSignal !== undefined && !(callerSignal instanceof AbortSignal)) ||
        (suppliedId !== undefined && (typeof suppliedId !== 'string' || !/^[A-Za-z0-9_-]{8,128}$/.test(suppliedId))) ||
        (image !== undefined && (!(image?.bytes instanceof Uint8Array) || !image.bytes.byteLength ||
          image.bytes.byteLength > 1024 * 1024 || !['image/png', 'image/gif', 'image/webp'].includes(image.mime) ||
          typeof image.name !== 'string' || image.name.length > 160 || /[\\/:\x00-\x1f]/.test(image.name)))) throw fail('DSH_INPUT_INVALID');
    if (callerSignal?.aborted) throw fail('DSH_CANCELLED');
    if (busy) throw fail('DSH_BUSY');
    busy = true;
    try {
      ({ sessionId } = await openSession({ cwd, sessionId, signal: callerSignal }));
      const verifiedCwd = await localDirectory(cwd);
      if (onSession) await onSession({ sessionId });
      const from = await verifiedProjection(sessionId, verifiedCwd, callerSignal);
      const requestId = suppliedId ?? randomUUID();
      if (onRequest) await onRequest({ sessionId, requestId });
      if (callerSignal?.aborted) throw fail('DSH_CANCELLED', { sessionId, requestId });
      let accepted;
      try {
        accepted = await sessionRpc('prompt', { sessionId, requestId, mode: 'queue',
          content: [{ type: 'text', text: text.trim() }, ...(image ? [{ type: 'image', mediaType: image.mime,
            data: Buffer.from(image.bytes).toString('base64'), name: image.name }] : [])] }, callerSignal, true);
      } catch (error) {
        throw Object.assign(error, { sessionId, requestId });
      }
      if (accepted?.accepted !== true) throw fail('DSH_SUBMISSION_UNCERTAIN', { pending: true, sessionId, requestId });
      if (onAccepted) {
        try { await onAccepted({ sessionId, requestId }); }
        catch { throw fail('DSH_REPLY_PENDING', { pending: true, sessionId, requestId }); }
      }
      const deadline = AbortSignal.timeout(replyTimeout);
      const signal = callerSignal ? AbortSignal.any([deadline, callerSignal]) : deadline;
      try {
        while (!signal.aborted) {
          const top = await verifiedProjection(sessionId, verifiedCwd, signal);
          if (top > from) {
            const result = matchedReply(await after(sessionId, from, top, signal), requestId);
            if (result !== null) return { ...result, sessionId, requestId };
          } else if (top < from) {
            throw fail('DSH_BAD_HISTORY');
          }
          await sleep(pollInterval, undefined, { signal });
        }
      } catch (error) {
        if (['DSH_TURN_FAILED', 'DSH_REPLY_EMPTY'].includes(error.code)) {
          throw Object.assign(error, { sessionId, requestId });
        }
        if (!signal.aborted) throw fail('DSH_REPLY_UNVERIFIED', { pending: true, sessionId, requestId });
      }
      throw fail(callerSignal?.aborted ? 'DSH_REPLY_CANCELLED' : 'DSH_REPLY_PENDING',
        { pending: true, sessionId, requestId });
    } finally { busy = false; }
  }
  return Object.freeze({ health, accountStatus, openSession, reply, history, reconcile });
}

