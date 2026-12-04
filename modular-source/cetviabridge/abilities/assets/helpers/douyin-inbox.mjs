import fs from 'node:fs/promises';
import path from 'node:path';
import { connectDouyinDevTools, localDouyinDebuggerUrl } from '../../douyin-read.mjs';

// Runs in the dedicated Douyin tab. Take the identity and messages in one DOM read.
export function readInboxConversation(name, cardNumber = 0) {
  if (location.origin !== 'https://www.douyin.com' || !location.pathname.startsWith('/user/')) return null;
  const visible = node => node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
  const dialogs = [...document.querySelectorAll('[data-e2e="im-dialog"]')].filter(visible);
  if (dialogs.length !== 1) return null;
  const dialog = dialogs[0];
  const clean = value => String(value || '').replace(/\s+/g, ' ').trim();
  const rows = [...dialog.querySelectorAll('[data-e2e="conversation-item"]')].filter(visible).filter(row =>
    clean(row.querySelector('.conversationConversationItemtitle,[data-e2e="conversation-name"]')?.textContent) === name);
  if (rows.length > 1) return { ok: false, error: '有多个同名抖音会话，请发具体作品的分享链接。' };
  if (!rows.length) return null;
  const headers = [...dialog.querySelectorAll('[class*="StackLayoutStackChatHeaderuser"],[data-e2e="chat-header"],[data-e2e="group-chat-header"]')].filter(visible);
  if (headers.length !== 1) return null;
  const header = headers[0];
  const title = header.querySelector('[class*="StackLayoutStackChatHeadertitle"],[data-e2e="chat-title"],[data-e2e="group-chat-title"]');
  const pane = header.closest('[class*="StackLayoutpagespageRoot"],[data-e2e="chat-page"]');
  const currentName = clean(title?.textContent).replace(/\s+\d+$/, '');
  if (currentName !== name || !pane) return null;

  function childProps(element) {
    const key = Object.keys(element).find(key => key.startsWith('__reactProps$'));
    const children = element[key]?.children;
    return (Array.isArray(children) ? children[0] : children)?.props;
  }
  const conversation = childProps(header)?.conversation;
  const conversationId = conversation?.conversationId || conversation?.id || pane.getAttribute('data-conversation-id');
  const contents = '[data-e2e="msg-item-content"],[data-e2e="message-content"]';
  const quote = '[data-e2e="message-quote"],[data-e2e="message-reply-preview"],[class*="MessageItemReply"],[class*="MessageItemQuote"],[class*="QuoteMessage"]';
  const items = [];
  const conversationIds = new Set();
  for (const node of pane.querySelectorAll(contents)) {
    if (node.parentElement?.closest(contents) || node.closest(quote)) continue;
    const box = node.closest('[class*="messageMessageBoxmessageBox"],[data-e2e="message-row"]') || node;
    const msg = childProps(node)?.message;
    const messageConversation = msg?.conversationId;
    if (messageConversation === undefined || messageConversation === null || messageConversation === '') continue;
    if (conversationId && String(messageConversation) !== String(conversationId)) continue;
    conversationIds.add(String(messageConversation));
    if (conversationIds.size > 1) return null;
    const ancestors = [];
    for (let element = node; element && element !== dialog && dialog.contains(element); element = element.parentElement) ancestors.push(element);
    const fromMe = ancestors.some(element => element.getAttribute('data-direction') === 'outgoing' ||
      element.getAttribute('data-is-self') === 'true' || element.getAttribute('data-is-from-me') === 'true' ||
      [...element.classList].some(token => /(?:^|[_-]|Content|Box)isFromMe(?:[_-]|$)/i.test(token)));
    const fromOther = ancestors.some(element => element.getAttribute('data-direction') === 'incoming' ||
      element.getAttribute('data-is-self') === 'false' || element.getAttribute('data-is-from-me') === 'false') ||
      box.classList.contains('messageMessageBoxmessageBox');
    if (!fromMe && !fromOther) continue;
    const cards = [...node.querySelectorAll('[class*="ShareAwemecontainer"],[data-e2e="shared-video-card"]')].filter(c => !c.closest(quote));
    const card = cards[0];
    let shareLink = '';
    if (cards.length === 1 && !fromMe) {
      const ids = new Set();
      for (const link of [card, ...card.querySelectorAll('a[href]')]) {
        const href = link.getAttribute('href');
        if (!href) continue;
        try {
          const u = new URL(href, location.href);
          const match = /^\/(?:share\/)?video\/(\d{6,24})\/?$/.exec(u.pathname);
          if (u.origin === location.origin && !u.username && !u.password && match) ids.add(match[1]);
        } catch {}
      }
      const itemId = msg?._parsedContent?.itemId;
      if (msg.serverId && /^\d{1,64}$/.test(String(msg.serverId)) && typeof itemId === 'string' && /^\d{6,24}$/.test(itemId)) ids.add(itemId);
      if (ids.size === 1) shareLink = 'https://www.douyin.com/video/' + [...ids][0];
    }
    const emoji = !!node.querySelector('[class*="MessageItemEmoji"]');
    const text = cardNumber || card ? '' : clean(node.innerText).slice(0, 1200);
    items.push({ fromMe, share: !!card, shareLink, shareMessageId: !fromMe && card && /^\d{1,64}$/.test(String(msg.serverId || '')) ? String(msg.serverId) : '', emoji, text });
  }
  const list = pane.querySelector('[class*="messageMessageListlist"],[data-e2e="message-list"]');
  if (list) {
    const style = getComputedStyle(list);
    if (style.flexDirection === 'column-reverse' || style.transform !== 'none' && new DOMMatrix(style.transform).d < 0) items.reverse();
  }
  if (!items.length) return null;
  const received = items.filter(item => !item.fromMe);
  if (cardNumber) {
    const card = received.filter(item => item.share).at(-cardNumber);
    if (!card) return { ok: false, error: '当前会话已加载的消息中没有这张收到的分享卡。' };
    if (!card.shareLink) return { ok: false, error: '无法确认这张卡片对应的作品，请复制它的分享链接。' };
    return { ok: true, shareLink: card.shareLink };
  }
  const last = received.at(-1);
  const lastShareItem = last?.share ? last : null;
  return { ok: true, to: name, items: items.slice(-12),
    incoming: received.filter(it => !it.share && it.text).slice(-3).map(it => it.text),
    outgoing: items.filter(it => it.fromMe && !it.share && it.text).slice(-2).map(it => it.text),
    lastShare: !!last?.share, shareLink: last?.shareLink || '', shareMessageId: lastShareItem?.shareMessageId || '' };
}

function inboxAction(name) {
  if (location.origin !== 'https://www.douyin.com' || !location.pathname.startsWith('/user/')) return {};
  const visible = el => el?.getClientRects().length && getComputedStyle(el).visibility !== 'hidden';
  const dialog = [...document.querySelectorAll('[data-e2e="im-dialog"]')].find(visible);
  const element = dialog ? [...dialog.querySelectorAll('[data-e2e="conversation-item"]')].filter(row =>
    row.querySelector('.conversationConversationItemtitle,[data-e2e="conversation-name"]')?.textContent?.trim() === name)
    : [document.querySelector('[data-e2e="im-entry"]')].filter(visible);
  if (element.length > 1) return { error: '有多个同名抖音会话，请使用具体分享链接。' };
  if (!visible(element[0])) return {};
  element[0].scrollIntoView({ block: 'nearest' });
  const r = element[0].getBoundingClientRect();
  return { action: dialog ? 'select' : 'open', x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

export async function readDouyinInbox(port, profile, name, cardNumber = 0) {
  if (!name || name.length > 100 || !Number.isInteger(cardNumber) || cardNumber < 0 || cardNumber > 50) throw Error('抖音会话名或分享卡序号无效。');
  const endpoint = 'http://127.0.0.1:' + port;
  const expression = '(' + readInboxConversation + ')(' + JSON.stringify(name) + ',' + cardNumber + ')';
  const list = await (await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(3000) })).json();
  let saved;
  try { saved = JSON.parse(await fs.readFile(path.join(profile, 'cetvia-im-target.json'), 'utf8')); } catch {}
  const current = list.find(t => t.type === 'page' && t.id === saved?.id && saved.port === port);
  if (localDouyinDebuggerUrl(current?.webSocketDebuggerUrl, port, 'page')) {
    let page;
    try {
      page = await connectDouyinDevTools(current.webSocketDebuggerUrl);
      const snapshot = await page.evaluate(expression);
      if (snapshot) return snapshot;
    } catch {} finally { page?.close(); }
  }
  const target = await (await fetch(endpoint + '/json/new?' + encodeURIComponent('https://www.douyin.com/user/self'),
    { method: 'PUT', signal: AbortSignal.timeout(5000) })).json();
  if (!target.id || !localDouyinDebuggerUrl(target.webSocketDebuggerUrl, port, 'page')) throw Error('无法打开抖音私信读取页。');
  let page;
  try {
    page = await connectDouyinDevTools(target.webSocketDebuggerUrl);
    let lastAction;
    const deadline = Date.now() + 20_000;
    do {
      const snapshot = await page.evaluate(expression);
      if (snapshot) return snapshot;
      const step = await page.evaluate('(' + inboxAction + ')(' + JSON.stringify(name) + ')');
      if (step.error) throw Error(step.error);
      if (step.action && step.action !== lastAction) {
        await page.click(step.x, step.y);
        lastAction = step.action;
      }
      await new Promise(resolve => setTimeout(resolve, 400));
    } while (Date.now() < deadline);
    throw Error('没有读到指定抖音会话，请检查登录状态、联系人名称和已加载的消息。');
  } finally {
    page?.close();
    await fetch(endpoint + '/json/close/' + encodeURIComponent(target.id), { signal: AbortSignal.timeout(2000) }).catch(() => {});
  }
}
