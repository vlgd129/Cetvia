import { createHash } from 'node:crypto';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const MAX_IMAGE = 1024 * 1024;
const MAX_REPLY = 4 * 1024 * 1024;
const MAX_ITEMS = 1000;
const MAX_RECEIPTS = 10000;
const RECENT_COUNT = 24;
const CACHE_MS = 30000;
const REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/;
const LOCAL_ID = /^local:([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/;
const REMOTE_ID = /^remote:[a-f0-9]{32}$/;
const SAFE_CODE = /^(?:CETVIA|CHAT|STICKER)_[A-Z0-9_]{1,80}$/;
const MIME = new Set(['image/png', 'image/gif', 'image/webp']);
const REMOTE_IMAGE_MIME = new Set([...MIME, 'image/jpeg']);
const MD5 = /^[a-f0-9]{32}$/;
const IMAGE_CACHE_MS = 60_000;
const IMAGE_CACHE_BYTES = 16 * 1024 * 1024;
const warningText = '暂时无法刷新桥接收藏，保留上次列表；本地导入仍可使用。';
const fail = code => Object.assign(new Error(code), { code });
const hash = value => createHash('sha256').update(value).digest('hex');
const clean = (value, max = 128) => typeof value === 'string'
  ? value.normalize('NFKC').replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, '').trim().slice(0, max) : '';
const goodId = value => typeof value === 'string' && (LOCAL_ID.test(value) || REMOTE_ID.test(value));

function remoteUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'p.qpic.cn' && !url.port &&
      !url.username && !url.password && !url.hash ? url.href : null;
  } catch { return null; }
}

function accessShape(value) {
  const match = typeof value?.origin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(value.origin);
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535 ||
      typeof value.consoleToken !== 'string' || !/^[\x21-\x7e]{16,512}$/.test(value.consoleToken) ||
      (value.scope !== undefined && (typeof value.scope !== 'string' || value.scope.length > 1024))) {
    throw fail('STICKER_BRIDGE_NOT_CONFIGURED');
  }
  const origin = 'http://127.0.0.1:' + match[1];
  return { ...value, origin, scopeHash: hash(JSON.stringify([origin, value.consoleToken, value.scope ?? ''])) };
}

async function directory(file) {
  const stat = await lstat(file);
  if (!stat.isDirectory() || stat.isSymbolicLink() || path.relative(file, await realpath(file))) {
    throw fail('STICKER_LOCAL_PATH_INVALID');
  }
}

async function plainIfPresent(file) {
  const stat = await lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error; return null; });
  if (stat && (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || path.relative(file, await realpath(file)))) {
    throw fail('STICKER_LOCAL_PATH_INVALID');
  }
}

function normalizedRemote(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null;
  const url = remoteUrl(item.url);
  const bridgeId = typeof item.id === 'string' || Number.isSafeInteger(item.id) ? String(item.id) : '';
  if (!url || !bridgeId || bridgeId.length > 256 || /[\p{Cc}]/u.test(bridgeId)) return null;
  const md5 = typeof item.md5 === 'string' && /^[a-f0-9]{32}$/i.test(item.md5) ? item.md5.toLowerCase() : undefined;
  return { id: 'remote:' + hash(md5 ?? bridgeId).slice(0, 32), bridgeId,
    // CETVIA_STICKER_NONOTE_V1（2026-12-03）：没有备注就留空，别把「未备注的表情」
    // 当成名字写进聊天文本——它会变成 "[表情] 未备注的表情" 这种噪音。
    ...(md5 ? { md5 } : {}), url, desc: clean(item.desc) || '', source: 'bridge' };
}

async function responseJson(response) {
  if (response.status !== 200 || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
      Number(response.headers.get('content-length')) > MAX_REPLY || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw fail(response.status === 401 || response.status === 403 ? 'STICKER_BRIDGE_AUTH_FAILED' : 'STICKER_BRIDGE_UNAVAILABLE');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > MAX_REPLY) throw fail('STICKER_LIST_TOO_LARGE');
      chunks.push(value);
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, length)));
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
}

function localRecord(asset) {
  if (asset?.kind !== 'sticker' || !LOCAL_ID.test('local:' + asset.id) || !MIME.has(asset.mime)) return null;
  const id = 'local:' + asset.id;
  return { id, url: '/chat/api/stickers/image/' + encodeURIComponent(id),
    desc: clean(asset.note || asset.name) || '本地表情', source: 'local', mime: asset.mime, size: asset.size };
}

function publicSticker(item) {
  return item.source === 'bridge' ? { ...item,
    url: MD5.test(item.md5 ?? '') ? '/chat/api/stickers/image?md5=' + item.md5 : '' } : item;
}

function receiptValue(value, access) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, status: 'unknown', serverConfirmed: false, code: 'STICKER_DELIVERY_UNKNOWN' };
  }
  const confirmed = value.status === 'confirmed' && value.serverConfirmed === true;
  const status = confirmed ? 'confirmed' : value.status === 'rejected' ? 'rejected' : 'unknown';
  const result = { ok: confirmed, status, serverConfirmed: confirmed };
  if (SAFE_CODE.test(value.code ?? '')) result.code = value.code;
  if (status === 'unknown' && !result.code) result.code = 'STICKER_DELIVERY_UNKNOWN';
  for (const field of ['receiptId', 'messageId', 'delivery']) {
    const text = typeof value[field] === 'string' || Number.isSafeInteger(value[field]) ? String(value[field]) : '';
    if (text && text.length <= 128 && /^[A-Za-z0-9_.:-]+$/.test(text) && text !== access?.consoleToken) result[field] = text;
  }
  if (typeof value.message === 'string') {
    const text = clean(value.message, 500);
    result.message = access?.consoleToken ? text.split(access.consoleToken).join('[隐藏]') : text;
  }
  return result;
}

/** Storage and UI-facing catalogue. Delivery is supplied by the caller; this module never sends QQ messages. */
export async function createStickerCollection({ local, getAccess, mediaLibrary, deliver, inspectImage,
  fetchImpl = fetch, now = Date.now } = {}) {
  if (typeof local !== 'string' || !path.isAbsolute(local) || /^[\\/]{2}/.test(local) ||
      path.basename(local).toLowerCase() !== 'local' || typeof getAccess !== 'function' ||
      typeof mediaLibrary?.listAssets !== 'function' || typeof mediaLibrary?.importAsset !== 'function' ||
      typeof mediaLibrary?.resolveMedia !== 'function' || (deliver !== undefined && typeof deliver !== 'function')) {
    throw fail('STICKER_CONFIGURATION_INVALID');
  }
  local = path.resolve(local);
  await directory(local);
  const store = path.join(local, 'stickers');
  await mkdir(store, { recursive: true });
  await directory(store);
  const dbFile = path.join(store, '.cetvia-collection.sqlite');
  for (const suffix of ['', '-wal', '-shm', '-journal']) await plainIfPresent(dbFile + suffix);
  const db = new DatabaseSync(dbFile);
  db.exec(`PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS sticker_catalogues(scope TEXT PRIMARY KEY, payload TEXT NOT NULL, refreshed_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sticker_recent(scope TEXT NOT NULL, sticker_id TEXT NOT NULL, used_at INTEGER NOT NULL,
      PRIMARY KEY(scope,sticker_id));
    CREATE TABLE IF NOT EXISTS sticker_deliveries(request_id TEXT PRIMARY KEY, scope TEXT NOT NULL,
      sticker_id TEXT NOT NULL, status TEXT NOT NULL, receipt TEXT, created_at INTEGER NOT NULL, sticker TEXT NOT NULL DEFAULT '{}');
    CREATE UNIQUE INDEX IF NOT EXISTS sticker_unsettled ON sticker_deliveries(scope,sticker_id)
      WHERE status IN ('pending','unknown');`);
  if (!db.prepare('PRAGMA table_info(sticker_deliveries)').all().some(column => column.name === 'sticker')) {
    db.exec("ALTER TABLE sticker_deliveries ADD COLUMN sticker TEXT NOT NULL DEFAULT '{}'");
  }
  let closed = false;
  let refreshing;
  let sending;
  const inflight = new Map();
  const imageReads = new Map();
  const imageCache = new Map();
  let imageCacheBytes = 0;

  function ready() { if (closed) throw fail('STICKER_COLLECTION_CLOSED'); }
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); db.exec('COMMIT'); return result; }
    catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  function cache(scope) {
    const stored = db.prepare('SELECT payload,refreshed_at FROM sticker_catalogues WHERE scope=?').get(scope);
    if (!stored) return null;
    if (stored.payload.length > MAX_REPLY) throw fail('STICKER_CACHE_INVALID');
    let value;
    try { value = JSON.parse(stored.payload); } catch { throw fail('STICKER_CACHE_INVALID'); }
    if (!Array.isArray(value.stickers) || value.stickers.length > MAX_ITEMS ||
        value.stickers.some(item => !REMOTE_ID.test(item.id) || !remoteUrl(item.url) || item.source !== 'bridge')) {
      throw fail('STICKER_CACHE_INVALID');
    }
    return { ...value, refreshedAt: stored.refreshed_at };
  }
  async function loadRemote(access, refresh) {
    const current = cache(access.scopeHash);
    if (!refresh && current && now() - current.refreshedAt < CACHE_MS) return { ...current, stale: false };
    if (refreshing?.scope === access.scopeHash) return refreshing.promise;
    const promise = (async () => {
      try {
        const body = await responseJson(await fetchImpl(access.origin + '/api/stickers?limit=' + MAX_ITEMS + '&count=500', {
          method: 'GET', headers: { 'x-console-token': access.consoleToken }, redirect: 'error',
          signal: AbortSignal.timeout(8000),
        }));
        if (body?.ok !== true || !Array.isArray(body.stickers) || body.stickers.length > MAX_ITEMS ||
            !Number.isSafeInteger(body.total) || body.total < 0 || body.total > 1000000 ||
            !Number.isSafeInteger(body.matched) || body.matched < 0 || body.matched > body.total ||
            typeof body.truncated !== 'boolean') throw fail('STICKER_BRIDGE_INVALID_REPLY');
        const records = new Map();
        for (const item of body.stickers) { const record = normalizedRemote(item); if (record) records.set(record.id, record); }
        if (body.stickers.length && records.size === 0) throw fail('STICKER_BRIDGE_INVALID_REPLY');
        const value = { stickers: [...records.values()], total: body.total, matched: body.matched,
          truncated: body.truncated || body.matched > records.size,
          syncedAt: typeof body.syncedAt === 'string' ? clean(body.syncedAt, 80)
            : Number.isSafeInteger(body.syncedAt) && body.syncedAt >= 0 ? body.syncedAt : null,
          ...(records.size < body.stickers.length ? { warning: '部分收藏地址不可用，已略过。' } : {}) };
        db.prepare('INSERT INTO sticker_catalogues(scope,payload,refreshed_at) VALUES(?,?,?) ON CONFLICT(scope) DO UPDATE SET payload=excluded.payload,refreshed_at=excluded.refreshed_at')
          .run(access.scopeHash, JSON.stringify(value), now());
        return { ...value, stale: false };
      } catch (error) {
        return { ...(current ?? { stickers: [], total: 0, matched: 0, truncated: false, syncedAt: null }),
          stale: true, warning: warningText,
          code: SAFE_CODE.test(error?.code ?? '') ? error.code : 'STICKER_BRIDGE_UNAVAILABLE' };
      }
    })();
    refreshing = { scope: access.scopeHash, promise };
    try { return await promise; } finally { if (refreshing?.promise === promise) refreshing = undefined; }
  }
  async function context() { ready(); return accessShape(await getAccess()); }
  async function locals() { return (await mediaLibrary.listAssets({ kind: 'sticker' })).map(localRecord).filter(Boolean); }

  async function list({ limit = 48, query = '', category = 'all', refresh = false } = {}) {
    ready();
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ITEMS || typeof query !== 'string' || query.length > 128 ||
        !['all', 'bridge', 'local', 'recent'].includes(category) || typeof refresh !== 'boolean') throw fail('STICKER_INPUT_INVALID');
    let access, remote;
    try { access = await context(); remote = await loadRemote(access, refresh); }
    catch (error) {
      // An unreadable configuration has no trustworthy conversation scope. Network failures with
      // valid credentials keep that scope's cached list in loadRemote instead.
      remote = { stale: true, warning: warningText,
        code: SAFE_CODE.test(error?.code ?? '') ? error.code : 'STICKER_BRIDGE_NOT_CONFIGURED' };
    }
    const scope = access?.scopeHash ?? 'local-only';
    const localItems = await locals();
    const recents = new Map(db.prepare('SELECT sticker_id,used_at FROM sticker_recent WHERE scope=? ORDER BY used_at DESC,rowid DESC LIMIT ?').all(scope, RECENT_COUNT)
      .map(row => [row.sticker_id, row.used_at]));
    const remoteItems = remote.stickers ?? [];
    let items = [...remoteItems, ...localItems].map(item => ({ ...item, ...(recents.has(item.id) ? { recentAt: recents.get(item.id) } : {}) }));
    const total = (remote.total ?? remoteItems.length) + localItems.length;
    if (category === 'recent') items = items.filter(item => recents.has(item.id)).sort((a, b) => b.recentAt - a.recentAt);
    else if (category !== 'all') items = items.filter(item => item.source === category);
    const wanted = clean(query).toLowerCase();
    if (wanted) items = items.filter(item => item.desc.toLowerCase().includes(wanted));
    const matched = !wanted && category === 'all' ? (remote.matched ?? remoteItems.length) + localItems.length : items.length;
    return { ok: true, total, matched, contextId: scope, truncated: items.length > limit || (category !== 'local' && category !== 'recent' && Boolean(remote.truncated)),
      stickers: items.slice(0, limit).map(publicSticker), syncedAt: remote.syncedAt ?? null, stale: Boolean(remote.stale),
      ...(remote.warning ? { warning: remote.warning } : {}), ...(remote.code ? { code: remote.code } : {}),
      recentLimit: RECENT_COUNT };
  }

  async function importSticker({ name, desc = '', bytes, base64 } = {}) {
    ready();
    if (typeof name !== 'string' || !name || name.length > 160 || /[\\/:\p{Cc}]/u.test(name) ||
        !/\.(?:png|gif|webp)$/i.test(name) || typeof desc !== 'string' || desc.length > 128 ||
        (bytes === undefined) === (base64 === undefined)) throw fail('STICKER_IMPORT_INVALID');
    if (base64 !== undefined) {
      if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_IMAGE / 3) * 4 ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(base64)) throw fail('STICKER_IMPORT_INVALID');
      bytes = Buffer.from(base64, 'base64');
    }
    if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) throw fail('STICKER_IMPORT_INVALID');
    if (bytes.byteLength > MAX_IMAGE) throw fail('STICKER_TOO_LARGE');
    const data = Buffer.from(bytes);
    const png = data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
    const gif = /^GIF8[79]a$/.test(data.subarray(0, 6).toString('ascii'));
    const webp = data.subarray(0, 4).toString('ascii') === 'RIFF' && data.subarray(8, 12).toString('ascii') === 'WEBP';
    if (!png && !gif && !webp) throw fail('STICKER_IMPORT_INVALID');
    const asset = await mediaLibrary.importAsset({ kind: 'sticker', name, bytes: data, note: clean(desc) || undefined });
    return { ok: true, sticker: localRecord(asset) };
  }

  async function localImage(id) {
    ready();
    const match = typeof id === 'string' && LOCAL_ID.exec(id);
    if (!match) throw fail('STICKER_NOT_FOUND');
    const image = await mediaLibrary.resolveMedia({ kind: 'sticker', id: match[1] });
    if (!MIME.has(image.mime) || image.bytes.length > MAX_IMAGE) throw fail('STICKER_IMPORT_INVALID');
    return { bytes: image.bytes, mime: image.mime };
  }
  async function remoteImage(md5) {
    ready();
    if (typeof md5 !== 'string' || !MD5.test(md5)) throw fail('STICKER_INPUT_INVALID');
    const access = await context();
    const catalogue = cache(access.scopeHash) ?? await loadRemote(access, false);
    if (!catalogue.stickers.some(item => item.md5 === md5)) throw fail('STICKER_NOT_FOUND');
    const key = access.scopeHash + ':' + md5;
    const cached = imageCache.get(key);
    if (cached && now() - cached.at < IMAGE_CACHE_MS) return cached.image;
    if (imageReads.has(key)) return imageReads.get(key);
    const promise = (async () => {
      let response;
      try { response = await fetchImpl(access.origin + '/api/stickers/image?md5=' + md5, {
        method: 'GET', headers: { 'x-console-token': access.consoleToken, accept: 'image/png,image/gif,image/webp,image/jpeg' },
        redirect: 'error', signal: AbortSignal.timeout(10000),
      }); } catch { throw fail('STICKER_IMAGE_UNAVAILABLE'); }
      if (response.status !== 200 || !REMOTE_IMAGE_MIME.has(response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase()) || !response.body) {
        void response.body?.cancel().catch(() => {});
        throw fail(response.status === 401 || response.status === 403 ? 'STICKER_BRIDGE_AUTH_FAILED' : 'STICKER_IMAGE_UNAVAILABLE');
      }
      if (Number(response.headers.get('content-length')) > MAX_IMAGE) {
        void response.body.cancel().catch(() => {}); throw fail('STICKER_TOO_LARGE');
      }
      const reader = response.body.getReader();
      const chunks = [];
      let length = 0;
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          length += value.length;
          if (length > MAX_IMAGE) throw fail('STICKER_TOO_LARGE');
          chunks.push(value);
        }
      } finally { void reader.cancel().catch(() => {}); reader.releaseLock(); }
      const bytes = Buffer.concat(chunks, length);
      if (!length || typeof inspectImage !== 'function') throw fail('STICKER_IMAGE_UNAVAILABLE');
      let info;
      try { info = inspectImage(bytes); } catch { throw fail('STICKER_IMAGE_UNAVAILABLE'); }
      if (!REMOTE_IMAGE_MIME.has(info.mime) || info.mime !== response.headers.get('content-type').split(';', 1)[0].trim().toLowerCase()) {
        throw fail('STICKER_IMAGE_UNAVAILABLE');
      }
      if ((await context()).scopeHash !== access.scopeHash) throw fail('STICKER_CONTEXT_CHANGED');
      const image = { bytes, mime: info.mime };
      const previous = imageCache.get(key);
      if (previous) { imageCache.delete(key); imageCacheBytes -= previous.image.bytes.length; }
      imageCache.set(key, { image, at: now() });
      imageCacheBytes += length;
      while (imageCache.size > 48 || imageCacheBytes > IMAGE_CACHE_BYTES) {
        const oldest = imageCache.keys().next().value;
        imageCacheBytes -= imageCache.get(oldest).image.bytes.length;
        imageCache.delete(oldest);
      }
      return image;
    })();
    imageReads.set(key, promise);
    try { return await promise; } finally { imageReads.delete(key); }
  }
  function publicReceipt(row) {
    const value = row?.receipt ? JSON.parse(row.receipt) :
      { ok: false, status: 'unknown', serverConfirmed: false, code: 'STICKER_DELIVERY_PENDING' };
    return { ...value, requestId: row.request_id, stickerId: row.sticker_id };
  }
  async function receipt(requestId) {
    ready();
    if (!REQUEST_ID.test(requestId ?? '')) throw fail('STICKER_INPUT_INVALID');
    const access = await context();
    const row = db.prepare('SELECT * FROM sticker_deliveries WHERE request_id=?').get(requestId);
    if (!row || row.scope !== access.scopeHash) throw fail('STICKER_RECEIPT_NOT_FOUND');
    return publicReceipt(row);
  }
  async function history() {
    const access = await context();
    return db.prepare('SELECT * FROM sticker_deliveries WHERE scope=? ORDER BY created_at DESC,rowid DESC LIMIT 100')
      .all(access.scopeHash).reverse().flatMap(row => {
        const sticker = JSON.parse(row.sticker);
        const received = publicReceipt(row);
        if (!goodId(sticker.id) || typeof sticker.desc !== 'string' || typeof sticker.url !== 'string') return [];
        return [{ requestId: row.request_id, id: row.sticker_id, url: publicSticker(sticker).url, desc: sticker.desc,
          at: row.created_at, status: received.status, serverConfirmed: received.serverConfirmed,
          ...(received.receiptId ? { receiptId: received.receiptId } : {}),
          ...(received.message ? { message: received.message } : {}) }];
      });
  }

  async function send({ id, requestId } = {}) {
    ready();
    if (!goodId(id) || !REQUEST_ID.test(requestId ?? '')) throw fail('STICKER_INPUT_INVALID');
    const current = inflight.get(requestId);
    if (current) {
      if (current.id !== id) return { ok: false, status: 'rejected', serverConfirmed: false, code: 'STICKER_REQUEST_CONFLICT' };
      return current.promise;
    }
    const promise = submit(id, requestId);
    inflight.set(requestId, { id, promise });
    try { return await promise; } finally { inflight.delete(requestId); }
  }
  async function submit(id, requestId) {
    const access = await context();
    const old = db.prepare('SELECT * FROM sticker_deliveries WHERE request_id=?').get(requestId);
    if (old) return old.scope === access.scopeHash && old.sticker_id === id ? publicReceipt(old)
      : { ok: false, status: 'rejected', serverConfirmed: false, code: 'STICKER_REQUEST_CONFLICT' };
    if (!deliver) return { ok: false, status: 'rejected', serverConfirmed: false, code: 'STICKER_DELIVERY_UNAVAILABLE' };
    if (sending) return { ok: false, status: 'rejected', serverConfirmed: false, code: 'STICKER_BUSY' };
    let sticker, bytes;
    if (LOCAL_ID.test(id)) {
      sticker = (await locals()).find(item => item.id === id);
      if (sticker) bytes = (await localImage(id)).bytes;
    } else {
      const remote = await loadRemote(access, false);
      sticker = remote.stickers.find(item => item.id === id);
    }
    if (!sticker) throw fail('STICKER_NOT_FOUND');
    if (sending) return { ok: false, status: 'rejected', serverConfirmed: false, code: 'STICKER_BUSY' };
    if ((await context()).scopeHash !== access.scopeHash) throw fail('STICKER_CONTEXT_CHANGED');
    if (sending) return { ok: false, status: 'rejected', serverConfirmed: false, code: 'STICKER_BUSY' };
    const claimed = transaction(() => {
      const existing = db.prepare('SELECT * FROM sticker_deliveries WHERE request_id=?').get(requestId);
      if (existing) return { record: existing };
      const unsettled = db.prepare("SELECT * FROM sticker_deliveries WHERE scope=? AND sticker_id=? AND status IN ('pending','unknown')").get(access.scopeHash, id);
      if (unsettled) return { record: unsettled };
      if (db.prepare('SELECT COUNT(*) AS n FROM sticker_deliveries').get().n >= MAX_RECEIPTS) return { full: true };
      db.prepare("INSERT INTO sticker_deliveries(request_id,scope,sticker_id,status,created_at,sticker) VALUES(?,?,?,'pending',?,?)")
        .run(requestId, access.scopeHash, id, now(), JSON.stringify(sticker));
      return { claimed: true };
    });
    if (!claimed.claimed) {
      if (claimed.full) return { ok: false, status: 'rejected', serverConfirmed: false, code: 'STICKER_RECEIPT_LIMIT' };
      const row = claimed.record;
      if (row.scope !== access.scopeHash || row.sticker_id !== id) return { ok: false, status: 'rejected', serverConfirmed: false, code: 'STICKER_REQUEST_CONFLICT' };
      return publicReceipt(row);
    }
    sending = true;
    let result;
    try { result = receiptValue(await deliver({ sticker, ...(bytes ? { bytes } : {}), requestId,
      deliveryContext: { origin: access.origin, scope: access.scope ?? '' } }), access); }
    catch { result = { ok: false, status: 'unknown', serverConfirmed: false, code: 'STICKER_DELIVERY_UNKNOWN' }; }
    try {
      transaction(() => {
        db.prepare('UPDATE sticker_deliveries SET status=?,receipt=? WHERE request_id=?').run(result.status, JSON.stringify(result), requestId);
        if (result.status === 'confirmed') {
          db.prepare('INSERT INTO sticker_recent(scope,sticker_id,used_at) VALUES(?,?,?) ON CONFLICT(scope,sticker_id) DO UPDATE SET used_at=excluded.used_at').run(access.scopeHash, id, now());
          db.prepare('DELETE FROM sticker_recent WHERE scope=? AND sticker_id NOT IN (SELECT sticker_id FROM sticker_recent WHERE scope=? ORDER BY used_at DESC,rowid DESC LIMIT ?)')
            .run(access.scopeHash, access.scopeHash, RECENT_COUNT);
        }
      });
    } finally { sending = false; }
    return { ...result, requestId, stickerId: id };
  }

  return Object.freeze({ list, importSticker, localImage, remoteImage, send, receipt, history,
    async close() {
      if (closed) return;
      await Promise.allSettled([...inflight.values()].map(value => value.promise));
      await Promise.allSettled([...imageReads.values()]);
      imageCache.clear(); imageCacheBytes = 0;
      if (refreshing) await refreshing.promise;
      closed = true;
      db.close();
    } });
}
