import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';

const MAX_HISTORY = 100;
const MAX_SCAN_BYTES = 256 * 1024;
const MAX_LINE_BYTES = 16 * 1024;
const CHUNK_BYTES = 32 * 1024;
const ANCHOR_BYTES = 64;
const decoder = new TextDecoder('utf-8', { fatal: true });
const EMPTY = Buffer.alloc(0);

function invalidFile() {
  return Object.assign(new Error('Invalid chat log file'), { code: 'INVALID_CHAT_FILE' });
}

function parseMessage(bytes, id) {
  try {
    const data = JSON.parse(decoder.decode(bytes));
    if (!['user', 'assistant'].includes(data?.role) || typeof data.text !== 'string' ||
        !data.text.trim() || !Number.isFinite(data.at) || data.at < 0) return null;
    const source = typeof data.source === 'string' ? data.source :
      typeof data.source?.kind === 'string' ? data.source.kind : undefined;
    const requestId = typeof data.requestId === 'string' ? data.requestId :
      typeof data.source?.rpcId === 'string' ? data.source.rpcId : undefined;
    const metadata = {
      ...(source && /^[A-Za-z0-9_.:-]{1,64}$/.test(source) ? { source } : {}),
      ...(data.replyTo === 'console' ? { replyTo: 'console' } : {}),
      ...(requestId && /^[A-Za-z0-9_.:-]{1,128}$/.test(requestId) ? { requestId } : {}),
    };
    return Object.freeze({ id, role: data.role, text: data.text, at: data.at, ...metadata });
  } catch {
    return null;
  }
}

async function readAt(handle, position, length) {
  const bytes = Buffer.allocUnsafe(length);
  let size = 0;
  while (size < length) {
    const { bytesRead } = await handle.read(bytes, size, length - size, position + size);
    if (!bytesRead) break;
    size += bytesRead;
  }
  return bytes.subarray(0, size);
}

export function createChatTail({ file, strictLocalFile = false }) {
  let identity = null;
  let offset = 0;
  let anchor = EMPTY;
  let carry = EMPTY;
  let discardLine = false;
  let generation = 0;
  let idPrefix = '';
  let revision = 0;
  let messages = [];
  let pending;

  function reset(nextIdentity) {
    const changed = messages.length > 0;
    if (identity !== null && offset > 0) generation++;
    identity = nextIdentity;
    offset = 0;
    anchor = EMPTY;
    carry = EMPTY;
    discardLine = false;
    messages = [];
    idPrefix = createHash('sha256').update(nextIdentity + ':' + generation).digest('hex').slice(0, 16);
    return changed;
  }

  function scan(bytes) {
    let start = 0;
    let changed = false;
    while (start < bytes.length) {
      const newline = bytes.indexOf(10, start);
      const end = newline < 0 ? bytes.length : newline;
      const size = end - start + carry.length;
      if (!discardLine && size <= MAX_LINE_BYTES) {
        const piece = bytes.subarray(start, end);
        const line = carry.length ? Buffer.concat([carry, piece], size) : piece;
        if (newline < 0) carry = line;
        else {
          const at = offset + start - carry.length;
          const message = parseMessage(line, idPrefix + ':' + at);
          if (message) {
            messages.push(message);
            if (messages.length > MAX_HISTORY) messages.shift();
            changed = true;
          }
        }
      } else {
        carry = EMPTY;
        discardLine = true;
      }
      if (newline < 0) break;
      carry = EMPTY;
      discardLine = false;
      start = newline + 1;
    }
    return changed;
  }

  function snapshot() {
    return { messages: messages.slice(), revision, generation };
  }

  async function update() {
    let handle, expected;
    try {
      if (strictLocalFile) {
        expected = await lstat(file, { bigint: true });
        if (!expected.isFile() || expected.nlink !== 1n || path.relative(file, await realpath(file))) throw invalidFile();
      }
      handle = await open(file, 'r');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (identity !== null && reset(null)) revision++;
      return;
    }
    let changed = false;
    try {
      const stat = await handle.stat({ bigint: true });
      if (!stat.isFile() || stat.size > BigInt(Number.MAX_SAFE_INTEGER) ||
          (expected && (stat.nlink !== 1n || stat.dev !== expected.dev || stat.ino !== expected.ino))) {
        throw invalidFile();
      }
      const size = Number(stat.size);
      const fileIdentity = stat.dev + ':' + stat.ino;
      // A truncate followed by a rewrite can outgrow the previous cursor
      // between polls. Check a small anchor without replaying parsed bytes.
      const same = identity === fileIdentity && offset <= size &&
        (!anchor.length || anchor.equals(await readAt(handle, offset - anchor.length, anchor.length)));
      if (!same) {
        changed = reset(fileIdentity) || changed;
        offset = Math.max(0, size - MAX_SCAN_BYTES);
        discardLine = offset > 0 && (await readAt(handle, offset - 1, 1))[0] !== 10;
      }

      const limit = Math.min(size, offset + MAX_SCAN_BYTES);
      while (offset < limit) {
        const bytes = await readAt(handle, offset, Math.min(CHUNK_BYTES, limit - offset));
        if (!bytes.length) break;
        changed = scan(bytes) || changed;
        offset += bytes.length;
        anchor = bytes.length >= ANCHOR_BYTES
          ? bytes.subarray(bytes.length - ANCHOR_BYTES)
          : Buffer.concat([anchor, bytes]).subarray(-ANCHOR_BYTES);
      }
      if (Number((await handle.stat({ bigint: true })).size) < offset) changed = reset(null) || changed;
    } finally {
      if (changed) revision++;
      await handle.close();
    }
  }

  return {
    async read() {
      // Coalesce overlapping calls so each new byte range advances one cursor.
      pending ??= update().finally(() => { pending = undefined; });
      await pending;
      return snapshot();
    }
  };
}
