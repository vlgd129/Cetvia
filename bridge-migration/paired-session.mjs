import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pairedCall } from './paired-transport.mjs';

const validId = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,254}$/;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

export class PairedSessionClient {
  constructor(call = pairedCall) {
    this.call = call;
    this.authorized = new Set();
    this.follows = new Set();
    this.streams = new Map();
    this.sessions = { prompt: (request, signal) => this.prompt(request, signal) };
    this.events = {
      follow: id => { if (typeof id === 'string' && validId.test(id)) this.follows.add(id); },
      forget: id => { this.follows.delete(id); this.streams.delete(id); },
      mux: (_, signal) => this.eventsForSessions(signal),
    };
  }

  async refresh(signal) {
    try {
      const value = await this.call('pairing/status', {}, { signal });
      if (value?.ready !== true || !Array.isArray(value.sessionIds) ||
          !value.sessionIds.every(id => typeof id === 'string' && validId.test(id))) throw Error('DSH_PAIRING_UNAVAILABLE');
      this.authorized = new Set(value.sessionIds);
      for (const id of this.streams.keys()) if (!this.authorized.has(id)) this.streams.delete(id);
      return value;
    } catch (error) {
      this.authorized.clear();
      this.streams.clear();
      throw error;
    }
  }

  requireSession(id) {
    if (!this.authorized.has(id)) throw Error('请在 DSH 的「Cetvia 本机配对」中授权这个小鲸会话。');
  }

  async poll(id, streamId, cursor, signal) {
    const result = await this.call('chat/poll', { sessionId: id, streamId, cursor }, { signal });
    if (!result || !uuid.test(result.streamId) || !Number.isSafeInteger(result.cursor) || result.cursor < 0 ||
        typeof result.reset !== 'boolean' || !Array.isArray(result.events) ||
        (result.reset && result.events.length) ||
        (!result.reset && (result.streamId !== streamId || result.cursor < cursor))) throw Error('DSH_PAIRING_INVALID_CURSOR');
    return result;
  }

  // Establish the live baseline before DSH accepts any message, including on the first turn.
  async baseline(id, signal) {
    this.requireSession(id);
    let stream = this.streams.get(id);
    if (stream) { await stream.ready; return stream; }
    stream = {};
    this.streams.set(id, stream);
    stream.ready = this.poll(id, null, null, signal).then(result => {
      if (!result.reset || result.events.length) throw Error('DSH_PAIRING_INVALID_BASELINE');
      stream.id = result.streamId;
      stream.cursor = result.cursor;
    }).catch(error => {
      if (this.streams.get(id) === stream) this.streams.delete(id);
      throw error;
    });
    await stream.ready;
    return stream;
  }

  async checkChat(mappedIds, signal) {
    await this.refresh(signal);
    const allowed = [...new Set(mappedIds)].filter(id => this.authorized.has(id));
    if (allowed.length === 0) throw Error('DSH_PAIRING_CHAT_REQUIRED');
    await Promise.all(allowed.map(id => this.baseline(id, signal)));
    return allowed.length;
  }

  async prompt(request, signal) {
    const { sessionId, content } = request;
    this.requireSession(sessionId);
    if (request.mode !== 'queue' || !Array.isArray(content) || content.length === 0 ||
        !content.every(part => part?.type === 'text' && typeof part.text === 'string')) {
      throw Error('本次配对仅授权文本消息。');
    }
    const text = content.map(part => part.text).join('\n');
    if (!text.trim() || Buffer.byteLength(text) > 65536) throw Error('配对消息需为 64 KiB 以内的非空文本。');
    const requestId = request.requestId ?? randomUUID();
    if (!uuid.test(requestId)) throw Error('本次配对消息的编号无效。');
    this.follows.add(sessionId);
    await this.baseline(sessionId, signal);
    const value = await this.call('chat/prompt', { sessionId, requestId, text }, { signal });
    if (value?.accepted !== true || value.requestId !== requestId) throw Error('DSH 未确认接收此次消息。');
    return { rpcId: requestId, result: { ok: true, value } };
  }

  async *eventsForSessions(signal) {
    while (!signal?.aborted) {
      const ids = [...this.follows].filter(id => this.authorized.has(id));
      const batches = await Promise.allSettled(ids.map(async sessionId => {
        const stream = await this.baseline(sessionId, signal);
        const batch = await this.poll(sessionId, stream.id, stream.cursor, signal);
        if (this.streams.get(sessionId) !== stream || !this.follows.has(sessionId)) return [];
        stream.id = batch.streamId;
        stream.cursor = batch.cursor;
        if (batch.failure) {
          if (batch.failure.code !== 'REPLY_INTERRUPTED' || !uuid.test(batch.failure.requestId)) throw Error('DSH_PAIRING_INVALID_RECEIPT');
          throw Error('DSH 已接收配对消息，但未取得完整回复。请求编号 ' + batch.failure.requestId);
        }
        return batch.events.map(event => ({ payload: { type: 'session/event', sessionId, event } }));
      }));
      for (const batch of batches) if (batch.status === 'fulfilled') yield* batch.value;
      const failed = batches.find(batch => batch.status === 'rejected');
      if (failed) throw failed.reason;
      await delay(ids.length ? 300 : 750, undefined, { signal });
    }
  }
}
