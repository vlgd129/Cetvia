const MAX_BUFFERED_EVENTS = 32;
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
const VERIFY_TIMEOUT_MS = 5000;
const RETRY_MIN_MS = 250;
const RETRY_MAX_MS = 15000;

// Subscribe before starting the socket. Keep a bounded backlog for the
// current connection through temporary identity check failures.
export function createVerifiedQqEvents(client, accountId) {
  let verified = null;
  let candidate = null;
  let closed = false;
  let accountMismatch = false;
  const listeners = new Set();
  const gapListeners = new Set();
  const counts = { attempts: 0, retries: 0, failures: 0, overflows: 0, droppedEvents: 0 };

  function fanout(subscribers, ...args) {
    for (const listener of subscribers) {
      try { listener(...args); } catch {}
    }
  }

  function discard(current, reason, extra = 0) {
    const droppedEvents = current.buffered.length + extra;
    current.buffered = [];
    current.bytes = 0;
    counts.droppedEvents += droppedEvents;
    if (droppedEvents) fanout(gapListeners, { reason, droppedEvents });
  }

  function abandonCandidate(reason = 'upstream-verification-abandoned') {
    if (!candidate) return;
    const previous = candidate;
    candidate = null;
    clearTimeout(previous.timer);
    previous.controller.abort();
    discard(previous, reason);
    fanout(previous.waiters, null);
  }

  function isCurrent(current) {
    return !closed && candidate === current && client.connectionGeneration === current.generation;
  }

  function getVerifiedGeneration() {
    return verified === client.connectionGeneration ? verified : null;
  }

  function attempt(current) {
    const retry = current.attempts > 0;
    current.attempts++;
    if (retry) counts.retries++;
    counts.attempts++;
    current.timer = null;
    const { generation, controller } = current;
    current.promise = (async () => {
      try {
        const account = await client.call('get_login_info', {}, {
          connectionGeneration: generation, timeoutMs: retry ? VERIFY_TIMEOUT_MS : undefined, signal: controller.signal
        });
        if (!isCurrent(current)) return null;
        if (String(account?.user_id) !== accountId) return failed(current, { code: 'ACCOUNT_MISMATCH' });
        candidate = null;
        verified = generation;
        for (const [index, packet] of current.buffered.entries()) {
          if (getVerifiedGeneration() !== generation) {
            current.buffered = current.buffered.slice(index);
            discard(current, 'upstream-verification-abandoned');
            break;
          }
          fanout(listeners, packet, generation);
        }
        const result = getVerifiedGeneration();
        fanout(current.waiters, result);
        return result;
      } catch (error) {
        if (isCurrent(current)) return failed(current, error);
        return null;
      }
    })();
    return current.promise;
  }

  function failed(current, error) {
    counts.failures++;
    if (error?.code === 'ACCOUNT_MISMATCH') {
      accountMismatch = true;
      current.blocked = true;
      discard(current, 'account-mismatch');
      fanout(current.waiters, null);
      return null;
    }
    const delay = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(current.attempts - 1, 16));
    current.timer = setTimeout(() => {
      if (isCurrent(current)) attempt(current);
      else if (candidate === current) abandonCandidate();
    }, delay);
    current.timer.unref?.();
    return null;
  }

  function verifyCurrentConnection() {
    const generation = client.connectionGeneration;
    if (closed || generation == null) return Promise.resolve(null);
    if (verified === generation) return Promise.resolve(verified);
    if (candidate?.generation === generation) return candidate.promise;
    abandonCandidate();
    verified = null;
    accountMismatch = false;
    candidate = { generation, buffered: [], bytes: 0, overflow: false, blocked: false, attempts: 0,
      timer: null, controller: new AbortController(), waiters: new Set() };
    return attempt(candidate);
  }

  function waitForVerification({ signal } = {}) {
    const generation = client.connectionGeneration;
    if (closed || signal?.aborted || generation == null) return Promise.resolve(null);
    if (verified === generation) return Promise.resolve(generation);
    verifyCurrentConnection();
    const current = candidate;
    if (current?.generation !== generation || current.blocked) return Promise.resolve(null);
    return new Promise(resolve => {
      const onAbort = () => finish(null);
      const finish = result => {
        current.waiters.delete(finish);
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      };
      current.waiters.add(finish);
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
  }

  const offOpen = client.on('open', verifyCurrentConnection);
  const offClose = client.on('close', ({ code } = {}) => {
    verified = null;
    accountMismatch = code === 'ACCOUNT_MISMATCH';
    abandonCandidate(accountMismatch ? 'account-mismatch' : undefined);
  });
  const offEvent = client.on('event', packet => {
    if (closed || String(packet?.self_id) !== accountId) return;
    const generation = client.connectionGeneration;
    if (generation == null) return;
    if (generation === verified) { fanout(listeners, packet, generation); return; }
    if (candidate?.generation !== generation) verifyCurrentConnection();
    const current = candidate;
    if (!current || !isCurrent(current)) return;
    if (current.blocked || current.overflow) { counts.droppedEvents++; return; }
    current.bytes += Buffer.byteLength(JSON.stringify(packet));
    if (current.bytes > MAX_BUFFERED_BYTES || current.buffered.length >= MAX_BUFFERED_EVENTS) {
      current.overflow = true;
      counts.overflows++;
      discard(current, 'upstream-verification-overflow', 1);
      return;
    }
    current.buffered.push(packet);
  });

  function subscribe(subscribers, listener) {
    if (closed || typeof listener !== 'function') throw new TypeError('QQ event subscription unavailable');
    subscribers.add(listener);
    return () => subscribers.delete(listener);
  }

  return {
    verifyCurrentConnection,
    waitForVerification,
    getVerifiedGeneration,
    subscribeEvents: listener => subscribe(listeners, listener),
    subscribeGaps: listener => subscribe(gapListeners, listener),
    state() {
      const generation = client.connectionGeneration;
      const current = candidate?.generation === generation ? candidate : null;
      let status = 'disconnected';
      if (closed) status = 'closed';
      else if (accountMismatch) status = 'account-mismatch';
      else if (generation != null) {
        if (verified === generation) status = 'verified';
        else if (current?.timer) status = 'retrying';
        else status = 'verifying';
      }
      return { status, bufferedEvents: current?.buffered.length ?? 0, counts: { ...counts } };
    },
    close() {
      if (closed) return;
      closed = true;
      verified = null;
      abandonCandidate();
      listeners.clear();
      gapListeners.clear();
      offOpen(); offClose(); offEvent();
    }
  };
}
