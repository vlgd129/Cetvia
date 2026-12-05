import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { writeFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import { z } from '../cetviabridge/abilities/node_modules/zod/index.js';
import { captureProviderTools } from '../cetviabridge/abilities/native-tools.mjs';

test('Douyin reads in background tabs and only shows a verification window on an explicit login request', async t => {
  const local = await fs.mkdtemp(path.join(os.tmpdir(), 'douyin-search-'));
  t.after(() => fs.rm(local, { recursive: true, force: true }));
  const port = 43221;
  const visiblePort = 43222;
  await fs.writeFile(path.join(local, 'cdp-port.txt'), String(port));
  const pages = new Map();
  const created = [];
  const activated = [];
  let state = 'validate';
  const video = '1234567890123456';
  const keyword = '海 洋 & 光';
  const search = 'https://www.douyin.com/search/' + encodeURIComponent(keyword) + '?type=video';
  function documentFixture(url) {
    if (url.pathname.startsWith('/video/')) {
      const player = { readyState: 2, videoWidth: 640, duration: 0 };
      return { title: '海中的光 - 抖音', body: { innerText: '海中的光' },
        querySelector: selector => selector === 'video' ? player : null };
    }
    const card = {
      id: 'waterfall_item_' + video, getClientRects: () => [{}],
      closest: selector => selector.includes('aside') ? null : card,
      getAttribute: () => null, matches: () => false, querySelector: () => null, innerText: '海中的光',
    };
    const root = { innerText: state === 'empty' ? '暂无搜索结果' : '',
      querySelectorAll: selector => state === 'results' && selector.includes('waterfall_item_') ? [card] : [] };
    return { title: state === 'validate' ? '验证码中间页' : '抖音视频搜索',
      body: root, querySelectorAll: () => [], querySelector: () => root };
  }
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.ok([port, visiblePort].includes(Number(url.port)));
    const ws = 'ws://127.0.0.1:' + url.port + '/devtools/';
    if (url.pathname === '/json/version') return Response.json({
      Browser: 'Edg/149', 'User-Agent': Number(url.port) === port ? 'HeadlessChrome/149' : 'Chrome/149',
      webSocketDebuggerUrl: ws + 'browser/test' });
    if (url.pathname === '/json/list') return Response.json([...pages.values()].filter(p => p.webSocketDebuggerUrl.startsWith(ws)));
    if (url.pathname.startsWith('/json/activate/')) {
      assert.equal(Number(url.port), visiblePort);
      const tab = pages.get(url.pathname.split('/').pop());
      assert.ok(tab);
      activated.push(tab.url);
      return Response.json({});
    }
    if (url.pathname.startsWith('/json/close/')) {
      assert.equal(pages.delete(url.pathname.split('/').pop()), true);
      return Response.json({});
    }
    throw Error('Unexpected browser route: ' + url.pathname);
  });
  const originalSocket = globalThis.WebSocket;
  t.after(() => { globalThis.WebSocket = originalSocket; });
  globalThis.WebSocket = class extends EventTarget {
    readyState = 1;
    constructor(address) {
      super();
      this.address = new URL(address);
      queueMicrotask(() => this.dispatchEvent(new Event('open')));
    }
    close() { this.dispatchEvent(new Event('close')); }
    async send(payload) {
      const { id, method, params } = JSON.parse(payload);
      let result = {};
      if (method === 'Target.createTarget') {
        assert.equal(this.address.pathname, '/devtools/browser/test');
        assert.equal(params.background, true);
        assert.notEqual(params.newWindow, true);
        const targetId = 'page-' + (created.length + 1);
        const tab = { id: targetId, type: 'page', url: params.url,
          webSocketDebuggerUrl: this.address.origin + '/devtools/page/' + targetId };
        created.push({ port: Number(this.address.port), url: params.url });
        pages.set(targetId, tab);
        result = { targetId };
      } else if (method === 'Runtime.evaluate') {
        const tab = pages.get(this.address.pathname.split('/').pop());
        assert.ok(tab);
        const location = new URL(tab.url);
        result = { result: { value: await vm.runInNewContext(params.expression,
          { location, document: documentFixture(location) }) } };
      } else assert.equal(method, 'Page.captureScreenshot');
      this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ id, result }) }));
    }
  };
  let launched = 0;
  const tools = captureProviderTools(local, z, { localOwner: 'test-owner', profile: local, launchVisibleDouyin(directory) {
    launched++;
    assert.equal(directory, path.join(local, 'cetvia-visible'));
    writeFileSync(path.join(directory, 'DevToolsActivePort'), visiblePort + '\n/devtools/browser/test\n');
    return Object.assign(new EventEmitter(), { unref() {} });
  } });
  const input = { key: 'test-session', token: 'test-owner', query: keyword };
  const searchTool = tools.get('dy_search').handler;
  const blocked = await searchTool(input);
  assert.equal(blocked.isError, true);
  assert.match(blocked.content[0].text, /验证/);
  assert.deepEqual(activated, []);
  assert.equal(launched, 0);
  assert.deepEqual(created, [{ port, url: search }]);
  assert.equal(pages.size, 1);
  const ticket = blocked._meta.cetviaSearchVerification;
  assert.match(ticket, /^[a-f0-9-]{36}$/);
  const receipt = await fs.readFile(path.join(local, 'abilities', 'bundled-dsh-search.json'), 'utf8');
  assert.equal(JSON.parse(receipt).length, keyword.length);
  assert.ok(!receipt.includes(keyword));
  const foreign = await tools.get('dy_login').handler({ ...input, key: 'other-session', searchTicket: ticket });
  assert.equal(foreign.isError, true);
  assert.equal(launched, 0);
  assert.equal(await fs.readFile(path.join(local, 'cdp-port.txt'), 'utf8'), String(port));
  const quietDir = path.join(local, 'desktop', 'temp');
  await fs.mkdir(quietDir, { recursive: true });
  const quietMarker = path.join(quietDir, 'fullscreen-quiet.active');
  await fs.writeFile(quietMarker, '');
  const quietLogin = await tools.get('dy_login').handler({ ...input, searchTicket: ticket });
  assert.equal(quietLogin.isError, true);
  assert.match(quietLogin.content[0].text, /全屏/);
  assert.equal(launched, 0);
  assert.deepEqual(activated, []);
  await fs.unlink(quietMarker);
  assert.equal((await tools.get('dy_login').handler({ ...input, searchTicket: ticket })).isError, undefined);
  assert.equal(launched, 1);
  assert.deepEqual(activated, [search]);
  assert.deepEqual(created, [{ port, url: search }, { port: visiblePort, url: search }]);
  const presented = [...pages.values()].find(tab => tab.webSocketDebuggerUrl.startsWith('ws://127.0.0.1:' + visiblePort + '/'));
  assert.ok(presented);
  state = 'results';
  const results = await searchTool({ key: input.key, token: input.token, searchTicket: ticket });
  assert.ifError(results.isError);
  assert.ok(results.content[0].text.includes('https://www.douyin.com/video/' + video));
  assert.match(results.content[0].text, /海中的光[\s\S]*列表编号 [a-f\d-]{36}/);
  assert.equal(created.length, 2);
  assert.deepEqual([...pages.values()], [presented]);
  assert.deepEqual(activated, [search]);
  assert.equal((await searchTool({ ...input, searchTicket: ticket })).isError, true);
  assert.deepEqual(JSON.parse(await fs.readFile(path.join(local, 'abilities', 'bundled-dsh-search.json'))), {});
  const watched = await tools.get('dy_next').handler(input);
  assert.ifError(watched.isError);
  assert.ok(watched.content[0].text.includes('https://www.douyin.com/video/' + video));
  assert.deepEqual(created.at(-1), { port: visiblePort, url: 'https://www.douyin.com/video/' + video });
  assert.deepEqual([...pages.values()], [presented]);
  assert.deepEqual(activated, [search]);
  state = 'empty';
  const empty = await tools.get('dy_feed').handler(input);
  assert.ifError(empty.isError);
  assert.match(empty.content[0].text, /没有找到/);
  assert.deepEqual(created.at(-1), { port: visiblePort, url: search });
  assert.equal(created.length, 4);
  assert.deepEqual([...pages.values()], [presented]);
  assert.equal(launched, 1);
  assert.deepEqual(activated, [search]);

  state = 'validate';
  const visibleChallenge = await searchTool(input);
  assert.equal(visibleChallenge.isError, true);
  assert.match(visibleChallenge.content[0].text, /验证/);
  assert.equal(pages.size, 2);
  assert.equal(launched, 1);
  assert.deepEqual(activated, [search]);
  state = 'results';
  assert.ifError((await searchTool(input)).isError);
  assert.equal(created.length, 5);
  assert.deepEqual([...pages.values()], [presented]);
  assert.deepEqual(activated, [search]);
});
