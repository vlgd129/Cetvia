import { createHmac } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

const EVENT_TYPES = new Set(['message', 'message_sent', 'notice', 'request', 'meta_event']);
const QQ_ID = /^[1-9][0-9]{0,31}$/;
const LOOPBACK_URL = /^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]+)?(?:\/|$)/i;

function fail(code) {
  throw Object.assign(new TypeError(code), { code });
}

function accountKey(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value);
  return typeof value === 'string' && QQ_ID.test(value) ? value : null;
}

function checkedTarget(value) {
  // Local delivery only. External reporting would also require a secret,
  // TLS, and an independently reviewed destination policy.
  if (typeof value !== 'string' || value !== value.trim() || !LOOPBACK_URL.test(value) || /[\r\n\t?#\\]/u.test(value)) {
    fail('INVALID_QQ_EVENT_REPORT_URL');
  }
  let target;
  try { target = new URL(value); } catch { fail('INVALID_QQ_EVENT_REPORT_URL'); }
  if (!['127.0.0.1', '[::1]'].includes(target.hostname) || target.username || target.password || target.port === '0') {
    fail('INVALID_QQ_EVENT_REPORT_URL');
  }
  return target;
}

function boundedInteger(value, max) {
  return Number.isSafeInteger(value) && value > 0 && value <= max;
}

// OneBot v11 posts the event JSON with X-Self-ID and, if configured, an
// HMAC-SHA1 of the exact body in X-Signature. The subscriber must represent
// a get_login_info-verified connection. Webhook responses are acknowledgements
// only. They cannot call a QQ action or cause a retransmission.
// https://github.com/botuniverse/onebot-11/blob/master/communication/http-post.md
export function createOneBotHttpEventReporter({
  events, accountId, url, secret, timeoutMs = 5000,
  maxEventBytes = 1024 * 1024, maxQueuedEvents = 32, maxQueuedBytes = 4 * 1024 * 1024
} = {}) {
  const account = accountKey(accountId);
  if (!account || typeof events?.subscribeEvents !== 'function' || typeof events.getVerifiedGeneration !== 'function') {
    fail('INVALID_QQ_EVENT_REPORT_SOURCE');
  }
  if (secret !== undefined && (typeof secret !== 'string' || !secret.length || Buffer.byteLength(secret) > 4096)) {
    fail('INVALID_QQ_EVENT_REPORT_SECRET');
  }
  if (!boundedInteger(timeoutMs, 30_000) || !boundedInteger(maxEventBytes, 4 * 1024 * 1024) ||
      !boundedInteger(maxQueuedEvents, 1024) || !boundedInteger(maxQueuedBytes, 32 * 1024 * 1024) ||
      maxQueuedBytes < maxEventBytes) fail('INVALID_QQ_EVENT_REPORT_LIMITS');
  const target = checkedTarget(url);
  const transport = target.protocol === 'https:' ? https : http;
  const queue = [];
  const counts = {
    attempted: 0, reported: 0, unknown: 0, httpErrors: 0, timeouts: 0, transportErrors: 0,
    droppedInvalid: 0, droppedStale: 0, droppedOversize: 0, droppedBackpressure: 0, droppedClosing: 0
  };
  let queuedBytes = 0;
  let inFlight = null;
  let closed = false;

  function isCurrent(generation) {
    if (!Number.isSafeInteger(generation) || generation < 1) return false;
    try { return generation === events.getVerifiedGeneration(); } catch { return false; }
  }

  function post(body) {
    const signal = AbortSignal.timeout(timeoutMs);
    return new Promise(resolve => {
      let request;
      const finish = result => {
        signal.removeEventListener('abort', onTimeout);
        resolve(result);
      };
      const onTimeout = () => {
        request?.destroy();
        finish('timeouts');
      };
      const onFailure = () => finish(signal.aborted ? 'timeouts' : 'transportErrors');
      signal.addEventListener('abort', onTimeout, { once: true });
      try {
        const headers = {
          'content-type': 'application/json', 'content-length': body.length, 'x-self-id': account
        };
        if (secret !== undefined) headers['x-signature'] = 'sha1=' + createHmac('sha1', secret).update(body).digest('hex');
        // A dedicated request neither follows redirects nor retries when a
        // receiver might already have consumed the event. Ignore its body.
        request = transport.request(target, { method: 'POST', agent: false, headers, signal }, response => {
          const status = response.statusCode;
          response.on('error', () => {});
          finish(status >= 200 && status < 300 ? 'reported' : 'httpErrors');
          response.destroy();
        });
        request.on('error', onFailure);
        request.on('close', onFailure);
        request.end(body);
      } catch {
        request?.destroy();
        onFailure();
      }
    });
  }

  function pump() {
    if (closed || inFlight) return;
    while (queue.length) {
      const { body, generation } = queue.shift();
      queuedBytes -= body.length;
      if (!isCurrent(generation)) {
        counts.droppedStale++;
        continue;
      }
      counts.attempted++;
      inFlight = post(body).then(result => {
        counts[result]++;
        if (result !== 'reported') counts.unknown++;
      }).finally(() => {
        inFlight = null;
        pump();
      });
      return;
    }
  }

  function receive(packet, generation) {
    if (closed) return;
    if (!isCurrent(generation)) { counts.droppedStale++; return; }
    if (!packet || typeof packet !== 'object' || Array.isArray(packet) || accountKey(packet.self_id) !== account ||
        !EVENT_TYPES.has(packet.post_type) || !Number.isSafeInteger(packet.time) || packet.time < 0) {
      counts.droppedInvalid++;
      return;
    }
    let body;
    try { body = Buffer.from(JSON.stringify(packet), 'utf8'); }
    catch { counts.droppedInvalid++; return; }
    if (body.length > maxEventBytes) { counts.droppedOversize++; return; }
    if (queue.length >= maxQueuedEvents || queuedBytes + body.length > maxQueuedBytes) {
      counts.droppedBackpressure++;
      return;
    }
    queue.push({ body, generation });
    queuedBytes += body.length;
    pump();
  }

  const unsubscribe = events.subscribeEvents(receive);
  return Object.freeze({
    health() { return { closed, inFlight: inFlight !== null, queued: queue.length, queuedBytes, ...counts }; },
    close() {
      if (!closed) {
        closed = true;
        unsubscribe();
        counts.droppedClosing += queue.length;
        queue.length = 0;
        queuedBytes = 0;
      }
      return inFlight ?? Promise.resolve();
    }
  });
}
