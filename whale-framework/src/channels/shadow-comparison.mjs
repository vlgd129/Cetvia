import { createHash } from 'node:crypto';

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
function opaque(value) {
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw Error('UNSAFE_ID');
  if (!['string', 'number'].includes(typeof value) || String(value) === '') throw Error('MISSING_ID');
  return String(value);
}
function identity(event) {
  const account = opaque(event.self_id);
  if (['message', 'message_sent'].includes(event.post_type)) {
    return digest([account, event.post_type, event.message_type, event.group_id ?? null, opaque(event.message_id)]);
  }
  if (event.post_type === 'notice') {
    return digest([account, 'notice', event.notice_type, event.sub_type, event.time,
      event.group_id ?? null, event.user_id ?? null, event.target_id ?? null, event.message_id ?? null]);
  }
  return digest([account, event.post_type, event]);
}

// Same-gateway observation only: both sockets must use the same account and ID
// space. This does not claim two different QQ backends share message IDs.
export class ShadowComparison {
  #expected; #limit; #pending = new Map();
  #counts = { legacy: { received: 0, comparable: 0, filtered: 0, heartbeats: 0, lifecycle: 0, invalid: 0 },
    native: { received: 0, comparable: 0, filtered: 0, heartbeats: 0, lifecycle: 0, invalid: 0 } };
  #matched = 0; #different = 0; #overflow = 0; #accountMismatch = 0; #filter; #pendingCount = 0;
  #health = { legacy: null, native: null };
  constructor({ expectedSelfId, maxUnmatched = 2000, filter = () => true }) {
    this.#expected = opaque(expectedSelfId);
    if (!Number.isSafeInteger(maxUnmatched) || maxUnmatched < 1 || maxUnmatched > 100000 || typeof filter !== 'function') throw Error('INVALID_COMPARISON_CONFIG');
    this.#limit = maxUnmatched; this.#filter = filter;
  }
  observe(side, event) {
    if (!Object.hasOwn(this.#counts, side)) throw Error('INVALID_SIDE');
    const count = this.#counts[side]; count.received++;
    try {
      if (opaque(event?.self_id) !== this.#expected) { this.#accountMismatch++; count.invalid++; return; }
      if (event.post_type === 'meta_event' && event.meta_event_type === 'heartbeat') {
        count.heartbeats++; this.#health[side] = { online: typeof event.status?.online === 'boolean' ? event.status.online : null,
          good: typeof event.status?.good === 'boolean' ? event.status.good : null }; return;
      }
      // Lifecycle packets are connection-local, so their time/subtype isn't a
      // shared incoming QQ event and cannot be used as message-parity evidence.
      if (event.post_type === 'meta_event' && event.meta_event_type === 'lifecycle') { count.lifecycle++; return; }
      if (!['message', 'message_sent', 'notice', 'request'].includes(event.post_type)) throw Error('INVALID_EVENT');
      if (!this.#filter(event)) { count.filtered++; return; }
      const key = identity(event), payload = digest(event), opposite = side === 'legacy' ? 'native' : 'legacy';
      let entry = this.#pending.get(key);
      if (entry?.[opposite].length) {
        const previous = entry[opposite].shift(); this.#pendingCount--;
        if (previous === payload) this.#matched++; else this.#different++;
        if (!entry.legacy.length && !entry.native.length) this.#pending.delete(key);
      } else {
        if (this.#pendingCount >= this.#limit) { this.#overflow++; return; }
        if (!entry) { entry = { legacy: [], native: [] }; this.#pending.set(key, entry); }
        entry[side].push(payload); this.#pendingCount++;
      }
      count.comparable++;
    } catch { count.invalid++; }
  }
  summary() {
    let legacy = 0, native = 0;
    for (const entry of this.#pending.values()) { legacy += entry.legacy.length; native += entry.native.length; }
    const failed = this.#different || this.#overflow || this.#accountMismatch || legacy || native || this.#counts.legacy.invalid || this.#counts.native.invalid;
    return { scope: 'same-gateway-same-account', received: structuredClone(this.#counts), matched: this.#matched,
      different: this.#different, unmatched: { legacy, native }, overflow: this.#overflow, accountMismatch: this.#accountMismatch,
      latestHeartbeatHealth: structuredClone(this.#health),
      trafficVerdict: failed ? 'differences-or-invalid-samples' : this.#matched ? 'matched-observed-samples' : 'insufficient-message-samples',
      containsMessageTextOrIdentifiers: false };
  }
}

export function createObserverFilter(config) {
  const allow = { private: (config.allow?.private ?? []).map(String), group: (config.allow?.groups ?? []).map(String) };
  const deny = { private: (config.deny?.private ?? []).map(String), group: (config.deny?.groups ?? []).map(String) };
  return event => {
    const kind = event.group_id != null ? 'group' : 'private';
    const self = String(event.user_id ?? '') === String(event.self_id ?? '');
    const peer = kind === 'group' ? event.group_id : self ? event.target_id : event.user_id;
    if (peer == null || deny[kind].includes(String(peer))) return false;
    if (allow[kind].length) return allow[kind].includes(String(peer));
    return config.allowAllWhenEmpty === true;
  };
}
