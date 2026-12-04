import http from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import { MAX_MESSAGE_CHARS, MAX_REPLY_CHARS } from './conversation.mjs';
import { buildChatPrompt } from './prompt.mjs';

const PUBLIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/icon.png', ['icon.png', 'image/png']],
  ['/favicon.ico', ['icon.png', 'image/png']]
]);
const SECURITY_HEADERS = {
  'cache-control': 'no-store',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'cross-origin-resource-policy': 'same-origin'
};
const ERRORS = {
  BAD_JSON: '请求格式有误，请刷新页面后重试。',
  MESSAGE_SIZE: '请输入 1 到 2000 个字符。',
  MODEL_UNAVAILABLE: '本机模型暂不可用，请确认 Ollama 正在运行，再重试。',
  GENERATION_FAILED: '这次回复没生成完。你可以重新发送刚才的消息。'
};

function failure(code, status) { return Object.assign(new Error(ERRORS[code]), { status, publicMessage: ERRORS[code] }); }

function json(res, status, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  if (req.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json') throw failure('BAD_JSON', 415);
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length;
    if (bytes > 16384) {
      req.resume();
      throw failure('BAD_JSON', 413);
    }
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch {}
  throw failure('BAD_JSON', 400);
}

export function createChatServer({ memory, model, conversation, snapshotDate, assets = PUBLIC }) {
  let active;
  let shuttingDown = false;
  const server = http.createServer({ requestTimeout: 15000, headersTimeout: 10000 }, async (req, res) => {
    const address = server.address();
    const host = `127.0.0.1:${address.port}`;
    const origin = req.headers.origin;
    if (req.headers.host !== host || (origin && origin !== `http://${host}`) ||
        ['cross-site', 'same-site'].includes(req.headers['sec-fetch-site'])) {
      return json(res, 403, { message: '只能从本机聊天页面访问。' });
    }
    const route = req.url?.split('?', 1)[0];
    try {
      if (req.method === 'GET' && assets.has(route)) {
        const [file, type] = assets.get(route);
        const bytes = fs.readFileSync(new URL(`./public/${file}`, import.meta.url));
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': type });
        return res.end(bytes);
      }
      if (req.method === 'GET' && route === '/api/state') {
        return json(res, 200, {
          personaName: memory.identity.name,
          app: 'whale-chat-preview',
          memoryCount: memory.stats.indexedMemories,
          snapshotDate,
          model: await model.status(),
          busy: Boolean(active),
          messages: conversation.messages()
        });
      }
      if (req.method !== 'POST' || !['/api/chat', '/api/clear'].includes(route)) {
        return json(res, 404, { message: '页面不存在。' });
      }
      const body = await readJson(req);
      if (shuttingDown) return json(res, 503, { message: '聊天服务正在关闭。' });
      if (active) return json(res, 409, { message: '小鲸正在回复，请等这条完成。' });
      if (route === '/api/clear') {
        conversation.newSession();
        return json(res, 200, { messages: [] });
      }
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message || message.length > MAX_MESSAGE_CHARS) throw failure('MESSAGE_SIZE', 400);

      const controller = new AbortController();
      active = controller;
      const disconnect = () => controller.abort();
      res.once('close', disconnect);
      const session = conversation.session();
      const sentAt = Date.now();
      try {
        const status = await model.status();
        if (!status.ready) return json(res, 503, { message: status.message || ERRORS.MODEL_UNAVAILABLE });
        if (controller.signal.aborted) return;
        const messages = buildChatPrompt({ memory, turns: conversation.turns(session, 12), message });
        res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': 'application/x-ndjson; charset=utf-8' });
        res.flushHeaders();
        let reply = '';
        for await (const text of model.stream({ messages, signal: controller.signal })) {
          controller.signal.throwIfAborted();
          if (typeof text !== 'string' || reply.length + text.length > MAX_REPLY_CHARS) throw failure('GENERATION_FAILED', 502);
          reply += text;
          if (!res.write(JSON.stringify({ type: 'delta', text }) + '\n')) {
            await once(res, 'drain', { signal: controller.signal });
          }
        }
        controller.signal.throwIfAborted();
        if (!reply.trim() || !conversation.save({ session, message, reply: reply.trim(), sentAt })) throw failure('GENERATION_FAILED', 502);
        res.end(JSON.stringify({ type: 'done', messages: conversation.messages(session) }) + '\n');
      } catch {
        if (controller.signal.aborted || res.destroyed) return;
        if (!res.headersSent) return json(res, 502, { message: ERRORS.GENERATION_FAILED });
        res.end(JSON.stringify({ type: 'error', message: ERRORS.GENERATION_FAILED }) + '\n');
      } finally {
        res.off('close', disconnect);
        active = undefined;
      }
    } catch (error) {
      if (!res.headersSent && !res.destroyed) json(res, error.status ?? 500, { message: error.publicMessage ?? '本地聊天暂时出错。' });
    }
  });
  server.on('close', () => { shuttingDown = true; active?.abort(); });
  return server;
}
