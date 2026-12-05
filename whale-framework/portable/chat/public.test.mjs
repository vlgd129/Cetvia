import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createContext, runInContext } from 'node:vm';

const source = await readFile(new URL('public/app.js', import.meta.url), 'utf8');

test('keeps a verified tool receipt with the reply and rerenders a changed result', async () => {
  const receipt = { name: 'dy_search', label: '抖音搜索', summary: '找到 3 条' };
  const state = { connected: true, busy: false, messages: [
    { id: 'reply', role: 'assistant', text: '回复', panelScoped: true, toolReceipts: [receipt] }
  ] };
  const f = await fixture('existing-bridge', state);
  const details = () => f.element('messages').children[0].children[1].children.find(child => child.tagName === 'details');
  assert.equal(details().children[0].textContent, '抖音搜索 · 找到 3 条');
  assert.equal(details().children[1].children[0].children[0].textContent, 'dy_search');
  state.messages = [{ ...state.messages[0], toolReceipts: [{ ...receipt, summary: '需要网页验证' }] }];
  await f.refresh();
  assert.equal(details().children[0].textContent, '抖音搜索 · 需要网页验证');
});

async function fixture(chatMode, state) {
  const elements = new Map();
  const windowEvents = new Map();
  const documentEvents = new Map();
  const scheduled = [];
  const requests = [], sent = [];
  let now = Date.now();
  class ClockDate extends Date { static now() { return now; } }
  const domNode = (tagName = '') => ({
    tagName,
    dataset: {}, value: '', textContent: '', hidden: false, listeners: {}, children: [],
    scrollTop: 0, scrollHeight: 0, clientHeight: 0,
    addEventListener(event, listener) { this.listeners[event] = listener; },
    requestSubmit() { this.requestSubmitCount = (this.requestSubmitCount || 0) + 1; return this.listeners.submit?.({ preventDefault() {} }); },
    setAttribute() {}, focus() {},
    hasAttribute(name) { return Object.hasOwn(this, name); },
    removeAttribute(name) { delete this[name]; },
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
  });
  const element = id => {
    if (!elements.has(id)) elements.set(id, domNode());
    return elements.get(id);
  };
  element('message-avatar').content = { firstElementChild: { cloneNode() {
    const avatar = domNode('span');
    const fallback = domNode('span');
    fallback.className = 'message-avatar-fallback';
    fallback.textContent = 'C';
    const image = domNode('img');
    image.className = 'message-avatar-image';
    image.hidden = true;
    avatar.querySelector = selector => selector === 'img' ? image : fallback;
    avatar.append(fallback, image);
    return avatar;
  } } };
  element('messages').querySelectorAll = selector => {
    const role = /data-role="(assistant|user)"/.exec(selector)?.[1];
    return element('messages').children.map(row => row.children[0].children[1]).filter(image => image.dataset.role === role);
  };
  const document = {
    getElementById: element,
    querySelector: () => ({ dataset: { runtime: 'cetvia', page: 'chat', chatMode } }),
    createElement: domNode,
    addEventListener(name, listener) { documentEvents.set(name, listener); },
  };
  let sendResponse = { status: 200, data: { ok: true } };
  let sendCount = 0;
  const avatars = { assistant: null, user: null };
  const context = createContext({
    document, window: { addEventListener(name, listener) { windowEvents.set(name, listener); }, dispatchEvent(event) { windowEvents.get(event.type)?.(event); } },
    CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options?.detail; } },
    matchMedia: () => ({ matches: false }), Date: ClockDate,
    setTimeout: (callback, delay) => { scheduled.push({ callback, delay }); return scheduled.length; },
    clearTimeout() {}, AbortSignal, AbortController,
    fetch: async (path, params) => {
      requests.push(path);
      if (path === '/chat/api/avatars') return { ok: true, json: async () => ({ ok: true, ...avatars }) };
      if (path === '/chat/api/send') { sendCount++; sent.push(JSON.parse(params.body).text); }
      const response = path === '/chat/api/send' ? sendResponse : { status: 200, data: { ok: true, messages: [], ...state } };
      return { status: response.status, json: async () => response.data };
    },
  });
  runInContext(source, context);
  await new Promise(resolve => setImmediate(resolve));
  return {
    element,
    requests,
    sent,
    scheduled,
    advance: ms => { now += ms; },
    event: (name, hidden) => {
      if (hidden !== undefined) document.hidden = hidden;
      return (windowEvents.get(name) ?? documentEvents.get(name))?.();
    },
    sendCount: () => sendCount,
    refresh: () => runInContext('poll()', context),
    updateAvatars: values => {
      Object.assign(avatars, values);
      return runInContext('refreshAvatars()', context);
    },
    rejectSend: code => { sendResponse = { status: 403, data: { code } }; },
  };
}

test('existing bridge hides bundled setup and distinguishes delivery from reply', async () => {
  const state = { chatMode: 'existing-bridge', connected: true, busy: false, identity: 'blank', setupReady: true };
  const { element, refresh } = await fixture('existing-bridge', state);
  assert.equal(element('connection').textContent, '本机伙伴已连接');
  assert.equal(element('draft').placeholder, '发消息给伙伴…');
  assert.equal(element('identity-notice').hidden, true);
  for (const id of ['open-deepseek', 'deepseek-sign-in', 'deepseek-page', 'open-dsh', 'chat-progress']) {
    assert.equal(element(id).hidden, true, id);
  }
  const draft = element('draft');
  draft.value = '你好';
  draft.listeners.input();
  await element('composer').listeners.submit({ preventDefault() {} });
  assert.equal(draft.value, '');
  assert.equal(element('messages').children[0].children[1].children[1].textContent, '你好');
  state.delivery = 'accepted-no-reply';
  await refresh();
  assert.match(element('notice-text').textContent, /已送达，可能不回/);

  state.connected = false;
  state.error = 'CHAT_BRIDGE_OFFLINE';
  await refresh();
  assert.equal(element('connection').textContent, '本机伙伴未连接');
  assert.match(element('notice-text').textContent, /本机桥接未运行/);
});

test('verified search actions keep the composer and issue only a ticket-scoped request', async () => {
  const ticket = '70225d01-e6b5-4242-b5f8-347aa50c472e';
  const now = Date.now();
  for (const [index, tool] of [[0, 'dy_login'], [1, 'dy_search']]) {
    const state = { chatMode: 'existing-bridge', connected: true, busy: false, messages: [
      { id: 'request', panelScoped: true, role: 'user', text: '在抖音找鲸鱼视频，再发给别人', at: now - 10 },
      { id: 'reply', panelScoped: true, role: 'assistant', text: '抖音要求验证。', at: now, searchTicket: ticket },
    ] };
    const { element, sent } = await fixture('existing-bridge', state);
    element('draft').value = '尚未发送的普通草稿';
    const button = element('messages').children[1].children[1].children[2].children[index];
    await button.listeners.click();
    assert.equal(sent.length, 1);
    assert.ok(sent[0].includes(tool) && sent[0].includes(ticket));
    assert.ok(!sent[0].includes('发给别人'));
    assert.equal(element('draft').value, '尚未发送的普通草稿');
  }
});

test('repeated Enter event during a send creates one submit and one request', async () => {
  const { element, sendCount } = await fixture('existing-bridge', { connected: true, busy: false });
  const draft = element('draft');
  draft.value = '只发一次';
  draft.listeners.input();
  const enter = { key: 'Enter', keyCode: 13, shiftKey: false, ctrlKey: false, metaKey: false,
    altKey: false, isComposing: false, preventDefault() { this.prevented = true; } };
  draft.listeners.keydown(enter);
  draft.listeners.keydown(enter);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(element('composer').requestSubmitCount, 1);
  assert.equal(sendCount(), 1);
  assert.equal(element('messages').children.filter(row => row.children[1].children[1].textContent === '只发一次').length, 1);
});

test('optimistic panel echo is reconciled with its scoped log row instead of shown twice', async () => {
  const state = { connected: true, busy: false };
  const { element, refresh } = await fixture('existing-bridge', state);
  const draft = element('draft');
  draft.value = '同一条面板消息';
  draft.listeners.input();
  await element('composer').listeners.submit({ preventDefault() {} });
  assert.equal(element('messages').children.length, 1);
  state.messages = [{ id: 'panel-user-1', role: 'user', text: '同一条面板消息', at: Date.now(), panelScoped: true }];
  await refresh();
  assert.equal(element('messages').children.length, 1);
  assert.equal(element('messages').children[0].children[1].children[1].textContent, '同一条面板消息');
});

test('unscoped chat rows are hidden and the page explains why', async () => {
  const state = { connected: true, busy: false, historyUnscoped: true, messages: [
    { id: 'qq-1', role: 'user', text: 'QQ 私聊' },
    { id: 'qq-2', role: 'assistant', text: 'QQ 回复' },
    { id: 'panel-1', role: 'assistant', text: '控制台回复', panelScoped: true },
  ] };
  const { element } = await fixture('existing-bridge', state);
  const rows = element('messages').children;
  assert.deepEqual(rows.map(row => row.children[1].children[1].textContent), ['控制台回复']);
  assert.match(element('notice-text').textContent, /来源不明的 QQ 消息已隐藏/);
});

test('cursor updates append new rows and unchanged deltas preserve draft, DOM and scroll', async () => {
  const state = { connected: true, busy: false, cursor: 'a'.repeat(64), reset: true, messages: [
    { id: 'panel-1', role: 'assistant', text: '已有回复', at: Date.now(), panelScoped: true },
  ] };
  const f = await fixture('existing-bridge', state);
  const rows = f.element('messages').children;
  const firstRow = rows[0];
  const scroll = f.element('scroll-area');
  scroll.scrollTop = 128;
  scroll.scrollHeight = 1000;
  scroll.clientHeight = 300;
  f.element('draft').value = '没发出的草稿';
  state.reset = false;
  state.messages = [];
  await f.refresh();
  assert.equal(f.requests.at(-1), '/chat/api/state?cursor=' + 'a'.repeat(64));
  assert.equal(f.element('messages').children, rows);
  assert.equal(scroll.scrollTop, 128);
  assert.equal(f.element('draft').value, '没发出的草稿');
  state.cursor = 'b'.repeat(64);
  state.messages = [{ id: 'panel-2', role: 'assistant', text: '仅新增行', at: Date.now() + 1, panelScoped: true }];
  await f.refresh();
  assert.deepEqual(f.element('messages').children.map(row => row.children[1].children[1].textContent), ['已有回复', '仅新增行']);
  assert.equal(f.element('messages').children[0], firstRow);
  assert.equal(scroll.scrollTop, 128);
  state.reset = true;
  state.cursor = 'c'.repeat(64);
  state.messages = [{ id: 'replacement', role: 'assistant', text: '明确重置', at: Date.now(), panelScoped: true }];
  await f.refresh();
  assert.deepEqual(f.element('messages').children.map(row => row.children[1].children[1].textContent), ['明确重置']);
});

test('ten fresh page resumes add zero requests or refresh schedules and keep scroll and draft', async () => {
  const state = { connected: true, busy: false, cursor: 'a'.repeat(64), reset: true, messages: [
    { id: 'panel-1', role: 'assistant', text: '保留内容', at: Date.now(), panelScoped: true },
  ] };
  const f = await fixture('existing-bridge', state);
  const originalRequests = f.requests.length;
  const originalSchedules = f.scheduled.length;
  const rows = f.element('messages').children;
  f.element('draft').value = '保留草稿';
  f.element('scroll-area').scrollTop = 234;
  for (let index = 0; index < 10; index++) {
    f.event('focus');
    f.event('cetvia:chat-resume');
    assert.equal(f.element('scroll-area').scrollTop, 234);
    assert.equal(f.element('draft').value, '保留草稿');
    assert.equal(f.element('messages').children, rows);
  }
  assert.equal(f.requests.length, originalRequests);
  assert.equal(f.scheduled.length, originalSchedules);
  f.advance(60_000);
  f.event('cetvia:chat-resume');
  assert.deepEqual(f.scheduled.slice(originalSchedules).map(item => item.delay), [0, 0]);
});

test('delivery stays quiet and thinking/disconnection remain visible across retained-page resumes', async () => {
  const state = { connected: true, busy: false, turnState: 'delivered', messages: [] };
  const f = await fixture('existing-bridge', state);
  for (const [turnState, label] of [['delivered', ''], ['thinking', '伙伴正在说…'], ['channel_down', '通道断了·正在重连']]) {
    state.turnState = turnState;
    state.connected = turnState !== 'channel_down';
    await f.refresh();
    const requests = f.requests.length;
    f.element('draft').value = '保留三态草稿';
    f.element('scroll-area').scrollTop = 137;
    for (let cycle = 0; cycle < 10; cycle++) {
      f.event('focus'); f.event('cetvia:chat-resume');
      assert.equal(f.element('turn-status').textContent, label);
      assert.equal(f.element('turn-status').hidden, turnState === 'delivered');
      assert.equal(f.element('turn-status').dataset.state, turnState);
      assert.equal(f.element('draft').value, '保留三态草稿');
      assert.equal(f.element('scroll-area').scrollTop, 137);
    }
    assert.equal(f.requests.length, requests);
  }
});

test('rejected bridge authentication keeps the draft and does not ask to unlock Cetvia', async () => {
  const state = { chatMode: 'existing-bridge', connected: true, busy: false };
  const { element, rejectSend } = await fixture('existing-bridge', state);
  const draft = element('draft');
  draft.value = '你好';
  draft.listeners.input();
  rejectSend('CHAT_BRIDGE_AUTH_FAILED');
  await element('composer').listeners.submit({ preventDefault() {} });
  assert.equal(draft.value, '你好');
  assert.equal(element('locked').hidden, true);
  assert.equal(element('send').disabled, true);
  assert.match(element('notice-text').textContent, /正在等待桥接连接恢复/);
  const retry = element('messages').children[0].children[1].children.find(node => node.className === 'message-retry');
  assert.equal(retry.title, '没送出去，点这里重发');
});

test('bundled DSH retains its sign-in and blank identity UI', async () => {
  const state = { chatMode: 'bundled-dsh', connected: false, error: 'CHAT_SIGN_IN_REQUIRED', setupReady: true, identity: 'blank' };
  const { element } = await fixture('bundled-dsh', state);
  assert.equal(element('connection').textContent, '等待登录');
  assert.equal(element('open-deepseek').hidden, false);
  assert.equal(element('deepseek-sign-in').hidden, false);
  assert.equal(element('identity-notice').hidden, false);
});

test('existing message avatars update without rebuilding messages and fail back to initials', async () => {
  const state = { chatMode: 'existing-bridge', connected: true, busy: false, messages: [
    { id: 'a', role: 'assistant', text: '你好', panelScoped: true }, { id: 'b', role: 'user', text: '收到', panelScoped: true },
  ] };
  const { element, updateAvatars } = await fixture('existing-bridge', state);
  const rows = element('messages').children;
  const [assistant, user] = rows.map(row => row.children[0]);
  const [assistantImg, userImg] = [assistant.children[1], user.children[1]];
  assert.equal(assistant.children[0].textContent, 'C');
  assert.equal(user.children[0].textContent, '我');
  const defaultVersion = 'a'.repeat(64);
  const customVersion = 'b'.repeat(64);
  await updateAvatars({ assistant: defaultVersion });
  assert.equal(assistantImg.src, '/chat/api/avatars/assistant/' + defaultVersion + '.png');
  assistantImg.listeners.load();
  assert.equal(assistantImg.hidden, false);
  assert.equal(userImg.src, undefined);
  await updateAvatars({ assistant: customVersion, user: defaultVersion });
  assert.equal(rows, element('messages').children);
  assert.equal(assistantImg.src, '/chat/api/avatars/assistant/' + customVersion + '.png');
  assistantImg.listeners.error();
  assert.equal(assistantImg.hidden, true);
  assert.equal(userImg.src, '/chat/api/avatars/user/' + defaultVersion + '.png');
  await updateAvatars({ assistant: 'https://outside.invalid/example.png', user: null });
  assert.equal(assistantImg.src, undefined);
  assert.equal(userImg.src, undefined);
});

test('profile changes update labels, author and failure copy while preserving draft and scroll', async () => {
  const state = { chatMode: 'existing-bridge', connected: true, busy: false, turnState: 'thinking',
    profile: { name: '海风', subtitle: '海边的伙伴', birthday: '06-12' }, messages: [
      { id: 'panel-profile', role: 'assistant', text: '保留这条消息', panelScoped: true },
    ] };
  const f = await fixture('existing-bridge', state);
  assert.equal(f.element('connection').textContent, '本机海风已连接');
  assert.equal(f.element('draft').placeholder, '发消息给海风…');
  assert.equal(f.element('turn-status').textContent, '海风正在说…');
  assert.equal(f.element('messages').children[0].children[1].children[0].children[0].textContent, '海风');
  assert.equal(f.element('messages').children[0].children[0].children[1].alt, '海风的头像');
  f.element('draft').value = '个性化后还在的草稿';
  f.element('scroll-area').scrollHeight = 2000;
  f.element('scroll-area').clientHeight = 500;
  f.element('scroll-area').scrollTop = 137;
  state.profile = { name: '  ', birthday: '' };
  await f.refresh();
  assert.equal(f.element('connection').textContent, '本机伙伴已连接');
  assert.equal(f.element('draft').placeholder, '发消息给伙伴…');
  assert.equal(f.element('messages').children[0].children[1].children[0].children[0].textContent, '伙伴');
  assert.equal(f.element('draft').value, '个性化后还在的草稿');
  assert.equal(f.element('scroll-area').scrollTop, 137);
  state.connected = false;
  state.error = 'CHAT_DSH_OFFLINE';
  await f.refresh();
  assert.match(f.element('notice-text').textContent, /伙伴的 DSH/);
  state.profile = { name: '<海风>', birthday: '06-12' };
  await f.refresh();
  assert.equal(f.element('messages').children[0].children[1].children[0].children[0].textContent, '<海风>');
  assert.match(f.element('notice-text').textContent, /<海风>的 DSH/);
});
