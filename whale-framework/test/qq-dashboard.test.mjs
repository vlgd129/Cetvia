import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import { runInNewContext } from 'node:vm';

const assets = new URL('../src/gateway/public/', import.meta.url);
const [html, app] = await Promise.all([
  readFile(new URL('index.html', assets), 'utf8'),
  readFile(new URL('app.js', assets), 'utf8'),
]);

class Element extends EventTarget {
  textContent = '';
  value = '';
  hidden = false;
  dataset = {};
  children = [];
  attributes = {};

  focus() {}
  setAttribute(key, value) { this.attributes[key] = value; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
}

const credential = 'fixture-management-token';
const response = data => new Response(JSON.stringify({ status: 'ok', retcode: 0, data }));

function dashboard() {
  const ids = new Map(Array.from(html.matchAll(/\bid="([^"]+)"/g), ([, id]) => [id, new Element()]));
  const document = new EventTarget();
  const endpointData = {
    '/healthz': { upstreamConnected: true, upstreamVerified: true },
    '/get_status': { online: true, good: true },
    '/get_version_info': { app_name: 'Fixture Gateway', app_version: '2.3.0', protocol_version: 'v11' },
    '/api/qq/profile': { accountId: '9000', nickname: '小鲸' },
    '/api/qq/friends': [{ userId: '1001', nickname: '好友一' }],
    '/api/qq/groups': [{ groupId: '2001', name: '测试群', memberCount: 3 }],
  };
  const timers = new Map();
  const requests = [];
  const tabs = ['friends', 'groups'].map(directory => Object.assign(new Element(), { dataset: { directory } }));
  const find = id => {
    assert.ok(ids.has(id), 'Dashboard markup must contain #' + id);
    return ids.get(id);
  };
  Object.assign(document, {
    hidden: false,
    getElementById: find,
    querySelectorAll: () => tabs,
    createElement: () => new Element(),
  });
  const window = new EventTarget();

  runInNewContext(app, {
    document, window, AbortController, AbortSignal, Intl,
    setTimeout(callback, delay) {
      const handle = Symbol();
      timers.set(handle, { callback, delay });
      return handle;
    },
    clearTimeout: handle => timers.delete(handle),
    async fetch(route, options) {
      requests.push(route);
      assert.equal(options.headers.Authorization, 'Bearer ' + credential);
      assert.equal(options.credentials, 'omit');
      assert.equal(options.redirect, 'error');
      const data = endpointData[route];
      assert.notEqual(data, undefined, 'Unexpected endpoint ' + route);
      if (data instanceof Error) throw data;
      return data instanceof Response ? data : response(data);
    },
  });

  return {
    find, document, endpointData, requests, timers, tabs, window,
    async login() {
      find('token').value = credential;
      find('login-form').dispatchEvent(new Event('submit', { cancelable: true }));
      await setImmediate();
    },
    async runAutoCheck() {
      assert.equal(timers.size, 1);
      const [[handle, { callback, delay }]] = timers;
      assert.equal(delay, 30_000);
      timers.delete(handle);
      callback();
      await setImmediate();
    },
  };
}

test('management view separates sending configuration, identity, and connectivity while checking health without reloading contacts', async () => {
  const ui = dashboard();
  const { find, document, endpointData, requests, timers, tabs } = ui;
  await ui.login();
  assert.equal(find('token').value, '');
  assert.equal(find('local-status').textContent, '本机网关可访问');
  assert.equal(find('upstream-value').textContent, '已连接');
  assert.equal(find('application-value').textContent, 'Fixture Gateway');
  assert.equal(find('application-detail').textContent, '2.3.0 · OneBot v11');
  assert.equal(find('verified-value').textContent, '已核验');
  assert.equal(find('sending-value').textContent, '未配置');
  assert.equal(find('friend-count').textContent, '1');

  tabs[1].dispatchEvent(new Event('click'));
  find('filter').value = '2001';
  find('filter').dispatchEvent(new Event('input'));
  assert.equal(find('directory-list').children.length, 1);
  requests.length = 0;
  endpointData['/healthz'].sendingConfigured = true;
  await ui.runAutoCheck();

  assert.deepEqual(requests, ['/healthz', '/get_status', '/api/qq/profile', '/get_version_info']);
  assert.equal(find('filter').value, '2001');
  assert.equal(find('directory-list').children.length, 1);
  assert.equal(find('sending-value').textContent, '已配置');
  assert.match(find('sending-detail').textContent, /发送账本/);
  assert.equal(find('group-count').textContent, '1');

  requests.length = 0;
  document.hidden = true;
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(timers.size, 0);
  assert.equal(find('auto-status').textContent, '自动检查已暂停');
  assert.equal(requests.length, 0);

  document.hidden = false;
  document.dispatchEvent(new Event('visibilitychange'));
  await setImmediate();
  assert.equal(requests[0], '/healthz');
  assert.equal(timers.size, 1);
});

test('management view drops contact details on an account mismatch and locks on a revoked token', async () => {
  const ui = dashboard();
  const { find, endpointData, requests, timers } = ui;
  await ui.login();
  requests.length = 0;
  endpointData['/healthz'] = {
    upstreamConnected: false, upstreamVerified: false,
    integrations: { verification: { status: 'account-mismatch', diagnostic: 'private detail' } },
  };
  await ui.runAutoCheck();
  assert.deepEqual(requests, ['/healthz']);
  assert.equal(find('local-status').textContent, '本机网关可访问');
  assert.equal(find('upstream-value').textContent, '未连接');
  assert.equal(find('verified-value').textContent, '核验失败');
  assert.doesNotMatch(find('dashboard-error').textContent, /private detail/);
  assert.equal(find('account-id').textContent, '');
  assert.equal(find('directory-list').children.length, 0);

  endpointData['/healthz'] = new Response(null, { status: 401 });
  await ui.runAutoCheck();
  assert.equal(find('dashboard').hidden, true);
  assert.match(find('login-error').textContent, /重新验证/);
  assert.equal(timers.size, 0);
});

test('an identity change during a directory refresh clears all account details', async () => {
  const ui = dashboard();
  const { find, endpointData } = ui;
  await ui.login();
  endpointData['/api/qq/groups'] = new Response(JSON.stringify({
    status: 'failed', retcode: 502, message: 'ACCOUNT_MISMATCH',
  }), { status: 502 });
  find('refresh').dispatchEvent(new Event('click'));
  await setImmediate();

  assert.equal(find('local-status').textContent, '本机网关可访问');
  assert.equal(find('verified-value').textContent, '核验失败');
  assert.equal(find('account-id').textContent, '');
  assert.equal(find('friend-count').textContent, '');
  assert.equal(find('directory-list').children.length, 0);
});

test('operations panel displays only known states and safe health counters', async () => {
  const ui = dashboard();
  const { find, endpointData, requests } = ui;
  await ui.login();
  assert.equal(find('operations-status').textContent, '诊断数据暂不可用');
  assert.equal(find('operations-list').children[1].children[1].textContent, '未配置');
  endpointData['/healthz'].integrations = {
    verification: { status: 'retrying', bufferedEvents: 2, counts: { retries: 4, droppedEvents: 0 } },
    reverseWebSocket: { connected: false, attempts: 3, opened: 1, lastCode: 'TARGET_UNAVAILABLE', targetUrl: 'private-url' },
    httpEventReport: { closed: false, inFlight: true, queued: 1, reported: 6, unknown: 2, droppedBackpressure: 0 },
    inbox: { status: 'failed', code: 'private-code', counts: { inserted: 2000, duplicate: -1, conflict: 0, gaps: 1 } },
  };
  requests.length = 0;
  await ui.runAutoCheck();
  assert.deepEqual(requests, ['/healthz', '/get_status', '/api/qq/profile', '/get_version_info']);
  assert.equal(find('operations-status').textContent, '有异常待查看');
  const rows = find('operations-list').children.map(row => row.children.map(cell => cell.textContent));
  assert.deepEqual(rows, [
    ['账号核验', '正在重试', '待核验事件 2 · 重试 4 · 丢弃 0'],
    ['反向 WebSocket', '未连接', '连接尝试 3 · 连接成功 1 · 接收端不可用'],
    ['HTTP 事件上报', '正在上报', '排队 1 · 成功 6 · 结果未确认 2 · 拥塞丢弃 0'],
    ['收件箱记录', '记录失败', '写入 2,000 · 冲突 0 · 覆盖标记 1'],
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /private-code|private-url/);
  find('lock').dispatchEvent(new Event('click'));
  assert.equal(find('operations').hidden, true);
  assert.equal(find('operations-list').children.length, 0);
});
