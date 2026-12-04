const byId = id => document.getElementById(id);
const assistantName = () => typeof window.cetviaProfile?.displayName === 'string' && window.cetviaProfile.displayName.trim()
  ? window.cetviaProfile.displayName.trim().slice(0, 80) : '伙伴';
const panel = byId('sticker-panel');
const toggle = byId('sticker-toggle');
const grid = byId('sticker-grid');
const search = byId('sticker-search');
const importForm = byId('sticker-import-form');
const pendingKey = 'cetvia-sticker-pending-v1';
const PAGE_SIZE = 48;
const MAX_STICKER_BYTES = 1024 * 1024;
const CACHE_MS = 30_000;
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
let records = [];
let category = 'all';
let shown = PAGE_SIZE;
let loaded = false;
let loading = false;
let importing = false;
let sending = false;
let checking = false;
let ready = false;
let lastLoad = 0;
let warning = '';
let errorText = '';
let latest = {};
let pending = readPending();
let openController;

function shortText(value, length = 160) {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, length) : '';
}

function readPending() {
  try {
    const value = JSON.parse(sessionStorage.getItem(pendingKey));
    return value && /^[A-Za-z0-9_-]{8,128}$/.test(value.requestId) &&
      typeof value.id === 'string' && value.id.length <= 240 && typeof value.desc === 'string'
      ? { requestId: value.requestId, id: value.id, desc: value.desc.slice(0, 80),
        contextId: typeof value.contextId === 'string' ? value.contextId : null } : null;
  } catch { return null; }
}

function rememberPending(value) {
  try {
    if (value) sessionStorage.setItem(pendingKey, JSON.stringify(value));
    else sessionStorage.removeItem(pendingKey);
    return true;
  } catch { return false; }
}

function imageSource(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value, location.origin);
    if (url.username || url.password) return null;
    if (url.origin === location.origin && (url.pathname.startsWith('/chat/api/stickers/image/') ||
        (url.pathname === '/chat/api/stickers/image' && /^[a-f0-9]{32}$/.test(url.searchParams.get('md5') ?? '') && url.searchParams.size === 1))) return url.href;
  } catch { /* Broken or untrusted thumbnails keep their placeholder. */ }
  return null;
}

async function request(route, body, signal) {
  const response = await fetch(route, {
    method: body === undefined ? 'GET' : 'POST',
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    cache: 'no-store', credentials: 'same-origin', mode: 'same-origin', redirect: 'error',
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30_000)]) : AbortSignal.timeout(30_000),
  });
  const data = await response.json().catch(() => null);
  return { response, data };
}

function problem(data, fallback) {
  const known = {
    CHAT_LOCKED: '聊天已锁定，请重新解锁后打开收藏。',
    CHAT_NOT_CONFIGURED: '先连接本机桥接，再同步收藏；也可以导入本地表情。',
    CHAT_BRIDGE_OFFLINE: '桥接暂未连接，已加载的收藏仍会保留。',
    CHAT_BRIDGE_AUTH_FAILED: '桥接访问口令已失效，请检查连接设置。',
    CETVIA_MEDIA_TOO_LARGE: '这张表情超过 1 MiB，请换一张较小的图片。',
    CETVIA_STICKER_TOO_LARGE: '这张表情超过 1 MiB，请换一张较小的图片。',
    CETVIA_MEDIA_INVALID: '图片无法识别，请选择完整的 PNG、GIF 或 WebP。',
    CETVIA_STICKER_SEND_UNAVAILABLE: '当前聊天通道尚不能接收表情，请检查桥接状态。',
    STICKER_TOO_LARGE: '这张表情超过 1 MiB，请换一张较小的图片。',
    STICKER_INVALID_IMAGE: '图片无法识别，请选择完整的 PNG、GIF 或 WebP。',
    STICKER_NOT_CONFIGURED: '先连接本机桥接，再同步收藏；也可以导入本地表情。',
    STICKER_SEND_UNAVAILABLE: '当前聊天通道尚不能接收表情，请检查桥接状态。',
  };
  return shortText(data?.message, 260) || known[data?.code] || fallback;
}

function showReceipt(state, text, detail = '') {
  const receipt = byId('sticker-receipt');
  receipt.hidden = false;
  receipt.dataset.state = state;
  byId('sticker-receipt-text').textContent = text;
  byId('sticker-receipt-detail').textContent = detail;
  byId('sticker-receipt-detail').hidden = !detail;
  byId('sticker-check').hidden = !pending || sending;
  byId('sticker-check').disabled = sending || checking;
}

function updateControls() {
  panel.setAttribute('aria-busy', String(loading || importing));
  byId('sticker-refresh').disabled = loading || importing;
  byId('sticker-import-toggle').disabled = importing;
  byId('sticker-import-submit').disabled = importing;
  byId('sticker-file').disabled = importing;
  byId('sticker-note').disabled = importing;
  byId('sticker-import-submit').textContent = importing ? '收藏中…' : '收藏';
  byId('sticker-check').disabled = checking || sending;
  byId('sticker-check').textContent = checking ? '正在核对…' : '核对回执';
  for (const tile of grid.querySelectorAll('button')) {
    tile.disabled = !ready || sending || Boolean(pending);
    tile.dataset.sending = String(Boolean(pending && tile.dataset.id === pending.id));
  }
  const message = [errorText, warning].filter(Boolean).join(' ');
  byId('sticker-warning').textContent = message;
  byId('sticker-warning').hidden = !message;
}

function selectedRecords() {
  const query = search.value.normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
  const filtered = records.filter(row => {
    if (category === 'recent' && !row.recentAt) return false;
    if (category === 'local' && row.source !== 'local') return false;
    if (category === 'bridge' && row.source !== 'bridge') return false;
    return !query || row.desc.normalize('NFKC').toLocaleLowerCase('zh-CN').includes(query);
  });
  return category === 'recent' ? filtered.sort((a, b) => b.recentAt - a.recentAt) : filtered;
}

function tileFor(row) {
  const item = document.createElement('li');
  const tile = document.createElement('button');
  tile.type = 'button';
  tile.className = 'sticker-tile';
  tile.dataset.id = row.id;
  tile.title = row.desc;
  tile.setAttribute('aria-label', '发送表情：' + row.desc);
  const imageWrap = document.createElement('span');
  imageWrap.className = 'sticker-image-wrap';
  const placeholder = document.createElement('span');
  placeholder.className = 'sticker-placeholder';
  placeholder.setAttribute('aria-hidden', 'true');
  placeholder.append(document.createTextNode('▧'));
  const missing = document.createElement('small');
  missing.textContent = '预览待加载';
  placeholder.append(missing);
  imageWrap.append(placeholder);
  const source = imageSource(row.url);
  if (source) {
    const image = document.createElement('img');
    image.className = 'sticker-image sticker-loading';
    image.alt = '';
    image.loading = 'lazy';
    image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('load', () => { image.classList.remove('sticker-loading'); placeholder.hidden = true; });
    image.addEventListener('error', () => { image.hidden = true; placeholder.hidden = false; missing.textContent = '预览不可用'; });
    image.src = source;
    imageWrap.append(image);
  } else missing.textContent = '预览不可用';
  const label = document.createElement('span');
  label.className = 'sticker-label';
  label.textContent = row.desc;
  tile.append(imageWrap, label);
  tile.addEventListener('click', () => { void sendSticker(row); });
  item.append(tile);
  return item;
}

function render() {
  const filtered = selectedRecords();
  grid.replaceChildren(...filtered.slice(0, shown).map(tileFor));
  byId('sticker-more').hidden = shown >= filtered.length;
  byId('sticker-more').textContent = '再显示 ' + Math.min(PAGE_SIZE, Math.max(0, filtered.length - shown)) + ' 张';
  byId('sticker-empty').hidden = filtered.length > 0;
  const query = search.value.trim();
  byId('sticker-empty').textContent = loading && !loaded ? '正在读取收藏…' : query ? '没有找到这个备注\n换个词试试，或者导入一张新表情。'
    : category === 'recent' ? '最近还没有使用表情\n成功发送后，常用表情会留在这里。'
      : category === 'local' ? '本地收藏还是空的\n点右上角「导入」，为喜欢的表情加个备注。'
        : !loaded && errorText ? '暂时无法读取收藏\n可稍后刷新，或先导入本地表情。'
          : '收藏栏还是空的\n连接桥接同步 QQ 收藏，或点「导入」添加本地表情。';
  const count = filtered.length;
  byId('sticker-count').textContent = loaded ? count + ' 张' + (count > shown ? ' · 已显示 ' + shown + ' 张' : '') +
    (latest.truncated ? ' · 部分收藏未加载' : '') : '常用的表情，随手就能找到';
  for (const button of byId('sticker-categories').querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.category === category));
  }
  byId('sticker-destination').textContent = '点一张，发送给' + assistantName();
  const synced = new Date(latest.syncedAt ?? NaN);
  byId('sticker-updated').textContent = Number.isFinite(synced.getTime()) ? '同步于 ' + timeFormat.format(synced) : '';
  updateControls();
}

async function load(force = false) {
  if (loading || (!force && loaded && Date.now() - lastLoad < CACHE_MS)) return;
  loading = true;
  errorText = '';
  updateControls();
  try {
    const { response, data } = await request('/chat/api/stickers?limit=1000', undefined, openController?.signal);
    if (!response.ok || data?.ok !== true || !Array.isArray(data.stickers)) {
      ready = false;
      throw new Error(problem(data, '收藏暂时没有刷新成功，请稍后再试。'));
    }
    const seen = new Set();
    records = data.stickers.slice(0, 1000).flatMap(row => {
      if (!row || typeof row.id !== 'string' || !row.id || row.id.length > 240 || seen.has(row.id)) return [];
      seen.add(row.id);
      const recent = typeof row.recentAt === 'number' ? row.recentAt : Date.parse(row.recentAt);
      return [{ id: row.id, url: row.url, desc: shortText(row.desc, 80) || '',
        source: row.source === 'local' ? 'local' : 'bridge', recentAt: Number.isFinite(recent) ? recent : null }];
    });
    if (pending?.contextId && data.contextId && pending.contextId !== data.contextId) {
      pending = null;
      rememberPending(null);
      showReceipt('unknown', '会话已切换。原表情回执保留在原会话中，不会转发到当前会话。');
    }
    latest = data;
    ready = data.sendReady === true;
    warning = [data.stale ? '收藏数据已过期；当前显示上次内容。' : '', shortText(data.warning, 220)].filter(Boolean).join(' ');
    if (!ready && !warning) warning = '当前通道还不能接收表情。收藏和搜索仍可使用。';
    loaded = true;
    lastLoad = Date.now();
  } catch (error) {
    if (error.name === 'AbortError') return;
    ready = false;
    errorText = shortText(error.message, 260) || '收藏暂时没有刷新成功，请稍后再试。';
    if (loaded) warning = '已过期：保留上次收藏。';
  } finally {
    loading = false;
    render();
  }
}

async function applyReceipt(data) {
  if (pending && typeof data?.requestId === 'string' && /^[A-Za-z0-9_-]{8,128}$/.test(data.requestId)) {
    pending.requestId = data.requestId;
    rememberPending(pending);
  }
  if (data?.status === 'confirmed' && data.serverConfirmed === true) {
    const saved = pending;
    const receiptId = shortText(String(data.receiptId ?? data.messageId ?? ''), 100);
    pending = null;
    rememberPending(null);
    // CETVIA_STICKER_QUIET_V1：送成功了就不再弹「表情已交给渟」这种回执，
    // 只在失败/待确认时才提示（静默成功，别刷存在感）。
    void receiptId;
    window.dispatchEvent(new CustomEvent('cetvia:sticker-updated'));
    await load(true);
  } else if (data?.status === 'rejected') {
    // CETVIA_RETRY_BADGE_V1：失败不再弹底部红条，改成在气泡旁挂「!」（由 app.js 处理）。
    window.dispatchEvent(new CustomEvent('cetvia:sticker-failed', { detail: { id: pending?.id, desc: pending?.desc } }));
    pending = null;
    rememberPending(null);
  } else {
    window.dispatchEvent(new CustomEvent('cetvia:sticker-failed', { detail: { id: pending?.id, desc: pending?.desc } }));
    showReceipt('unknown', '暂时无法确认这张表情是否送达。');
  }
  updateControls();
}

async function sendSticker(row) {
  if (!ready || sending || pending) return;
  const intent = { id: row.id, desc: row.desc, requestId: crypto.randomUUID(), contextId: latest.contextId ?? null };
  if (!rememberPending(intent)) {
    showReceipt('rejected', '无法保存本次回执记录，暂未发送。请检查浏览器存储是否可用。');
    return;
  }
  pending = intent;
  sending = true;
  // CETVIA_STICKER_QUIET_V2（2026-12-03 主人圈出来要删的那行）：
  // 发送中不再显示「正在把『xxx』交给淳…」这种状态条，安静发就行。
  updateControls();
  try {
    const { response, data } = await request('/chat/api/stickers/send', { id: row.id, requestId: intent.requestId });
    const rejectedBeforeDelivery = [400, 401, 403, 404, 413, 415, 422, 429].includes(response.status);
    await applyReceipt(data?.status || !rejectedBeforeDelivery ? data : { ...data, status: 'rejected' });
  } catch {
    showReceipt('unknown', '连接中断，尚不能确认这张表情是否送达。', '已保留这次请求；核对回执不会重复发送。');
  } finally {
    sending = false;
    byId('sticker-check').hidden = !pending;
    updateControls();
  }
}

async function checkReceipt() {
  if (!pending || sending || checking) return;
  checking = true;
  updateControls();
  try {
    const { data } = await request('/chat/api/stickers/receipts?requestId=' + encodeURIComponent(pending.requestId));
    await applyReceipt(data);
  } catch {
    showReceipt('unknown', '暂时无法查询回执，保留当前请求。', '连接恢复后可再次核对，不会自动重发。');
  } finally {
    checking = false;
    updateControls();
  }
}

function setImportVisible(value) {
  importForm.hidden = !value;
  byId('sticker-import-toggle').setAttribute('aria-expanded', String(value));
  if (value) byId('sticker-file').focus();
}

async function importSticker(event) {
  event.preventDefault();
  if (importing) return;
  const file = byId('sticker-file').files[0];
  if (!file) return;
  if (!/\.(png|gif|webp)$/i.test(file.name) || file.size === 0 || file.size > MAX_STICKER_BYTES) {
    errorText = file.size > MAX_STICKER_BYTES ? '这张表情超过 1 MiB，请换一张较小的图片。' : '请选择 PNG、GIF 或 WebP 格式的完整图片。';
    updateControls();
    return;
  }
  importing = true;
  errorText = '';
  updateControls();
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    const { response, data } = await request('/chat/api/stickers/import', {
      name: file.name, desc: byId('sticker-note').value.trim(), base64: btoa(binary),
    });
    if (!response.ok || data?.ok !== true) throw new Error(problem(data, '未能收藏这张表情，请稍后再试。'));
    importForm.reset();
    setImportVisible(false);
    category = 'local';
    search.value = '';
    shown = PAGE_SIZE;
    await load(true);
    byId('sticker-import-toggle').focus();
  } catch (error) {
    errorText = shortText(error.message, 240) || '未能收藏这张表情。';
  } finally {
    importing = false;
    render();
  }
}

function closePanel(focus = false) {
  panel.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  toggle.setAttribute('aria-label', '打开表情收藏');
  // A submission keeps running and retains its request ID after the panel closes.
  if (focus) toggle.focus();
}

function openPanel() {
  if (byId('chat').hidden) return;
  panel.hidden = false;
  toggle.setAttribute('aria-expanded', 'true');
  toggle.setAttribute('aria-label', '关闭表情收藏');
  openController ??= new AbortController();
  render();
  search.focus();
  void load();
  if (pending && !sending) {
    showReceipt('unknown', '有一张表情正在等待回执核对。', '不会自动重发，可查询原请求。');
    void checkReceipt();
  }
}

toggle.addEventListener('click', () => { panel.hidden ? openPanel() : closePanel(); });
window.addEventListener('cetvia:profile-changed', () => render());
byId('sticker-close').addEventListener('click', () => closePanel(true));
byId('sticker-refresh').addEventListener('click', () => { void load(true); });
byId('sticker-more').addEventListener('click', () => { shown += PAGE_SIZE; render(); });
byId('sticker-check').addEventListener('click', () => { void checkReceipt(); });
byId('sticker-import-toggle').addEventListener('click', () => setImportVisible(importForm.hidden));
importForm.addEventListener('submit', importSticker);
search.addEventListener('input', () => { shown = PAGE_SIZE; render(); });
byId('sticker-categories').addEventListener('click', event => {
  const button = event.target.closest('button[data-category]');
  if (!button || !['all', 'recent', 'bridge', 'local'].includes(button.dataset.category)) return;
  category = button.dataset.category;
  shown = PAGE_SIZE;
  byId('sticker-scroll').scrollTop = 0;
  render();
});
document.addEventListener('pointerdown', event => {
  if (!panel.hidden && !panel.contains(event.target) && !toggle.contains(event.target)) closePanel();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !panel.hidden) { event.preventDefault(); closePanel(true); }
});
new MutationObserver(() => {
  if (!byId('chat').hidden) return;
  closePanel();
  openController?.abort();
  openController = undefined;
  ready = false;
  lastLoad = 0;
  records = [];
  loaded = false;
  latest = {};
}).observe(byId('chat'), { attributes: true, attributeFilter: ['hidden'] });
if (pending) showReceipt('unknown', '有一张表情等待核对。', '打开收藏栏即可查询原回执，不会自动重发。');
