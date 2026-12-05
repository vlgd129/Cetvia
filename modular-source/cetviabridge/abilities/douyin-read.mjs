const VIDEO_HOSTS = new Set(['douyin.com', 'www.douyin.com', 'm.douyin.com', 'www.iesdouyin.com', 'm.iesdouyin.com']);
const SHORT_HOST = 'v.douyin.com';
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const VIDEO_ID = /^\d{6,24}$/;
const ORIGIN = 'https://www.douyin.com';

function douyinUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (
      !['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
      (url.hostname !== SHORT_HOST && !VIDEO_HOSTS.has(url.hostname))
    ) return null;
    url.protocol = 'https:';
    return url;
  } catch {
    return null;
  }
}

export function douyinVideoUrl(value, base) {
  const url = douyinUrl(value, base);
  if (!url || !VIDEO_HOSTS.has(url.hostname)) return null;
  const pathMatch = /^\/(?:share\/)?video\/(\d{6,24})\/?$/.exec(url.pathname);
  const modalId = url.searchParams.get('modal_id');
  const id = pathMatch?.[1] ?? (VIDEO_ID.test(modalId || '') ? modalId : null);
  return id ? `${ORIGIN}/video/${id}` : null;
}

export function localDouyinDebuggerUrl(address, port, type) {
  try {
    const url = new URL(address);
    const pathPrefix = '/devtools/' + type + '/';
    return url.protocol === 'ws:' && !url.username && !url.password &&
      ['127.0.0.1', 'localhost'].includes(url.hostname) && Number(url.port) === port &&
      url.pathname.startsWith(pathPrefix) && url.pathname.length > pathPrefix.length;
  } catch { return false; }
}

export function douyinPageLocationGuard(target) {
  const { origin, pathname } = new URL(target);
  if (origin === ORIGIN && pathname === '/jingxuan') {
    return `location.origin === ${JSON.stringify(origin)} && /^(?:\\/|\\/jingxuan(?:\\/\\d{6,24})?\\/?)$/.test(location.pathname)`;
  }
  return `location.origin === ${JSON.stringify(origin)} && location.pathname.replace(/\\/$/, '') === ${JSON.stringify(pathname.replace(/\/$/, ''))}`;
}

export async function resolveDouyinVideo(input, { fetchImpl = fetch, userAgent, timeoutMs = 12000 } = {}) {
  const share = String(input ?? '').replace(/\\\//g, '/').replace(/\\:/g, ':');
  const links = share.match(/https?:\/\/[^\s<>"'“”‘’。，、；！？《》【】（）]+/gi) || [];
  let initial = null;
  for (const candidate of links) {
    const url = douyinUrl(candidate.replace(/[.,;!?)\]}]+$/, ''));
    if (!url) continue;
    const direct = douyinVideoUrl(url.href);
    if (direct) return direct;
    if (!initial && url.hostname === SHORT_HOST && /^\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) initial = url;
  }
  if (!initial) throw new Error('请粘贴抖音视频链接或完整分享口令');

  const signal = AbortSignal.timeout(timeoutMs);
  const headers = { 'accept-language': 'zh-CN,zh;q=0.9', ...(userAgent ? { 'user-agent': userAgent } : {}) };
  const visited = new Set();
  let next = initial;
  for (let hop = 0; hop < 6 && !visited.has(next.href); hop += 1) {
    visited.add(next.href);
    let response;
    try {
      response = await fetchImpl(next, { redirect: 'manual', headers, signal });
    } catch {
      throw new Error(signal.aborted ? '抖音短链解析超时，请稍后重试' : '连接抖音短链失败，请检查网络');
    }
    await response.body?.cancel().catch(() => {});
    if (!REDIRECTS.has(response.status)) {
      if (response.status === 403 || response.status === 429) {
        throw new Error('抖音暂时限制短链访问，请在浏览器里打开后复制视频地址');
      }
      if (response.status === 404 || response.status === 410) throw new Error('这条抖音分享链接已失效');
      if (response.status >= 500) throw new Error('抖音短链服务暂时不可用，请稍后重试');
      throw new Error('短链没有指向可识别的视频，请在抖音打开后重新复制分享链接');
    }
    const location = response.headers.get('location');
    next = location ? douyinUrl(location, next.href) : null;
    if (!next) throw new Error('短链跳转到了无法识别的地址，请使用抖音分享链接');
    const direct = douyinVideoUrl(next.href);
    if (direct) return direct;
  }
  throw new Error('抖音短链跳转次数过多，请重新复制分享链接');
}

export async function connectDouyinDevTools(address, { WebSocketImpl = WebSocket, connectMs = 4000, commandMs = 5000 } = {}) {
  const socket = new WebSocketImpl(address);
  let nextId = 0;
  const pending = new Map();

  const rejectPending = () => {
    for (const { reject, timer } of pending.values()) {
      clearTimeout(timer);
      reject(new Error('抖音浏览器连接已断开'));
    }
    pending.clear();
  };
  const close = () => {
    rejectPending();
    socket.close();
  };
  socket.addEventListener('close', rejectPending);
  socket.addEventListener('error', rejectPending);
  socket.addEventListener('message', ({ data }) => {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    clearTimeout(request.timer);
    if (message.error) request.reject(new Error(`抖音浏览器操作失败（${request.method}）`));
    else request.resolve(message.result);
  });

  try {
    await new Promise((resolve, reject) => {
      const finish = (error) => {
        clearTimeout(timer);
        socket.removeEventListener('open', onOpen);
        socket.removeEventListener('close', onError);
        socket.removeEventListener('error', onError);
        if (error) reject(error);
        else resolve();
      };
      const onOpen = () => finish();
      const onError = () => finish(new Error('无法连接抖音浏览器'));
      const timer = setTimeout(() => finish(new Error('连接抖音浏览器超时')), connectMs);
      socket.addEventListener('open', onOpen);
      socket.addEventListener('close', onError);
      socket.addEventListener('error', onError);
    });
  } catch (error) {
    close();
    throw error;
  }

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (socket.readyState !== 1) {
      reject(new Error('抖音浏览器连接已断开'));
      return;
    }
    const id = ++nextId;
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`抖音浏览器操作超时（${method}）`));
    }, commandMs);
    pending.set(id, { resolve, reject, timer, method });
    try { socket.send(JSON.stringify({ id, method, params })); } catch (error) {
      pending.delete(id);
      clearTimeout(timer);
      reject(error);
    }
  });

  return {
    close,
    send,
    async click(x, y) {
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x, y });
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x, y });
    },
    async scroll({ x, y, deltaY }) {
      await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x, y, deltaX: 0, deltaY });
    },
    async evaluate(expression) {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result?.exceptionDetails) throw new Error('读取抖音网页内容失败');
      return result?.result?.value;
    },
    async screenshot() {
      return (await send('Page.captureScreenshot', { format: 'png' }))?.data || '';
    }
  };
}

// Creating a tab through /json/new can select it and raise Edge on Windows.
export async function createDouyinBackgroundTab(port, url) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('抖音浏览器端口无效');
  const endpoint = 'http://127.0.0.1:' + port;
  const response = await fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(3000) });
  const version = response.ok && await response.json();
  if (!localDouyinDebuggerUrl(version?.webSocketDebuggerUrl, port, 'browser')) throw Error('抖音浏览器没有返回本机连接');
  const browser = await connectDouyinDevTools(version.webSocketDebuggerUrl);
  let id;
  try {
    ({ targetId: id } = await browser.send('Target.createTarget', { url, background: true }));
    if (typeof id !== 'string' || !id) throw Error('无法创建抖音后台标签页');
    const deadline = Date.now() + 3000;
    do {
      const pages = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(3000) });
      const tab = pages.ok && (await pages.json()).find(row => row.type === 'page' && row.id === id);
      if (localDouyinDebuggerUrl(tab?.webSocketDebuggerUrl, port, 'page')) return tab;
      await new Promise(resolve => setTimeout(resolve, 50));
    } while (Date.now() < deadline);
    throw Error('抖音浏览器没有返回后台标签页');
  } catch (error) {
    if (id) await browser.send('Target.closeTarget', { targetId: id }).catch(() => {});
    throw error;
  } finally { browser.close(); }
}

export function douyinPageIssue(text) {
  const value = String(text || '');
  if (/请完成安全验证|请进行安全验证|访问过于频繁|请完成下方验证|请完成验证后继续|验证码中间页|验证后继续访问|请完成验证后继续访问|拖动滑块/.test(value)) return '抖音要求完成网页验证，请在抖音浏览器窗口中处理后重试';
  if (/该视频已删除|该视频已下架|视频不存在|视频不见了|作者已设置为私密|该作品暂不可见|该作品已被删除|视频暂时无法播放/.test(value)) return '此抖音视频已删除、设为私密或暂时无法播放';
  if (/登录后免费畅享|登录后观看|登录(?:后|即可)查看评论|登录后继续观看|登录后查看更多|登录后搜索|登录后查看搜索结果/.test(value)) return '抖音要求登录，请打开登录窗口完成登录后重试';
  return '';
}

// Runs in the dedicated Douyin search tab, using the result cards the page has rendered.
export function douyinRedirectIssue() {
  if (location.origin !== 'https://www.douyin.com') return;
  if (/^\/(?:verify|captcha)(?:\/|$)/.test(location.pathname)) return { text: '请完成安全验证' };
  if (/^\/(?:passport|login)(?:\/|$)/.test(location.pathname)) return { text: '登录后搜索' };
}

export function douyinSearchState() {
  const visible = (el) => !!el?.getClientRects().length && (el.checkVisibility?.() ?? true);
  const title = document.title || '';
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-e2e="login-modal"]'))
    .filter(visible).map((el) => el.innerText || '').join('\n').slice(0, 1000);
  const root = document.querySelector('#search-result-container, [data-e2e="search-result-list"], [data-e2e="search-result"], #search-content-area')
    || document.querySelector('main') || document.body;
  const cardSelector = '[data-e2e^="search-card"], [data-aweme-id], [id^="waterfall_item_"]';
  const linkSelector = 'a[href*="/video/"], a[href*="modal_id="]';
  const candidates = root?.querySelectorAll(cardSelector + ', ' + linkSelector) || [];
  const entries = [];
  const seen = new Set();
  for (const el of candidates) {
    if (!visible(el) || el.closest('aside, nav, [data-e2e="recommend-list"]')) continue;
    const card = el.closest(cardSelector) || el;
    const link = el.matches(linkSelector) ? el : card.querySelector(linkSelector);
    const id = card.getAttribute('data-aweme-id') || /^waterfall_item_(\d{6,24})$/.exec(card.id || '')?.[1];
    const href = /^\d{6,24}$/.test(id || '') ? 'https://www.douyin.com/video/' + id : link?.href;
    if (!href || seen.has(href)) continue;
    seen.add(href);
    const label = card.getAttribute('title') || card.innerText || card.querySelector('img[alt]')?.alt || link?.getAttribute('aria-label') || '';
    entries.push({ href, title: label.replace(/\s+/g, ' ').trim().slice(0, 100) });
    if (entries.length >= 80) break;
  }
  const pageText = (root?.innerText || '').slice(0, 4500);
  const empty = !entries.length && /暂无搜索结果|未找到相关|没有找到|暂时没有更多搜索结果/.test(pageText);
  const text = [title, dialogs, entries.length ? '' : (document.body?.innerText || '').slice(0, 2500)].join('\n');
  return { entries, empty, text };
}

export function douyinFeedState(search = false) {
  const selector = search
    ? '[data-aweme-id],[data-e2e="search-card-item"],[data-e2e="search-result"] a[href*="/video/"],[id^="waterfall_item_"],#search-result-container a[href*="/video/"]'
    : '.discover-video-card-item,[data-aweme-id],[data-item-id],[id^="waterfall_item_"],[data-e2e="feed-active-video"],a[href*="/video/"],a[href*="modal_id="]';
  const entries = [];
  for (const card of document.querySelectorAll(selector)) {
    if (!card.getClientRects().length || card.closest(search ? 'aside,nav,[data-e2e="recommend-list"]' : 'aside,nav')) continue;
    const id = card.getAttribute('data-aweme-id') || card.getAttribute('data-item-id') ||
      /^waterfall_item_(\d{6,24})$/.exec(card.id || '')?.[1];
    const link = card.matches('a[href]') ? card : card.querySelector('a[href*="/video/"],a[href*="modal_id="]');
    const href = /^\d{6,24}$/.test(id || '') ? 'https://www.douyin.com/video/' + id : link?.href;
    if (href) entries.push({ href, title: (card.getAttribute('title') || card.innerText || card.querySelector('img[alt]')?.alt || '').replace(/\s+/g, ' ').trim().slice(0, 120) });
    if (entries.length >= 80) break;
  }
  if (!search && typeof location !== 'undefined') {
    const url = new URL(location.href);
    const id = url.searchParams.get('modal_id') || /^\/jingxuan\/(\d{6,24})\/?$/.exec(url.pathname)?.[1];
    if (/^\d{6,24}$/.test(id || '')) entries.unshift({ href: 'https://www.douyin.com/video/' + id, title: document.title });
  }
  return { entries, text: document.title + '\n' + (document.body?.innerText || '').slice(0, 4500) };
}

function douyinWheelTarget() {
  const media = [...document.querySelectorAll('main video,video,main [data-aweme-id],.discover-video-card-item')];
  for (const element of media) {
    const rect = element.getBoundingClientRect();
    const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    if (right - left > 40 && bottom - top > 40) {
      return { x: (left + right) / 2, y: (top + bottom) / 2, deltaY: Math.round(innerHeight * 0.9) };
    }
  }
  return { x: Math.floor(innerWidth / 2), y: Math.floor(innerHeight / 2), deltaY: Math.round(innerHeight * 0.9) };
}

export async function readDouyinFeedPage(page, waitForPage, seen = new Set()) {
  const script = `(${douyinFeedState})()`;
  const entries = new Map();
  function collect(state) {
    for (const entry of state.entries || []) {
      const href = douyinVideoUrl(entry.href);
      if (href && !seen.has(href) && !entries.has(href)) entries.set(href, { href, title: entry.title || '' });
    }
  }
  let state = await waitForPage(page, script, current => current.entries?.some(entry => douyinVideoUrl(entry.href)), 8000);
  if (douyinPageIssue(state.text)) return { ...state, entries: [] };
  collect(state);
  for (let attempt = 0; entries.size < 2 && attempt < 4; attempt++) {
    const target = await page.evaluate(`(${douyinWheelTarget})()`);
    if (!target || !await page.scroll(target)) break;
    const known = new Set((state.entries || []).map(entry => douyinVideoUrl(entry.href)).filter(Boolean));
    state = await waitForPage(page, script, current => current.entries?.some(entry => {
      const link = douyinVideoUrl(entry.href);
      return link && !known.has(link);
    }), 2000);
    if (douyinPageIssue(state.text)) return { ...state, entries: [] };
    collect(state);
  }
  return { ...state, entries: [...entries.values()] };
}

export function douyinCommentsState(open = false) {
  const isVisible = (element) => element.getClientRects().length &&
    (element.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) ?? true);
  const selectors = ['[data-e2e="comment-list"]', '[data-e2e="comment-panel"]', '[data-e2e="commentList"]'];
  const panel = Array.from(document.querySelectorAll(selectors.join(','))).find(isVisible);
  const buttonSelectors = [
    '[data-e2e="comment-icon"]', '[data-e2e="video-comment"]', '[data-e2e="comment-button"]',
    'button[aria-label*="评论"]', '[role="button"][aria-label*="评论"]', 'button[title*="评论"]'
  ];
  const button = panel ? null : Array.from(document.querySelectorAll(buttonSelectors.join(','))).find(isVisible);
  if (open && button) (button.closest('button,[role="button"]') || button).click();
  const panelText = panel?.innerText || '';
  const panelLines = panelText.split(/\n+/).map((line) => line.trim());
  const emptyLabel = /^(暂无评论|还没有评论|暂时没有评论)[。！!…]*$/;
  const header = /^(?:全部)?评论(?:\s*[:：]?\s*[(（]?\s*[\d.,]+\s*[万亿]?\s*[)）]?)?$/;
  const action = /^(展开|收起|写下你的评论|说点什么吧|没有更多评论了|没有更多了|登录(?:后|即可)查看评论)[。！!…]*$/;
  const loading = /^(?:(?:正在)?加载(?:中|评论(?:中)?)?|加载(?:评论)?失败(?:[，,]\s*请?点击重试)?)[。.…]*$/;
  const items = panel ? Array.from(panel.querySelectorAll('[data-e2e="comment-item"], [data-e2e="comment-level-1"]')) : [];
  const lines = items.length
    ? items.map((item) => (item.innerText || '').replace(/\s+/g, ' ').trim())
    : panelLines.filter((line) => !header.test(line) && !action.test(line) && !loading.test(line) && !emptyLabel.test(line));
  const comments = Array.from(new Set(lines.filter(Boolean))).slice(0, 24);
  return {
    lines: comments,
    hasButton: !!button,
    blank: !comments.length && panelLines.some((line) => emptyLabel.test(line)),
    panelText: panelText.slice(0, 1600),
    text: (document.body?.innerText || '').slice(0, 3500)
  };
}

export function douyinVideoState() {
  const video = document.querySelector('video');
  const meta = (selector) => document.querySelector(selector)?.content?.trim();
  const description = meta('meta[property="og:description"]') || meta('meta[name="description"]') || '';
  return {
    title: meta('meta[property="og:title"]') || document.title?.trim() || '',
    description: description.slice(0, 1000),
    text: [document.title, document.body?.innerText].filter(Boolean).join(' ').replace(/\s+/g, ' ').slice(0, 2000),
    ready: !!(video && video.readyState >= 2 && video.videoWidth),
    duration: video && Number.isFinite(video.duration) ? Math.round(video.duration) : 0
  };
}

export async function seekDouyinVideo(fraction) {
  const video = document.querySelector('video');
  if (!video || !Number.isFinite(video.duration) || !video.duration || video.readyState < 2) return false;
  const time = Math.min(Math.max(0, video.duration - 0.1), video.duration * fraction);
  if (Math.abs(video.currentTime - time) < 0.1) return true;
  return new Promise((resolve) => {
    const finish = (ready) => {
      clearTimeout(timer);
      video.removeEventListener('seeked', onSeek);
      resolve(ready);
    };
    const onSeek = () => finish(video.readyState >= 2);
    const timer = setTimeout(() => finish(false), 2200);
    video.addEventListener('seeked', onSeek, { once: true });
    try { video.currentTime = time; } catch { finish(false); }
  });
}
