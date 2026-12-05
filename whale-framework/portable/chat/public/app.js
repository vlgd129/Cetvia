const node = (id) => document.getElementById(id);
const input = node('draft');
const unlockInput = node('unlock-code');
const scrollArea = node('scroll-area');
const list = node('messages');
const avatarTemplate = node('message-avatar');
const { runtime, page, chatMode } = document.querySelector('.shell').dataset;
const integrated = runtime === 'cetvia';
const desktop = integrated && document.documentElement?.dataset.appearance === 'ocean';
const loginPage = integrated && page === 'login' && chatMode !== 'existing-bridge';
const MAX_TEXT = 2000;
const CONNECTED_INTERVAL = 3200;
const ACTIVE_INTERVAL = 1000;
const MAX_RETRY_INTERVAL = 16000;
const AVATAR_REFRESH_INTERVAL = 1000;
const RESUME_FRESH_MS = 60_000;
const avatarSources = { assistant: null, user: null };
let profile = { name: '', subtitle: '', birthday: '' };
function personalized(text) { return text.replaceAll('{name}', assistantName()); }
const deliveryText = {
  'awaiting-log': '已送达，正在等{name}这轮回复（最多 30 秒）。聊天记录暂时没变化也不影响送达状态。',
  'reply-observed': '{name}这轮已回复，消息显示在聊天记录中。',
  'accepted-no-reply': '已送达，可能不回。{name}这轮还没有可确认的回复，你可以继续发下一条。',
};
const cetviaDeliveryText = {
  'awaiting-log': '已送达，正在等{name}这轮回复（最多 30 秒）。',
  'reply-observed': '{name}这轮已回复，消息显示在聊天记录中。',
  'accepted-no-reply': '已送达，可能不回。{name}这轮还没有可确认的回复，你可以继续发下一条。',
};
const bridgeUnavailable = new Set(['CHAT_BRIDGE_OFFLINE', 'CHAT_BRIDGE_AUTH_FAILED', 'CHAT_NOT_CONFIGURED']);
const cetviaUnavailable = new Set([
  'CHAT_DSH_STARTING', 'CHAT_DSH_START_FAILED', 'CHAT_DSH_OFFLINE',
  'CHAT_DSH_UNAVAILABLE', 'CHAT_SIGN_IN_REQUIRED', 'CHAT_IDENTITY_UNAVAILABLE', 'CHAT_LOCAL_STATE_INVALID',
]);
const definiteSendFailures = new Set([
  'CHAT_UNAVAILABLE', 'CHAT_BRIDGE_REJECTED', 'CHAT_BUSY', 'CHAT_HISTORY_UNAVAILABLE', 'INVALID_TEXT',
  ...bridgeUnavailable,
  ...cetviaUnavailable,
]);
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const messagesByCode = {
  CHAT_UNAVAILABLE: '聊天桥接暂时不可用，请稍后刷新。',
  CHAT_BRIDGE_OFFLINE: '{name}的聊天桥接未运行。',
  CHAT_BRIDGE_AUTH_FAILED: '本机桥接拒绝了访问，请检查桥接配置中的控制台令牌。',
  CHAT_BRIDGE_REJECTED: '桥接拒绝接收这条消息。',
  CHAT_BUSY: '上一条消息的状态还在核对中，请稍等。',
  CHAT_NOT_CONFIGURED: '{name}的聊天尚未配置，请检查便携包的聊天设置。',
  CHAT_HISTORY_UNAVAILABLE: '暂时无法读取聊天记录。',
  CHAT_DSH_STARTING: 'DeepSeek Harness 正在启动，请稍等。',
  CHAT_DSH_START_FAILED: 'DeepSeek Harness 启动失败，请查看 Cetvia 启动窗口。',
  CHAT_DSH_OFFLINE: 'DeepSeek Harness 已停止，请重新启动 Cetvia。',
  CHAT_DSH_UNAVAILABLE: '暂时无法连接 DeepSeek Harness，请检查 Cetvia 的运行状态。',
  CHAT_IDENTITY_UNAVAILABLE: '暂时读不到{name}的人格与记忆，请检查导入位置。',
  CHAT_LOCAL_STATE_INVALID: 'Cetvia 无法读取自己的会话状态，请查看启动窗口。',
  CHAT_SIGN_IN_REQUIRED: '请点击「打开 DeepSeek 登录页」，登录后返回聊天。',
  CHAT_REPLY_FAILED: '这次回复未能完成。',
  CHAT_REPLY_PENDING_TIMEOUT: '暂未看到{name}回复。新回复会自动显示。',
  CHAT_TIMEOUT: '请求已超时。',
  CHAT_OUTCOME_UNKNOWN: '暂时无法确认发送结果。',
  INVALID_TEXT: '请输入 1 到 2,000 个字符。',
};
const existingBridgeProblems = {
  CHAT_BRIDGE_OFFLINE: '本机桥接未运行。请启动桥接，Cetvia 会自动重连。',
  CHAT_DSH_OFFLINE: '本机桥接已连接，{name}的 DSH 暂不可用。请检查正在运行的 DSH。',
  CHAT_HISTORY_UNAVAILABLE: '暂时无法读取{name}的控制台聊天记录。',
  CHAT_NOT_CONFIGURED: '本机桥接尚未配置，请检查 Cetvia 的聊天设置。',
  CHAT_BRIDGE_AUTH_FAILED: '发送失败：桥接访问令牌无效或已失效，请检查本机令牌文件。',
  CHAT_BRIDGE_REJECTED: '发送失败：桥接拒绝了这条消息，请检查会话白名单和后台状态。',
};

let mode = 'loading';
let existingBridge = integrated && chatMode === 'existing-bridge';
let connected = false;
let busy = false;
let historyUnscoped = false;
let unlocking = false;
let sending = false;
let history = [];
let serverHistory = [];
let historyCursor = null;
let lastStateAt = 0;
let stateDirty = false;
let stickerMessages = [];
const pageMessages = [];
let hasHistory = false;
let pollTimer = 0;
let polling = false;
let pollAgain = false;
let retryInterval = ACTIVE_INTERVAL;
let pending;
let delivery = null;
let turnState;
const turnStateText = { delivered: '', thinking: '{name}正在说…', channel_down: '通道断了·正在重连' };
const turnStateTone = { delivered: 'delivered', thinking: 'thinking', channel_down: 'down' };
let stateCode;
let setupReady = false;
let setupPhase;
let identity;
let personaConfigured = false;
let stateProblem = '';
let feedback = '';
let avatarTimer = 0;
let avatarRequest;
const avatarImages = new WeakMap();

function setText(target, text) {
  if (target.textContent !== text) target.textContent = text;
}

function showProblem(id, text) {
  const target = node(id);
  setText(target, text);
  target.hidden = text === '';
}

async function request(path, payload) {
  const response = await fetch(path, {
    method: payload === undefined ? 'GET' : 'POST',
    ...(payload === undefined ? {} : {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }),
    cache: 'no-store',
    mode: 'same-origin',
    credentials: 'same-origin',
    redirect: 'error',
    signal: AbortSignal.timeout(12000),
  });
  return { status: response.status, data: await response.json().catch(() => null) };
}

function updateAvatar(image, source) {
  if (avatarImages.get(image) === source) return;
  avatarImages.set(image, source);
  image.hidden = true;
  if (source === null) {
    if (!image.hasAttribute('src')) return;
    image.removeAttribute('src');
  } else image.src = source;
}

function scheduleAvatars(delay = AVATAR_REFRESH_INTERVAL) {
  clearTimeout(avatarTimer);
  if (mode === 'chat' && !loginPage && !document.hidden && !avatarRequest) avatarTimer = setTimeout(refreshAvatars, delay);
}

async function refreshAvatars() {
  if (mode !== 'chat' || document.hidden || avatarRequest) return;
  avatarRequest = new AbortController();
  try {
    const response = await fetch('/chat/api/avatars', {
      cache: 'no-store', mode: 'same-origin', credentials: 'same-origin', redirect: 'error',
      signal: AbortSignal.any([avatarRequest.signal, AbortSignal.timeout(3000)]),
    });
    if (response.ok && mode === 'chat') {
      const data = await response.json();
      if (mode !== 'chat' || data?.ok !== true) return;
      for (const role of ['assistant', 'user']) {
        const version = data?.[role];
        const source = typeof version === 'string' && /^[a-f0-9]{64}$/.test(version)
          ? '/chat/api/avatars/' + role + '/' + version + '.png' : null;
        if (source === avatarSources[role]) continue;
        avatarSources[role] = source;
        for (const image of list.querySelectorAll(`.message-avatar-image[data-role="${role}"]`)) updateAvatar(image, source);
      }
    }
  } catch {} finally {
    avatarRequest = undefined;
    scheduleAvatars();
  }
}

function problemFor(code) {
  if (existingBridge && Object.hasOwn(existingBridgeProblems, code)) return personalized(existingBridgeProblems[code]);
  return Object.hasOwn(messagesByCode, code) ? personalized(messagesByCode[code]) : '';
}

function draftLength() {
  return Array.from(input.value.trim()).length;
}

function assistantName() {
  return profile.name || '伙伴';
}

function applyProfile(data) {
  const value = data?.profile;
  if (!value || typeof value !== 'object') return false;
  const clean = key => typeof value[key] === 'string' ? value[key].replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 200) : '';
  const next = { name: clean('name'), subtitle: clean('subtitle'), birthday: clean('birthday') };
  if (JSON.stringify(profile) === JSON.stringify(next)) return false;
  profile = next;
  window.cetviaProfile = { ...profile, displayName: assistantName() };
  window.dispatchEvent?.(new CustomEvent('cetvia:profile-changed', { detail: window.cetviaProfile }));
  return true;
}

function renderIdentity() {
  const name = assistantName();
  const draftLabel = '发消息给' + name;
  setText(node('waiting-title'), existingBridge ? '正在连接本机' + name : '正在连接' + name);
  node('chat').setAttribute('aria-label', assistantName() + '对话');
  setText(node('empty-mark'), 'C');
  setText(node('empty-title'), '给' + name + '发条消息');
  setText(node('draft-label'), draftLabel);
  input.placeholder = draftLabel + '…';
}

function renderControls() {
  const count = draftLength();
  input.disabled = mode !== 'chat' || loginPage;
  input.readOnly = sending || pending?.phase === 'uncertain';
  node('send').disabled = mode !== 'chat' || !connected || busy || sending || Boolean(pending) ||
    count === 0 || count > MAX_TEXT;
  node('send').setAttribute('aria-label', sending ? '正在发送' : '发送消息');
  node('composer').setAttribute('aria-busy', String(sending));
  const counter = node('char-count');
  counter.hidden = count < 1700;
  counter.dataset.over = String(count > MAX_TEXT);
  setText(counter, count + ' / ' + MAX_TEXT);
}

function publishDesktopStatus(connectionText, usesSetup) {
  if (!desktop) return;
  const waitingForSetup = usesSetup && ['CHAT_SIGN_IN_REQUIRED', 'CHAT_DSH_STARTING'].includes(stateCode);
  const connectionTone = connected ? 'online'
    : waitingForSetup || mode === 'locked' || (mode === 'loading' && !stateProblem) ? 'pending' : 'offline';
  let deliveryText = '';
  let deliveryTone = '';
  if (mode === 'chat') {
    // CETVIA_STATUS_QUIET_V1（2026-12-03 主人要求）：送达成功不再显示「已送达」，
    // 只在真正异常（通道断了）或她正在说的时候才出字。
    const turnText = existingBridge ? turnStateText[turnState] : '';
    if (existingBridge && turnText) {
      deliveryText = personalized(turnText);
      deliveryTone = turnStateTone[turnState];
    } else if (usesSetup && connected && pending?.phase !== 'uncertain' && !sending) {
      if (busy) {
        deliveryText = assistantName() + '正在回复…';
        deliveryTone = 'thinking';
      }
    }
  }
  window.postMessage({
    type: 'cetvia:chat-status', connectionText, connectionTone, deliveryText, deliveryTone,
  }, window.location.origin);
}

function renderStatus() {
  node('waiting').hidden = mode !== 'loading';
  node('locked').hidden = mode !== 'locked';
  node('chat').hidden = mode !== 'chat' || loginPage;
  node('deepseek-page').hidden = mode !== 'chat' || !loginPage;
  const badge = node('connection');
  badge.dataset.state = mode === 'chat' ? (connected ? 'online' : 'offline') : 'loading';
  const usesSetup = integrated && !existingBridge;
  let connectionText = '正在检查连接';
  if (mode === 'locked') connectionText = '等待解锁';
  else if (connected) connectionText = existingBridge ? '本机' + assistantName() + '已连接' : usesSetup ? 'DeepSeek 已连接' : '桥接已连接';
  else if (usesSetup && stateCode === 'CHAT_SIGN_IN_REQUIRED') connectionText = '等待登录';
  else if (usesSetup && stateCode === 'CHAT_DSH_STARTING') connectionText = setupPhase === 'unpacking' ? '正在解包' : '正在启动';
  else if (mode === 'chat' || stateProblem) connectionText = existingBridge ? '本机' + assistantName() + '未连接' : usesSetup ? 'DeepSeek 未连接' : '桥接未连接';
  setText(badge, connectionText);
  const turn = node('turn-status');
  turn.hidden = !existingBridge || mode !== 'chat' || !turnStateText[turnState];
  turn.dataset.state = turnState || '';
  setText(turn, personalized(turnStateText[turnState] || ''));

  node('unlock').disabled = unlocking;
  unlockInput.disabled = unlocking;
  setText(node('unlock'), unlocking ? '正在解锁…' : '解锁');
  setText(node('waiting-detail'), stateProblem || '正在读取聊天服务状态。');
  node('waiting-refresh').hidden = !stateProblem;
  node('waiting-refresh').disabled = polling;

  const statusDetail = personalized((usesSetup ? cetviaDeliveryText[delivery] : deliveryText[delivery]) || '');
  let detail = feedback || statusDetail || '';
  if (stateProblem && stateProblem !== detail) detail = [stateProblem, detail].filter(Boolean).join(' ');
  if (existingBridge && historyUnscoped) {
    const warning = '来源不明的 QQ 消息已隐藏，避免混入面板聊天。';
    detail = detail ? detail + ' ' + warning : warning;
  }
  if (busy && connected && !detail) detail = usesSetup ? assistantName() + '正在回复…' : '正在核对上一条消息的状态…';
  if (sending) detail = '消息提交中…';
  if (pending?.phase === 'uncertain') {
    detail = pending.checked ? '暂时无法确认上一条消息是否送达。请核对记录，再决定是否重发。' :
      '暂时无法确认发送结果，正在核对聊天记录。';
  }
  if (!detail && mode === 'chat' && !connected) {
    detail = usesSetup ? '正在等待 DeepSeek 连接恢复。' : '正在等待桥接连接恢复。';
  }

  const notice = node('notice');
  const blankIdentity = usesSetup && identity === 'blank';
  node('identity-notice').hidden = !blankIdentity;
  setText(node('identity-notice'), personaConfigured ? '当前使用你为此本机实例填写的人格卡；没有复制其他实例的记忆。' : '这是空白实例：尚未配置' + assistantName() + '的人格与记忆。');
  notice.hidden = !detail && !blankIdentity;
  notice.dataset.tone = stateProblem || feedback || pending?.phase === 'uncertain' || historyUnscoped ? 'warn' : '';
  setText(node('notice-text'), detail);
  node('notice-text').hidden = !detail;
  node('open-deepseek').hidden = existingBridge;
  node('deepseek-sign-in').hidden = !usesSetup || !setupReady || stateCode !== 'CHAT_SIGN_IN_REQUIRED';
  node('open-dsh').hidden = !usesSetup || !setupReady;
  for (const id of ['setup-progress', 'chat-progress']) node(id).hidden = !usesSetup || stateCode !== 'CHAT_DSH_STARTING';
  if (loginPage) setText(node('deepseek-detail'), setupReady
    ? '打开 DeepSeek Harness 后，在其页面完成账号登录。'
    : stateProblem || '正在等待 DeepSeek Harness 启动。');
  const refresh = node('refresh');
  refresh.hidden = !stateProblem && connected && pending?.phase !== 'uncertain';
  refresh.disabled = polling || sending;
  const edit = node('edit-draft');
  edit.hidden = pending?.phase !== 'uncertain';
  edit.disabled = !pending?.checked || busy || !connected;
  renderControls();
  publishDesktopStatus(connectionText, usesSetup);
}

function nearBottom() {
  return scrollArea.scrollHeight - scrollArea.scrollTop - scrollArea.clientHeight < 70;
}

function updateLatest() {
  node('latest').hidden = history.length === 0 || nearBottom();
}

function scrollToLatest() {
  scrollArea.scrollTop = scrollArea.scrollHeight;
  updateLatest();
}

function messageTimestamp(value) {
  if (value === null || value === undefined || value === '') return null;
  const numeric = typeof value === 'string' && /^\d{10,13}$/.test(value) ? Number(value) : value;
  const date = new Date(typeof numeric === 'number' && numeric < 1e12 ? numeric * 1000 : numeric);
  return Number.isFinite(date.getTime()) ? date : null;
}

function douyinRecovery(message) {
  return integrated && message.role === 'assistant' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(message.searchTicket || '');
}

function searchButtons(message) {
  const group = document.createElement('div');
  group.className = 'notice-actions';
  const feedback = document.createElement('small');
  feedback.setAttribute('role', 'status');
  // Only issue a new, narrow request. Never resend the original message, which may contain other actions.
  const ticket = message.searchTicket;
  for (const [label, text] of [
    ['打开抖音验证窗口', '请调用 dy_login，使用搜索编号 searchTicket=' + ticket + ' 打开这次抖音搜索的验证窗口。'],
    ['继续搜索', '我已处理抖音验证。请只调用 dy_search，使用 searchTicket=' + ticket + ' 继续这次搜索，返回视频标题和链接。'],
  ]) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = label;
    button.addEventListener('click', async () => {
      if (sending || busy || pending || mode !== 'chat' || !connected) {
        feedback.textContent = '请等当前回复完成，并确认聊天已连接。';
        return;
      }
      const latest = serverHistory.findLast(douyinRecovery);
      const at = messageTimestamp(message.at)?.getTime();
      if (!Number.isFinite(at) || Date.now() - at > 15 * 60_000 || latest?.id !== message.id) {
        feedback.textContent = '这次搜索已过期，请重新发起搜索。';
        return;
      }
      feedback.textContent = '';
      await submitText(text, false);
    });
    group.append(button);
  }
  group.append(feedback);
  return group;
}

function messageItem(message) {
  const own = message.role === 'user';
  const item = document.createElement('li');
  item.className = own ? 'message message-user' : 'message';
  item.dataset.chatMessageId = String(message.id);
  const avatar = avatarTemplate.content.firstElementChild.cloneNode(true);
  avatar.dataset.role = message.role;
  if (own) avatar.querySelector('.message-avatar-fallback').textContent = '我';
  const image = avatar.querySelector('img');
  image.dataset.role = message.role;
  image.alt = own ? '我的头像' : assistantName() + '的头像';
  image.addEventListener('load', () => { if (avatarImages.get(image)) image.hidden = false; });
  image.addEventListener('error', () => { image.hidden = true; });
  updateAvatar(image, avatarSources[message.role]);

  const body = document.createElement('div');
  body.className = 'message-body';
  const byline = document.createElement('div');
  byline.className = 'byline';
  const author = document.createElement('strong');
  author.textContent = own ? '我' : assistantName();
  byline.append(author);

  const date = messageTimestamp(message.at);
  if (date) {
    const time = document.createElement('time');
    time.dateTime = date.toISOString();
    const prefix = date.toDateString() === new Date().toDateString() ? '' : dateFormat.format(date) + ' ';
    time.textContent = prefix + timeFormat.format(date);
    byline.append(time);
  }

  if (desktop && typeof window.cetviaChatStar === 'function' && ['number', 'string'].includes(typeof message.id) &&
      !message.failed && !message.stickerUrl && message.text?.trim() && (!existingBridge || message.panelScoped === true)) {
    const star = document.createElement('button');
    star.type = 'button';
    star.className = 'chat-star-action';
    star.textContent = '☆';
    star.title = '存为星辰';
    star.setAttribute('aria-label', '存为星辰');
    const open = () => window.cetviaChatStar(String(message.id));
    star.addEventListener('click', open);
    item.addEventListener('contextmenu', event => {
      if (window.getSelection()?.toString()) return;
      event.preventDefault();
      open();
    });
    byline.append(star);
  }

  const content = document.createElement('p');
  content.textContent = message.text;
  // CETVIA_STICKER_ONLY_IMAGE_V2（2026-12-03 主人圈出来的「（表情）」空气泡）：
  // 只有传输标记、又没有图的消息（一般是表情消息在历史里的文字副本），整条不渲染，
  // 免得同一张表情出来两个气泡。
  const stickerTagMatch = /^\[表情[^\]]*\]\s*/.exec(String(message.text || ''));
  if (stickerTagMatch && !(own && message.stickerUrl)) {
    const rest = String(message.text || '').slice(stickerTagMatch[0].length).trim();
    if (!rest || rest === '表情') {
      const bare = document.createElement('li');
      bare.hidden = true;
      return bare;
    }
    content.textContent = rest;
  }
  if (own && message.stickerUrl) content.hidden = true;
  body.append(byline, content);
  if (!own && message.toolReceipts?.length) {
    const details = document.createElement('details');
    details.className = 'tool-receipts';
    const title = document.createElement('summary');
    const results = message.toolReceipts;
    title.textContent = results.length === 1 ? results[0].label + ' · ' + results[0].summary : results.length + ' 次工具调用';
    const list = document.createElement('ul');
    for (const receipt of results) {
      const row = document.createElement('li');
      const name = document.createElement('code');
      name.textContent = receipt.name;
      row.append(name, ' · ' + receipt.label + ' · ' + receipt.summary);
      list.append(row);
    }
    details.append(title, list);
    body.append(details);
  }
  if (douyinRecovery(message)) body.append(searchButtons(message));
  if (own && message.stickerUrl) {
    const picture = document.createElement('img');
    picture.className = 'message-sticker-image';
    picture.alt = '表情';
    picture.loading = 'lazy';
    picture.decoding = 'async';
    picture.referrerPolicy = 'no-referrer';
    picture.src = message.stickerUrl;
    picture.addEventListener('error', () => {
      picture.hidden = true;
      content.hidden = false;
      content.textContent = '（表情）';
    }, { once: true });
    // 不再写「已交给…/未送达/送达待确认」这些回执文字：失败改成气泡旁的「!」。
    body.append(picture);
  }
  // CETVIA_RETRY_BADGE_V1（2026-12-03 主人要求，像 QQ 那样）：
  // 没送出去的消息在气泡后面挂一个红色「!」，点它用原内容重发。
  if (message.failed) {
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'message-retry';
    retry.textContent = '!';
    retry.title = '没送出去，点这里重发';
    retry.setAttribute('aria-label', '重发这条消息');
    retry.addEventListener('click', (event) => {
      event.preventDefault();
      retryMessage(message, retry);
    });
    body.append(retry);
  }
  item.append(avatar, body);
  return item;
}

function sameMessage(current, nextMessage) {
  return current.id === nextMessage.id && current.text === nextMessage.text &&
    current.role === nextMessage.role && current.at === nextMessage.at &&
    current.stickerUrl === nextMessage.stickerUrl && current.stickerStatus === nextMessage.stickerStatus &&
    current.failed === nextMessage.failed && current.searchTicket === nextMessage.searchTicket &&
    JSON.stringify(current.toolReceipts) === JSON.stringify(nextMessage.toolReceipts);
}

// CETVIA_RETRY_BADGE_V1：重发一条失败的消息（文字走正常输入框提交，表情走表情发送接口）。
async function retryMessage(message, button) {
  if (button) button.disabled = true;
  try {
    if (message.stickerId) {
      const { status, data } = await request('/chat/api/stickers/send',
        { id: message.stickerId, requestId: crypto.randomUUID() });
      const ok = status >= 200 && status < 300 && data &&
        (data.status === 'confirmed' || data.serverConfirmed === true);
      if (ok) {
        message.failed = false;
        renderTimeline();
        return;
      }
    } else if (message.text) {
      input.value = message.text;
      message.failed = false;
      renderTimeline();
      if (!sending) node('composer').requestSubmit();
      return;
    }
  } catch { /* 网络失败就保持感叹号 */ }
  if (button) button.disabled = false;
}

// 表情发送失败时（stickers.js 抛出的事件）给最近一条自己的表情消息挂感叹号。
window.addEventListener('cetvia:sticker-failed', (event) => {
  const detail = event.detail || {};
  const stickers = pageMessages.filter((m) => m.role === 'user' && m.stickerUrl);
  const last = stickers.at(-1);
  if (!last) return;
  last.failed = true;
  if (typeof detail.id === 'string' && detail.id) last.stickerId = detail.id;
  renderTimeline();
});

function renderHistory(next, identityChanged = false) {
  const empty = node('empty');
  empty.hidden = next.length > 0 || !hasHistory;
  const unchangedPrefix = !identityChanged && history.length <= next.length &&
    history.every((message, index) => sameMessage(message, next[index]));
  if (unchangedPrefix && history.length === next.length) return;

  const previousTop = scrollArea.scrollTop;
  const follow = nearBottom() || history.length === 0;
  if (unchangedPrefix) list.append(...next.slice(history.length).map(messageItem));
  else {
    const previous = new Map(history.map((message, index) => [message.id, { message, node: list.children[index] }]));
    list.replaceChildren(...next.map(message => {
      const retained = previous.get(message.id);
      return !identityChanged && retained?.node && sameMessage(retained.message, message) ? retained.node : messageItem(message);
    }));
  }
  history = next;
  if (follow) scrollToLatest();
  else {
    scrollArea.scrollTop = previousTop;
    updateLatest();
  }
}

function renderTimeline(identityChanged = false) {
  const stickerRequests = new Set(stickerMessages.map(message => message.id.slice('sticker:'.length)));
  const timeline = serverHistory.filter(message => message.role !== 'user' || !stickerRequests.has(message.requestId));
  const matchedEchoes = new Set();
  const localMessages = pageMessages.filter(local => {
    const localAt = messageTimestamp(local.at)?.getTime();
    const match = timeline.find(message => {
      if (matchedEchoes.has(message.id) || message.role !== 'user' || message.text !== local.text) return false;
      const serverAt = messageTimestamp(message.at)?.getTime();
      return Number.isFinite(localAt) && Number.isFinite(serverAt) && Math.abs(serverAt - localAt) <= 15_000;
    });
    if (!match) return true;
    matchedEchoes.add(match.id);
    return false;
  });
  let index = 0;
  for (const message of [...localMessages, ...stickerMessages].sort((a, b) => a.at - b.at)) {
    while (index < timeline.length && (messageTimestamp(timeline[index].at)?.getTime() ?? 0) < message.at) {
      index++;
    }
    timeline.splice(index++, 0, message);
  }
  renderHistory(timeline, identityChanged);
}

function showLocked(text = '') {
  clearTimeout(avatarTimer);
  avatarRequest?.abort();
  avatarSources.assistant = avatarSources.user = null;
  const focus = mode !== 'locked';
  mode = 'locked';
  connected = false;
  busy = false;
  historyUnscoped = false;
  hasHistory = false;
  stateCode = undefined;
  setupReady = false;
  setupPhase = undefined;
  identity = undefined;
  renderIdentity();
  stateProblem = '';
  delivery = null;
  turnState = undefined;
  if (pending?.phase === 'accepted') pending = undefined;
  clearTimeout(pollTimer);
  serverHistory = [];
  historyCursor = null;
  lastStateAt = 0;
  stickerMessages = [];
  pageMessages.length = 0;
  renderHistory([]);
  renderStatus();
  showProblem('unlock-error', text);
  if (focus && !document.hidden) unlockInput.focus();
}

function updateDelivery(report, startedPending, startedPhase) {
  if (pending !== startedPending || startedPhase === 'submitting') return;
  if (pending?.phase === 'uncertain') {
    pending.checked = connected && !busy;
    return;
  }
  if (report === 'reply-observed' || report === 'accepted-no-reply') {
    delivery = report;
    pending = undefined;
  } else if (report === 'awaiting-log') {
    delivery = report;
  }
}

function schedulePoll(delay) {
  clearTimeout(pollTimer);
  if (mode === 'locked' || document.hidden) return;
  if (polling) {
    if (delay === 0) pollAgain = true;
    return;
  }
  pollTimer = setTimeout(() => { pollTimer = 0; void poll(); }, delay);
}

async function poll() {
  if (polling || mode === 'locked' || document.hidden) return;
  const startedPending = pending;
  const startedPhase = pending?.phase;
  polling = true;
  renderStatus();
  let delay = CONNECTED_INTERVAL;
  try {
    const { status, data } = await request('/chat/api/state?cursor=' + (historyCursor ?? ''));
    if (status === 401 || data?.code === 'CHAT_LOCKED') {
      showLocked();
      return;
    }
    if (status !== 200 || data?.ok !== true || typeof data.connected !== 'boolean' || !Array.isArray(data.messages)) {
      throw new Error(problemFor(data?.code) || '暂时无法读取聊天记录，稍后重试。');
    }

    const profileChanged = applyProfile(data);
    const first = mode !== 'chat';
    const modeChanged = integrated && data.chatMode === 'existing-bridge' && !existingBridge;
    if (modeChanged) existingBridge = true;
    historyUnscoped = existingBridge && data.historyUnscoped === true;
    const received = data.messages.filter(message => message &&
      (!existingBridge || message.panelScoped === true) &&
      ['user', 'assistant'].includes(message.role) && typeof message.text === 'string' &&
      ['string', 'number'].includes(typeof message.id));
    const incremental = data.reset === false && historyCursor !== null && /^[a-f0-9]{64}$/.test(data.cursor ?? '');
    const next = incremental
      ? [...serverHistory, ...received.filter(message => !serverHistory.some(old => old.id === message.id))].slice(-100)
      : received;
    historyCursor = /^[a-f0-9]{64}$/.test(data.cursor ?? '') ? data.cursor : null;
    lastStateAt = Date.now();
    stateDirty = false;
    stickerMessages = Array.isArray(data.stickerMessages) ? data.stickerMessages.flatMap(item => {
      if (!item || !/^[A-Za-z0-9_-]{8,128}$/.test(item.requestId ?? '') || !Number.isFinite(item.at) ||
          typeof item.desc !== 'string' || typeof item.url !== 'string') return [];
      const valid = /^\/chat\/api\/stickers\/image\/[^/?#]+$/.test(item.url) ||
        /^\/chat\/api\/stickers\/image\?md5=[a-f0-9]{32}$/.test(item.url);
      if (!valid) return [];
      return [{ id: 'sticker:' + item.requestId, role: 'user', text: item.desc.slice(0, 128), at: item.at,
        stickerUrl: item.url, stickerStatus: item.serverConfirmed === true && item.status === 'confirmed' ? 'confirmed' : item.status,
        receiptId: typeof item.receiptId === 'string' ? item.receiptId.slice(0, 128) : '' }];
    }).slice(-100) : [];
    const tail = serverHistory.at(-1);
    const tailIndex = tail ? next.findIndex(message => message.id === tail.id) : -1;
    const newReply = hasHistory && (!tail || tailIndex >= 0) &&
      next.slice(tailIndex + 1).some(message => message.role === 'assistant');
    mode = 'chat';
    hasHistory = true;
    connected = data.connected;
    if (existingBridge && Object.hasOwn(turnStateText, data.turnState)) turnState = data.turnState;
    busy = data.busy === true;
    stateCode = data.error;
    setupReady = integrated && !existingBridge && data.setupReady === true;
    personaConfigured = integrated && !existingBridge && data.personaConfigured === true;
    setupPhase = data.setupPhase;
    stateProblem = stateCode === 'CHAT_DSH_STARTING' && setupPhase === 'unpacking'
      ? '首次启动正在展开 DeepSeek 运行环境，请保留这个窗口。'
      : problemFor(stateCode);
    const nextIdentity = integrated && !existingBridge && (data.identity === 'blank' || data.identity === 'whale') ? data.identity : undefined;
    const identityChanged = modeChanged || nextIdentity !== identity;
    if (identityChanged || profileChanged) {
      identity = nextIdentity;
      renderIdentity();
    }
    if (connected || stateCode === 'CHAT_SIGN_IN_REQUIRED') retryInterval = ACTIVE_INTERVAL;
    else if (stateCode === 'CHAT_DSH_STARTING') {
      retryInterval = ACTIVE_INTERVAL;
      delay = ACTIVE_INTERVAL;
    }
    else {
      delay = retryInterval;
      retryInterval = Math.min(retryInterval * 2, MAX_RETRY_INTERVAL);
    }
    updateDelivery(data.delivery, startedPending, startedPhase);
    serverHistory = next;
    renderStatus();
    renderTimeline(identityChanged || profileChanged);
    if (first) scheduleAvatars(0);
    if (newReply) setText(node('announce'), assistantName() + '发来一条消息。');
    if (first && !loginPage && !matchMedia('(pointer: coarse)').matches) input.focus({ preventScroll: true });
    if (connected && (busy || sending || pending)) delay = ACTIVE_INTERVAL;
  } catch (error) {
    if (existingBridge) turnState = 'channel_down';
    connected = false;
    busy = false;
    stateCode = undefined;
    setupReady = false;
    setupPhase = undefined;
    stateProblem = error instanceof TypeError || error.name === 'TimeoutError' ?
      '暂时无法连接聊天服务，正在重试。' : error.message;
    delay = retryInterval;
    retryInterval = Math.min(retryInterval * 2, MAX_RETRY_INTERVAL);
  } finally {
    const immediate = pollAgain;
    pollAgain = false;
    polling = false;
    renderStatus();
    schedulePoll(immediate ? 0 : delay);
  }
}

node('unlock-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (unlocking) return;
  const code = unlockInput.value.trim();
  if (!code) return;
  unlockInput.value = '';
  unlocking = true;
  showProblem('unlock-error', '');
  renderStatus();
  try {
    const { status, data } = await request('/chat/api/unlock', { code });
    if (status < 200 || status >= 300 || data?.ok !== true) {
      showProblem('unlock-error', status === 401 || status === 403 ?
        '解锁码有误或已失效，请重新输入。' : '暂时无法解锁聊天，请稍后重试。');
      return;
    }
    mode = 'loading';
    schedulePoll(0);
  } catch {
    showProblem('unlock-error', '暂时无法连接聊天服务，请稍后重试。');
  } finally {
    unlocking = false;
    renderStatus();
    if (mode === 'locked') unlockInput.focus();
  }
});

function flagUncertain() {
  pending.phase = 'uncertain';
  pending.checked = false;
}

node('composer').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (sending || pending?.phase === 'submitting' || node('send').disabled) return;
  await submitText(input.value.trim(), true);
});

async function submitText(text, fromComposer) {
  pending = { phase: 'submitting' };
  stateDirty = true;
  delivery = null;
  const submittedAt = Date.now();
  feedback = '';
  sending = true;
  renderStatus();
  try {
    const { status, data } = await request('/chat/api/send', { text });
    if (status === 401 || data?.code === 'CHAT_LOCKED') {
      pending = undefined;
      showLocked('已锁定，请重新解锁聊天。');
    } else if (status >= 200 && status < 300 && data?.ok === true) {
      if (fromComposer) input.value = '';
      pending.phase = 'accepted';
      delivery = 'awaiting-log';
      if (existingBridge) turnState = 'delivered';
      if (mode === 'chat' && (!integrated || existingBridge)) {
        pageMessages.push({ id: Symbol(), role: 'user', text, at: submittedAt });
        renderTimeline();
        scrollToLatest();
      }
    } else if (definiteSendFailures.has(data?.code)) {
      pending = undefined;
      // CETVIA_RETRY_BADGE_V1：确定失败不再写底部红条，改成在气泡旁挂「!」，
      // 点击用原文本重发（像 QQ 那样）。
      if (mode === 'chat' && (!integrated || existingBridge)) {
        pageMessages.push({ id: Symbol(), role: 'user', text, at: submittedAt, failed: true });
        renderTimeline();
        scrollToLatest();
      }
      feedback = '';
      if (data.code === 'CHAT_BUSY') busy = true;
      if (bridgeUnavailable.has(data.code)) connected = false;
      if (cetviaUnavailable.has(data.code)) {
        connected = false;
        stateCode = data.code;
        stateProblem = problemFor(stateCode);
        feedback = '';
      }
    } else {
      flagUncertain();
    }
  } catch {
    flagUncertain();
  } finally {
    sending = false;
    renderStatus();
    schedulePoll(0);
    if (mode === 'chat' && document.activeElement === document.body && !matchMedia('(pointer: coarse)').matches) {
      input.focus({ preventScroll: true });
    }
  }
}

input.addEventListener('input', renderControls);
input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey &&
    !event.isComposing && event.keyCode !== 229 && !matchMedia('(pointer: coarse)').matches) {
    event.preventDefault();
    if (!sending && pending?.phase !== 'submitting' && !node('send').disabled) node('composer').requestSubmit();
  }
});

node('edit-draft').addEventListener('click', () => {
  if (pending?.phase !== 'uncertain' || !pending.checked || !connected || busy) return;
  pending = undefined;
  feedback = '发送结果仍未确认。再次发送前请先核对聊天记录。';
  renderStatus();
  input.focus();
});
for (const id of ['refresh', 'waiting-refresh']) node(id).addEventListener('click', () => schedulePoll(0));
node('latest').addEventListener('click', () => {
  scrollToLatest();
  scrollArea.focus({ preventScroll: true });
});
scrollArea.addEventListener('scroll', updateLatest, { passive: true });
function resumeChat() {
  if (document.hidden) {
    clearTimeout(pollTimer);
    clearTimeout(avatarTimer);
    pollTimer = avatarTimer = 0;
    return;
  }
  const elapsed = Date.now() - lastStateAt;
  if (!lastStateAt || stateDirty || elapsed >= RESUME_FRESH_MS) {
    schedulePoll(0);
    scheduleAvatars(0);
  } else if (!pollTimer) {
    // Keep normal incremental polling, without adding a request merely because
    // a fresh, retained page became visible again.
    schedulePoll(CONNECTED_INTERVAL);
    scheduleAvatars(AVATAR_REFRESH_INTERVAL);
  }
}
window.addEventListener('focus', resumeChat);
window.addEventListener('cetvia:chat-resume', () => {
  if (mode === 'locked') {
    mode = 'loading';
    stateDirty = true;
  }
  resumeChat();
});
window.addEventListener('cetvia:sticker-updated', () => { stateDirty = true; schedulePoll(0); });
window.addEventListener('cetvia:profile-refresh', () => { stateDirty = true; schedulePoll(0); scheduleAvatars(0); });
document.addEventListener('visibilitychange', resumeChat);
window.addEventListener('pagehide', () => { unlockInput.value = ''; clearTimeout(avatarTimer); avatarRequest?.abort(); });
renderIdentity();
void poll();
