const byId = (id) => document.getElementById(id);
const composer = byId('composer');
const input = byId('message');
const sendButton = byId('send');
const scrollArea = byId('chat-scroll');
const messageList = byId('messages');
const jumpButton = byId('jump');
const newChatButton = byId('new-chat');
const refreshButton = byId('refresh-state');
const clearDialog = byId('clear-dialog');
const promptButtons = [...document.querySelectorAll('[data-prompt]')];
const personaLabels = document.querySelectorAll('[data-persona]');
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' });
const numberFormat = new Intl.NumberFormat('zh-CN');

let personaName = '小鲸';
let model = null;
let history = [];
let memoryCount = null;
let snapshotDate = '';
let loading = false;
let action = '';
let connectionError = '';
let actionError = '';
let saveUncertain = false;

function setText(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function renderControls() {
  input.disabled = loading && model === null && action === '';
  input.readOnly = action !== '';
  sendButton.disabled = loading || action !== '' || input.value.trim() === '';
  newChatButton.disabled = loading || action !== '' || history.length === 0;
  refreshButton.disabled = loading || action !== '';
  for (const button of promptButtons) button.disabled = input.disabled || input.readOnly;
}

function renderStatus() {
  const connection = byId('connection');
  let status = 'checking';
  let connectionLabel = '正在连接';
  if (!loading) {
    status = model?.ready && !connectionError ? 'ready' : 'offline';
    connectionLabel = connectionError ? '服务未连接' : model?.ready ? '模型已连接' : '模型待连接';
  }
  connection.dataset.status = status;
  setText(byId('connection-label'), connectionLabel);
  setText(byId('model-name'), model?.name || (loading ? '读取中' : '未连接'));
  setText(byId('memory-count'), memoryCount === null ? (loading ? '读取中' : '未知') : numberFormat.format(memoryCount) + ' 条');
  setText(byId('snapshot-date'), snapshotDate);
  byId('snapshot-date').hidden = snapshotDate === '';

  let saveLabel = history.length > 0 ? '已自动保存' : '尚无聊天记录';
  if (action === 'send') saveLabel = '回复完成后保存';
  if (action === 'clear') saveLabel = '正在开始新对话';
  if (loading && model === null && action === '') saveLabel = '正在读取记录';
  if (saveUncertain || (connectionError && model === null)) saveLabel = '保存状态待确认';
  setText(byId('save-state'), saveLabel);

  const canReconnect = !model?.ready || connectionError !== '';
  const modelHint = !loading && !model?.ready ? model?.message || '对话模型暂时不可用。' : '';
  const noticeText = actionError || connectionError || modelHint;
  setText(byId('notice-text'), noticeText);
  byId('notice').hidden = noticeText === '';
  refreshButton.hidden = !canReconnect;
  renderControls();
}

function nearBottom() {
  return scrollArea.scrollHeight - scrollArea.scrollTop - scrollArea.clientHeight < 96;
}

function updateJump() {
  jumpButton.hidden = messageList.childElementCount === 0 || nearBottom();
}

function scrollToEnd() {
  scrollArea.scrollTop = scrollArea.scrollHeight;
  updateJump();
}

function makeMessage(message, pending = false) {
  const own = message.role === 'user';
  const item = document.createElement('li');
  item.className = own ? 'message message-user' : 'message message-assistant';

  if (!own) {
    const avatar = document.createElement('img');
    avatar.className = 'message-avatar';
    avatar.src = '/icon.png';
    avatar.alt = '';
    avatar.width = 36;
    avatar.height = 36;
    avatar.loading = 'lazy';
    item.append(avatar);
  }

  const stack = document.createElement('div');
  stack.className = 'message-stack';
  const byline = document.createElement('div');
  byline.className = 'message-byline';
  const name = document.createElement('b');
  name.textContent = own ? '我' : personaName;
  byline.append(name);

  if (message.createdAt) {
    const date = new Date(message.createdAt);
    if (Number.isFinite(date.getTime())) {
      const time = document.createElement('time');
      time.dateTime = date.toISOString();
      const day = date.toDateString() === new Date().toDateString() ? '' : dateFormat.format(date) + ' ';
      time.textContent = day + timeFormat.format(date);
      byline.append(time);
    }
  }

  const content = document.createElement('p');
  content.className = 'message-content';
  content.textContent = pending ? personaName + '正在回复…' : message.content;
  if (pending) content.classList.add('is-typing');
  stack.append(byline, content);
  item.append(stack);
  return { item, content };
}

function renderHistory({ follow = nearBottom() } = {}) {
  const previousTop = scrollArea.scrollTop;
  messageList.replaceChildren(...history.map((message) => makeMessage(message).item));
  byId('welcome').hidden = history.length > 0;
  if (follow) scrollToEnd();
  else scrollArea.scrollTop = previousTop;
  updateJump();
}

async function readJson(response) {
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(typeof result?.message === 'string' ? result.message : '请求未完成，请重试。');
  }
  if (!result || typeof result !== 'object') throw new Error('服务返回了无法读取的数据。');
  return result;
}

function getMessages(result) {
  if (!Array.isArray(result.messages)) throw new Error('服务返回了无法读取的聊天记录。');
  return result.messages;
}

function applyState(data, follow) {
  const nextHistory = getMessages(data);
  personaName = data.personaName || '小鲸';
  model = data.model || { ready: false };
  memoryCount = Number.isSafeInteger(data.memoryCount) ? data.memoryCount : null;
  snapshotDate = typeof data.snapshotDate === 'string' ? data.snapshotDate : '';
  history = nextHistory;
  saveUncertain = false;
  for (const label of personaLabels) setText(label, personaName);
  document.title = personaName + ' · 本地聊天';
  input.placeholder = '发消息给' + personaName + '…';
  renderHistory({ follow });
}

async function refreshState({ follow = nearBottom() } = {}) {
  loading = true;
  renderStatus();
  try {
    const response = await fetch('/api/state', { cache: 'no-store' });
    applyState(await readJson(response), follow);
    connectionError = '';
    return true;
  } catch (error) {
    connectionError = error instanceof TypeError ? '暂时连不上本地聊天服务，请重试。' : error.message;
    if (history.length === 0) renderHistory({ follow });
    return false;
  } finally {
    loading = false;
    renderStatus();
  }
}

function postJson(url, payload) {
  return fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function readChatEvents(response, onDelta) {
  if (!response.ok) await readJson(response);
  if (!response.body) throw new Error('回复连接中断，请重试。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let remaining = '';

  function acceptLine(line) {
    if (line.trim() === '') return null;
    let event;
    try {
      event = JSON.parse(line);
    } catch {
      throw new Error('收到的回复不完整，请重试。');
    }
    if (event?.type === 'delta' && typeof event.text === 'string') onDelta(event.text);
    if (event?.type === 'error') throw new Error(event.message || '回复未完成，请重试。');
    return event?.type === 'done' ? getMessages(event) : null;
  }

  try {
    while (true) {
      const { value, done } = await reader.read();
      remaining += decoder.decode(value, { stream: !done });
      const lines = remaining.split('\n');
      remaining = lines.pop();
      for (const line of lines) {
        const complete = acceptLine(line);
        if (complete) return complete;
      }
      if (done) {
        const complete = acceptLine(remaining);
        if (complete) return complete;
        throw new Error('回复连接中断，请重试。');
      }
    }
  } finally {
    reader.releaseLock();
  }
}

composer.addEventListener('submit', async (event) => {
  event.preventDefault();
  const message = input.value.trim();
  if (!message || loading || action) return;

  const priorIds = new Set(history.map(({ id }) => id));
  action = 'send';
  actionError = '';
  input.value = '';
  renderStatus();
  const now = new Date().toISOString();
  const own = makeMessage({ role: 'user', content: message, createdAt: now });
  const reply = makeMessage({ role: 'assistant' }, true);
  byId('welcome').hidden = true;
  messageList.append(own.item, reply.item);
  scrollToEnd();
  setText(byId('announce'), personaName + '正在回复');

  let fullText = '';
  let frame = 0;
  function updateReply(part) {
    if (!part) return;
    fullText += part;
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const follow = nearBottom();
      reply.content.classList.remove('is-typing');
      reply.content.classList.add('is-streaming');
      reply.content.textContent = fullText;
      if (follow) scrollToEnd();
      else updateJump();
    });
  }

  try {
    const response = await postJson('/api/chat', { message });
    history = await readChatEvents(response, updateReply);
    saveUncertain = false;
    renderHistory();
    if (!model?.ready || connectionError) await refreshState();
    setText(byId('announce'), personaName + '回复完毕，已保存');
  } catch (error) {
    cancelAnimationFrame(frame);
    const synchronized = await refreshState();
    const saved = synchronized && history.some((item) => (
      item.role === 'user' && item.content === message && !priorIds.has(item.id)
    ));
    if (saved) {
      setText(byId('announce'), '聊天记录已恢复');
    } else {
      input.value = message;
      saveUncertain = !synchronized;
      if (!synchronized) {
        actionError = '暂时无法确认消息是否已保存。已恢复输入，请重新连接后查看记录。';
        renderHistory();
      } else {
        actionError = error instanceof TypeError ? '回复连接中断，请重试。' : error.message;
      }
      setText(byId('announce'), '已恢复刚才的输入');
    }
  } finally {
    cancelAnimationFrame(frame);
    action = '';
    renderStatus();
  }
});

newChatButton.addEventListener('click', () => {
  clearDialog.returnValue = '';
  clearDialog.showModal();
});

clearDialog.addEventListener('close', async () => {
  if (clearDialog.returnValue !== 'clear' || action) return;
  action = 'clear';
  actionError = '';
  renderStatus();
  try {
    history = getMessages(await readJson(await postJson('/api/clear', {})));
    saveUncertain = false;
    renderHistory({ follow: true });
    setText(byId('announce'), '已开启新对话');
  } catch (error) {
    actionError = error instanceof TypeError ? '新对话请求中断，请重新连接后查看记录。' : error.message;
    if (error instanceof TypeError) saveUncertain = !(await refreshState());
  } finally {
    action = '';
    renderStatus();
    input.focus({ preventScroll: true });
  }
});

refreshButton.addEventListener('click', () => {
  actionError = '';
  void refreshState();
});

for (const button of promptButtons) {
  button.addEventListener('click', () => {
    input.value = input.value.trim() ? input.value.trimEnd() + '\n' + button.dataset.prompt : button.dataset.prompt;
    input.value = input.value.slice(0, input.maxLength);
    input.focus();
    input.selectionStart = input.value.length;
    renderControls();
  });
}

input.addEventListener('input', renderControls);
input.addEventListener('keydown', (event) => {
  if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey
    && !event.isComposing && event.keyCode !== 229 && !matchMedia('(pointer: coarse)').matches) {
    event.preventDefault();
    if (!sendButton.disabled) composer.requestSubmit();
  }
});

scrollArea.addEventListener('scroll', updateJump, { passive: true });
jumpButton.addEventListener('click', () => {
  scrollToEnd();
  scrollArea.focus({ preventScroll: true });
});

void refreshState({ follow: true });
