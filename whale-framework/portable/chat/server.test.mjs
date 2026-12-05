import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { link, mkdir, mkdtemp, readFile, rm, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { crc32, deflateSync } from 'node:zlib';
import { startChatServer } from './server.mjs';

const code = 'fixture-launch-code';
const defaultState = { connected: true, busy: false, messages: [] };

function testPng(red, width = 1) {
  const chunk = (type, data) => {
    const combined = Buffer.concat([Buffer.from(type), data]);
    const bytes = Buffer.alloc(combined.length + 8);
    bytes.writeUInt32BE(data.length);
    combined.copy(bytes, 4);
    bytes.writeUInt32BE(crc32(combined), bytes.length - 4);
    return bytes;
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(Buffer.from([0, red, 10, 20]))), chunk('IEND', Buffer.alloc(0))]);
}

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const emptyProfile = { name: '', subtitle: '', birthday: '', avatar: '' };
const profileFields = { profile: emptyProfile, displayName: '伙伴', profileRevision: digest(JSON.stringify(emptyProfile)) };

test('binds a current Douyin tool receipt to the corresponding scoped console reply', async t => {
  const local = await mkdtemp(path.join(os.tmpdir(), 'cetvia-chat-search-'));
  t.after(() => rm(local, { recursive: true, force: true }));
  const dir = path.join(local, 'abilities');
  await mkdir(dir);
  const file = path.join(dir, 'existing-bridge-search.json');
  const at = Date.now() - 500;
  const id = '70225d01-e6b5-4242-b5f8-347aa50c472e';
  const state = { ...defaultState, messages: [
    { id: 'a', role: 'user', text: '在抖音帮我找两条鲸鱼视频', at: at - 500, panelScoped: true },
    { id: 'b', role: 'assistant', text: '需要完成验证。', at: at + 200, panelScoped: true },
  ] };
  const f = await fixture(t, { state: async () => state }, { runtime: 'cetvia', chatMode: 'existing-bridge', localDirectory: local });
  const cookie = (await f.authorize()).split(';', 1)[0];
  const projected = async () => (await (await f.call('api/state', { headers: { cookie } })).json()).messages;
  assert.equal((await projected())[1].searchTicket, undefined);
  await writeFile(file, JSON.stringify({ id, length: 2, digest: digest(id + '鲸鱼'), at }));
  assert.equal((await projected())[1].searchTicket, undefined);
  state.messages[1].text += ' 搜索编号 ' + id;
  assert.equal((await projected())[1].searchTicket, id);
  state.messages[1].text = '需要完成验证。';
  state.messages[0].text = '在抖音搜索猫';
  assert.equal((await projected())[1].searchTicket, undefined);
  state.messages[0].text = '在抖音搜索鲸鱼';
  state.messages[1].panelScoped = false;
  assert.equal((await projected())[1].searchTicket, undefined);
});

async function fixture(t, overrides = {}, options = {}) {
  const server = await startChatServer({
    port: 0,
    code,
    dialogue: { async state() { return defaultState; }, async send() {}, ...overrides },
    ...options,
  });
  t.after(() => server.close());
  const addr = new URL(server.url);
  const call = (route, options) => fetch(new URL(route, addr), options);
  const post = (route, data, params = {}) => {
    const { headers = {}, ...options } = params;
    return call(route, { method: 'POST', body: JSON.stringify(data), ...options, headers: {
      origin: addr.origin, 'content-type': 'application/json', ...headers,
    } });
  };
  async function authorize() {
    const response = await post('api/unlock', { code });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ok: true });
    return response.headers.get('set-cookie');
  }
  return { addr, call, post, authorize };
}

test('public UI loads without credentials; private state requires an expiring scoped session', async t => {
  const f = await fixture(t, { async state() {
    return {
      ...defaultState, internal: 'dialogue-secret-fixture', identity: 'whale',
      messages: [{ id: 'sample', role: 'assistant', text: '测试回复', at: 10, extra: 'private-fixture' }],
    };
  } });
  assert.equal(f.addr.hostname, '127.0.0.1');
  assert.equal(f.addr.pathname, '/chat/');
  const page = await f.call('');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  const html = await page.text();
  assert.match(html, /伙伴聊天/);
  assert.match(html, /data-appearance="default"/);
  assert.ok(!html.includes(code));
  for (const asset of ['app.js', 'style.css']) assert.equal((await f.call(asset)).status, 200);

  const locked = await f.call('api/state', { headers: { authorization: 'Bearer ' + code } });
  assert.equal(locked.status, 401);
  assert.deepEqual(await locked.json(), { ok: false, code: 'CHAT_LOCKED' });
  const token = await f.authorize();
  assert.match(token, /Path=\/chat\/api\/; HttpOnly; SameSite=Strict; Max-Age=28800/);
  assert.ok(!token.includes(code));
  const cookie = token.split(';', 1)[0];
  const accepted = await f.call('api/state', { headers: { cookie } });
  assert.equal(accepted.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await accepted.json(), {
    ok: true, connected: true, busy: false, chatMode: 'legacy', ...profileFields,
    messages: [{ id: 'sample', role: 'assistant', text: '测试回复', at: 10 }],
  });

  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  t.mock.timers.tick(8 * 60 * 60 * 1000 + 1);
  assert.equal((await f.call('api/state', { headers: { cookie } })).status, 401);
});

test('rejects mismatched host, origin, and browser site before reaching the dialogue', async t => {
  let reads = 0;
  const f = await fixture(t, { async state() { reads++; return defaultState; } });
  const cookie = (await f.authorize()).split(';', 1)[0];
  const foreignHost = await new Promise((resolve, reject) => {
    const req = request(new URL('api/state', f.addr), { headers: { host: 'fixture.invalid', cookie } }, res => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(foreignHost, 403);
  const foreignFetch = await f.call('api/state', { headers: { cookie, 'sec-fetch-site': 'same-site' } });
  assert.equal(foreignFetch.status, 403);
  const foreignOrigin = await f.call('api/state', { headers: { cookie, origin: 'http://127.0.0.1:1' } });
  assert.equal(foreignOrigin.status, 403);
  const noOrigin = await f.call('api/send', { method: 'POST', headers: {
    cookie, 'content-type': 'application/json',
  }, body: JSON.stringify({ text: 'fixture' }) });
  assert.equal(noOrigin.status, 403);
  assert.equal(reads, 0);
});

test('cursor history sends only new rows and resets on unknown, changed or rotated history', async t => {
  let messages = [{ id: 'file-a:0', role: 'user', text: '首条', at: 10 }];
  const f = await fixture(t, { async state() { return { ...defaultState, messages }; } });
  const cookie = (await f.authorize()).split(';', 1)[0];
  const state = async (cursor = '') => (await f.call('api/state?cursor=' + cursor, { headers: { cookie } })).json();
  const first = await state();
  assert.equal(first.reset, true);
  assert.match(first.cursor, /^[a-f0-9]{64}$/);
  assert.deepEqual(first.messages, messages);
  const unchanged = await state(first.cursor);
  assert.equal(unchanged.reset, false);
  assert.equal(unchanged.cursor, first.cursor);
  assert.deepEqual(unchanged.messages, []);
  const reply = { id: 'file-a:50', role: 'assistant', text: '新增回复', at: 20 };
  messages = [...messages, reply];
  const appended = await state(first.cursor);
  assert.equal(appended.reset, false);
  assert.deepEqual(appended.messages, [reply]);
  assert.notEqual(appended.cursor, first.cursor);
  messages[0] = { ...messages[0], text: '首条被改写' };
  const edited = await state(appended.cursor);
  assert.equal(edited.reset, true);
  assert.deepEqual(edited.messages, messages);
  messages = [{ id: 'file-b:0', role: 'assistant', text: '轮换后', at: 30 }];
  const rotated = await state(edited.cursor);
  assert.equal(rotated.reset, true);
  assert.deepEqual(rotated.messages, messages);
  const unknown = await state('0'.repeat(64));
  assert.equal(unknown.reset, true);
  assert.deepEqual(unknown.messages, messages);
  messages = [];
  const cleared = await state(rotated.cursor);
  assert.equal(cleared.reset, true);
  assert.deepEqual(cleared.messages, []);
  assert.equal((await f.call('api/state?cursor=bad', { headers: { cookie } })).status, 400);
  assert.equal((await f.call('api/state?cursor=&cursor=', { headers: { cookie } })).status, 400);
});

test('cursor overlap survives bounded tail trimming and remains scoped to the authorized page session', async t => {
  let messages = Array.from({ length: 100 }, (_, i) => ({ id: 'file-a:' + i, role: 'assistant', text: '记录' + i, at: i }));
  const f = await fixture(t, { async state() { return { ...defaultState, messages }; } });
  const cookie = (await f.authorize()).split(';', 1)[0];
  const first = await f.call('api/state?cursor=', { headers: { cookie } }).then(res => res.json());
  const last = { id: 'file-a:100', role: 'assistant', text: '新记录', at: 100 };
  messages = [...messages.slice(1), last];
  const next = await f.call('api/state?cursor=' + first.cursor, { headers: { cookie } }).then(res => res.json());
  assert.equal(next.reset, false);
  assert.deepEqual(next.messages, [last]);
  const otherCookie = (await f.authorize()).split(';', 1)[0];
  const other = await f.call('api/state?cursor=' + first.cursor, { headers: { cookie: otherCookie } }).then(res => res.json());
  assert.equal(other.reset, true);
  assert.equal(other.messages.length, 100);
});

test('authorized local avatars hot reload and reject external, linked, corrupt and oversized files', async t => {
  const root = await mkdtemp(fileURLToPath(new URL('./.avatar-test-', import.meta.url)));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const local = path.join(root, 'local');
  const dir = path.join(local, 'avatar');
  const assistant = path.join(dir, 'cetvia.png');
  const user = path.join(dir, 'user.png');
  const f = await fixture(t, {}, { runtime: 'cetvia', chatMode: 'existing-bridge', localDirectory: local });
  const bundled = await readFile(new URL('public/avatar-default.png', import.meta.url));
  const bundledVersion = digest(bundled);
  const desktop = await (await f.call('desktop')).text();
  assert.match(desktop, /class="brand-mark" aria-hidden="true">C</);
  assert.match(desktop, /id="empty-mark" aria-hidden="true">C</);
  const image = (role, version) => `api/avatars/${role}/${version}.png`;
  assert.equal((await f.call('api/avatars')).status, 401);
  assert.equal((await f.call(image('assistant', bundledVersion))).status, 401);
  const cookie = (await f.authorize()).split(';', 1)[0];
  const headers = { cookie };
  const state = async () => (await f.call('api/avatars', { headers })).json();
  assert.deepEqual(await state(), { ok: true, assistant: bundledVersion, user: null });
  const defaultResponse = await f.call(image('assistant', bundledVersion), { headers });
  assert.equal(defaultResponse.status, 200);
  assert.equal(defaultResponse.headers.get('content-type'), 'image/png');
  assert.equal(defaultResponse.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Buffer.from(await defaultResponse.arrayBuffer()), bundled);
  assert.match((await f.call('desktop')).headers.get('content-security-policy'), /img-src 'self'/);
  assert.equal((await f.call('api/avatars/assistant/anything.png', { headers })).status, 404);
  assert.equal((await f.call('api/avatars', { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status, 403);

  await mkdir(dir, { recursive: true });
  await writeFile(assistant, testPng(1));
  await writeFile(user, testPng(2));
  assert.deepEqual(await state(), { ok: true, assistant: digest(testPng(1)), user: digest(testPng(2)) });
  const userHead = await f.call(image('user', digest(testPng(2))), { headers, method: 'HEAD' });
  assert.equal(userHead.headers.get('content-length'), String(testPng(2).length));
  assert.equal((await userHead.arrayBuffer()).byteLength, 0);
  await writeFile(assistant, testPng(3));
  assert.equal((await state()).assistant, digest(testPng(3)));
  assert.equal((await f.call(image('assistant', digest(testPng(1))), { headers })).status, 404);

  const corrupt = testPng(4);
  corrupt[8 + 13] ^= 1;
  for (const input of [Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'), corrupt, testPng(4, 1025), Buffer.alloc(512 * 1024 + 1)]) {
    await writeFile(assistant, input);
    assert.equal((await state()).assistant, bundledVersion);
  }
  await unlink(assistant);
  await unlink(user);
  const outside = path.join(root, 'outside');
  await mkdir(outside);
  const external = path.join(outside, 'cetvia.png');
  await writeFile(external, testPng(5));
  await link(external, assistant);
  assert.equal((await state()).assistant, bundledVersion);
  await unlink(assistant);
  await rmdir(dir);
  await symlink(outside, dir, process.platform === 'win32' ? 'junction' : 'dir');
  assert.deepEqual(await state(), { ok: true, assistant: bundledVersion, user: null });
});

test('profile endpoint defaults safely, accepts legacy partial config, and scopes profile avatar', async t => {
  const root = await mkdtemp(fileURLToPath(new URL('./.profile-test-', import.meta.url)));
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const local = path.join(root, 'local');
  await mkdir(path.join(local, 'brand'), { recursive: true });
  const f = await fixture(t, {}, { runtime: 'cetvia', chatMode: 'existing-bridge', localDirectory: local });
  const cookie = (await f.authorize()).split(';', 1)[0];
  const headers = { cookie };
  assert.equal((await f.call('api/profile')).status, 401);
  assert.equal((await f.call('api/profile', { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await f.post('api/profile', {}, { headers })).status, 405);
  const empty = await (await f.call('api/profile', { headers })).json();
  assert.equal(empty.displayName, '伙伴');
  assert.deepEqual(empty.profile, { name: '', subtitle: '', birthday: '', avatar: '' });
  await writeFile(path.join(local, 'cetvia-profile.json'), JSON.stringify({ name: '海风', birthday: '10-28', unknown: 'ignored' }));
  const changed = await (await f.call('api/profile', { headers })).json();
  assert.equal(changed.displayName, '海风');
  assert.deepEqual(changed.profile, { name: '海风', subtitle: '', birthday: '10-28', avatar: '' });
  const state = await (await f.call('api/state', { headers })).json();
  assert.equal(state.displayName, '海风');
  assert.deepEqual(state.profile, changed.profile);
  await writeFile(path.join(local, 'cetvia-profile.json'), JSON.stringify({ name: '坏日期', birthday: '2026-02-31', avatar: 'https://bad.invalid/a.png' }));
  const invalid = await (await f.call('api/profile', { headers })).json();
  assert.equal(invalid.displayName, '坏日期');
  assert.deepEqual(invalid.profile, { name: '坏日期', subtitle: '', birthday: '', avatar: 'configured' });
  assert.doesNotMatch(JSON.stringify(invalid), /bad\.invalid|https:/);
  await writeFile(path.join(local, 'brand', 'avatar.png'), testPng(88));
  const saveProfile = value => writeFile(path.join(local, 'cetvia-profile.json'), JSON.stringify(value));
  const avatarStatus = async () => (await f.call('api/avatars', { headers })).json();
  await saveProfile({ name: '海风', birthday: '', avatar: 'brand/avatar.png' });
  assert.equal((await avatarStatus()).assistant, digest(testPng(88)));
  await writeFile(path.join(local, 'brand', 'avatar.png'), testPng(99));
  assert.equal((await avatarStatus()).assistant, digest(testPng(99)));
  const privateProfile = await (await f.call('api/profile', { headers })).json();
  assert.equal(privateProfile.profile.birthday, '');
  assert.doesNotMatch(JSON.stringify(privateProfile), /avatar\.png|brand/);
  const defaultVersion = digest(await readFile(new URL('public/avatar-default.png', import.meta.url)));
  for (const avatar of ['https://bad.invalid/a.png', '../outside.png', '\\\\server\\share\\a.png']) {
    await saveProfile({ avatar });
    assert.equal((await avatarStatus()).assistant, defaultVersion);
  }
  const valid2MiB = (() => {
    const original = testPng(101);const data = Buffer.alloc(700 * 1024, 9);const combined = Buffer.concat([Buffer.from('tEXt'), data]);
    const chunk = Buffer.alloc(combined.length + 8);chunk.writeUInt32BE(data.length);combined.copy(chunk, 4);chunk.writeUInt32BE(crc32(combined), chunk.length - 4);
    return Buffer.concat([original.subarray(0, -12), chunk, original.subarray(-12)]);
  })();
  await writeFile(path.join(local, 'brand', 'avatar.png'), valid2MiB);
  await saveProfile({ avatar: path.join(local, 'brand', 'avatar.png') });
  assert.equal((await avatarStatus()).assistant, digest(valid2MiB));
  for (const bytes of [Buffer.from('<html>not an image</html>'), Buffer.alloc(2 * 1024 * 1024 + 1)]) {
    await writeFile(path.join(local, 'brand', 'avatar.png'), bytes);
    assert.equal((await avatarStatus()).assistant, defaultVersion);
  }
  await writeFile(path.join(local, 'cetvia-profile.json'), 'not json');
  assert.deepEqual((await (await f.call('api/profile', { headers })).json()).profile, emptyProfile);
});

test('limits unlock attempts over the configured window', async t => {
  const f = await fixture(t);
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (let attempt = 0; attempt < 8; attempt++) {
    const wrong = await f.post('api/unlock', { code: 'fixture-wrong-code' });
    assert.equal(wrong.status, 401);
    assert.equal(wrong.headers.get('set-cookie'), null);
    await wrong.json();
  }
  const limited = await f.post('api/unlock', { code });
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get('retry-after'), '60');
  assert.deepEqual(await limited.json(), { ok: false, code: 'CHAT_RATE_LIMITED' });
  t.mock.timers.tick(60_000);
  await f.authorize();
});

test('validates Unicode and JSON before forwarding, serializes submissions, and hides upstream errors', async t => {
  const messages = [];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const f = await fixture(t, { async send(text) {
    messages.push(text);
    if (text === '第一条') {
      started.resolve();
      await release.promise;
    } else if (text === '发送结果不明') {
      throw new Error('private-upstream-fixture');
    }
  } });
  const cookie = (await f.authorize()).split(';', 1)[0];
  const post = (text, options = {}) => f.post('api/send', { text }, { headers: { cookie }, ...options });
  await assert.rejects(startChatServer({ port: -1, code, dialogue: {} }), /Invalid/);
  assert.equal((await post('🙂'.repeat(2001))).status, 400);
  assert.equal((await post('\ud800')).status, 400);
  assert.equal((await post(' '.repeat(3))).status, 400);
  assert.equal((await post('x'.repeat(26 * 1024))).status, 413);
  assert.equal((await post('unchanged', { body: '{"text":"fixture","extra":"irrelevant"}' })).status, 400);
  assert.deepEqual(messages, []);

  const maxText = '🙂'.repeat(2000);
  const encoded = '{"text":"' + '\\ud83d\\ude42'.repeat(2000) + '"}';
  assert.deepEqual(await (await post('', { body: encoded })).json(), { ok: true });
  assert.deepEqual(messages, [maxText]);

  const first = post(' 第一条 ');
  try {
    await started.promise;
    const duplicate = await post('第二条');
    assert.equal(duplicate.status, 409);
    assert.deepEqual(await duplicate.json(), { ok: false, code: 'CHAT_BUSY' });
    assert.equal((await (await f.call('api/state', { headers: { cookie } })).json()).busy, true);
  } finally {
    release.resolve();
    assert.deepEqual(await (await first).json(), { ok: true });
  }
  const uncertain = await post('发送结果不明');
  assert.equal(uncertain.status, 502);
  assert.deepEqual(await uncertain.json(), { ok: false, code: 'CHAT_OUTCOME_UNKNOWN' });
  assert.deepEqual(messages, [maxText, '第一条', '发送结果不明']);
});

test('Cetvia setup requires a same-origin chat session and redirects only to its own DSH service', async t => {
  const setupOrigin = 'http://127.0.0.1:43212';
  const token = 'fixture-dsh-launch-token-0123456789abcdef';
  let setupCalls = 0;
  let loginUrl = setupOrigin + '/?token=' + token;
  let identity = 'blank';
  let setupPhase;
  const f = await fixture(t, {
    async state() {
      return { ...defaultState, connected: false, error: 'CHAT_SIGN_IN_REQUIRED', identity, loginUrl, setupReady: true, setupPhase };
    },
    async send() {
      throw Object.assign(new Error('Fixture sign-in required'), { code: 'CHAT_SIGN_IN_REQUIRED' });
    },
    async setup() {
      setupCalls++;
      return { loginUrl };
    },
  }, { runtime: 'cetvia', setupOrigin });
  const html = await (await f.call('')).text();
  assert.match(html, /<title>Cetvia<\/title>/);
  assert.match(html, /data-runtime="cetvia"/);
  assert.match(html, /data-appearance="default"/);
  assert.match(html, /id="open-deepseek"[^>]*href="\/chat\/login"/);
  assert.match(html, /href="\/chat\/api\/setup" target="_blank" rel="noopener noreferrer"/);
  assert.ok(!html.includes(token));
  const desktop = await f.call('desktop');
  assert.equal(desktop.status, 200);
  assert.match(await desktop.text(), /data-appearance="ocean"/);
  assert.equal((await f.call('desktop?appearance=ocean')).status, 404);
  const landing = await f.call('login');
  assert.equal(landing.status, 200);
  const landingHtml = await landing.text();
  assert.match(landingHtml, /data-page="login"/);
  assert.match(landingHtml, /data-appearance="default"/);
  assert.match(landingHtml, /id="unlock-form"/);
  assert.match(landingHtml, /id="open-dsh"[^>]*href="\/chat\/api\/setup"/);
  assert.ok(!landingHtml.includes(token));
  assert.equal((await f.call('api/setup', { redirect: 'manual' })).status, 401);

  const cookie = (await f.authorize()).split(';', 1)[0];
  assert.equal((await f.call('api/setup', { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal(setupCalls, 0);
  const state = await (await f.call('api/state', { headers: { cookie } })).json();
  assert.deepEqual(state, { ok: true, connected: false, busy: false, messages: [], error: 'CHAT_SIGN_IN_REQUIRED', chatMode: 'bundled-dsh',
    identity: 'blank', setupReady: true, ...profileFields });
  setupPhase = 'unpacking';
  assert.equal((await (await f.call('api/state', { headers: { cookie } })).json()).setupPhase, 'unpacking');
  setupPhase = token;
  assert.equal((await (await f.call('api/state', { headers: { cookie } })).json()).setupPhase, undefined);
  identity = 'whale';
  assert.equal((await (await f.call('api/state', { headers: { cookie } })).json()).identity, 'whale');
  identity = 'private-fixture';
  assert.equal((await (await f.call('api/state', { headers: { cookie } })).json()).identity, undefined);
  const send = await f.post('api/send', { text: 'fixture' }, { headers: { cookie } });
  assert.equal(send.status, 403);
  assert.deepEqual(await send.json(), { ok: false, code: 'CHAT_SIGN_IN_REQUIRED' });

  const setup = () => f.call('api/setup', { headers: { cookie, 'sec-fetch-site': 'same-origin' }, redirect: 'manual' });
  const response = await setup();
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), loginUrl);
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(await response.text(), '');

  for (const invalid of [
    'https://example.test/?token=' + token,
    'http://127.0.0.1:43213/?token=' + token,
    setupOrigin + '/?token=' + token + '&token=' + token,
    setupOrigin + '/?token=' + token + '&extra=fixture',
    setupOrigin + '/?token=' + token + '#fixture',
    setupOrigin + '/unexpected?token=' + token,
  ]) {
    loginUrl = invalid;
    const rejected = await setup();
    assert.equal(rejected.status, 503);
    assert.equal(rejected.headers.get('location'), null);
    assert.deepEqual(await rejected.json(), { ok: false, code: 'CHAT_DSH_UNAVAILABLE' });
  }
});

test('legacy chat does not expose the Cetvia setup endpoint', async t => {
  const f = await fixture(t, { async setup() { assert.fail('legacy setup must not run'); } });
  const cookie = (await f.authorize()).split(';', 1)[0];
  assert.equal((await f.call('api/setup', { headers: { cookie } })).status, 404);
  assert.equal((await f.call('login')).status, 404);
  assert.equal((await f.call('desktop')).status, 404);
});

test('bridge outage is returned to the chat page as an actionable delivery failure', async t => {
  const dialogue = { ...defaultState, async state() { return { ...defaultState, error: 'CHAT_BRIDGE_OFFLINE' }; },
    async send() { throw Object.assign(new Error('offline'), { code: 'CHAT_BRIDGE_OFFLINE' }); } };
  const f = await fixture(t, dialogue);
  const cookie = (await f.authorize()).split(';', 1)[0];
  const state = await f.call('api/state', { headers: { cookie } }).then(response => response.json());
  assert.equal(state.error, 'CHAT_BRIDGE_OFFLINE');
  const result = await f.post('api/send', { text: '桥接停机时的提示' }, { headers: { cookie } });
  assert.equal(result.status, 503);
  assert.deepEqual(await result.json(), { ok: false, code: 'CHAT_BRIDGE_OFFLINE' });
});

test('sticker API keeps catalogue, import, send and receipt behind the existing chat session and origin checks', async t => {
  const calls = [];
  const f = await fixture(t, {}, { stickers: {
    list: async input => { calls.push(['list', input]); return { ok: true, stickers: [], total: 0 }; },
    importSticker: async input => { calls.push(['import', input]); return { ok: true }; },
    send: async input => { calls.push(['send', input]); return { ok: true, status: 'confirmed', serverConfirmed: true }; },
    receipt: async id => { calls.push(['receipt', id]); return { status: 'unknown' }; },
    history: async () => [], localImage: async () => ({ bytes: testPng(5), mime: 'image/png' }),
  } });
  assert.equal((await f.call('api/stickers?limit=48')).status, 401);
  assert.equal((await f.post('api/stickers/send', { id: 'fixture', requestId: 'fixture-1234' })).status, 401);
  assert.equal(calls.length, 0);
  const cookie = (await f.authorize()).split(';', 1)[0];
  const list = await f.call('api/stickers?limit=48', { headers: { cookie } });
  assert.equal((await list.json()).sendReady, true);
  assert.equal(calls[0][1].limit, 48);
  const bad = await f.post('api/stickers/send', {}, { headers: { cookie, origin: 'http://foreign.invalid' } });
  assert.equal(bad.status, 403);
  await f.post('api/stickers/import', { name: 'fixture.gif', base64: 'AAAA' }, { headers: { cookie } });
  await f.post('api/stickers/send', { id: 'fixture', requestId: 'fixture-1234' }, { headers: { cookie } });
  await f.call('api/stickers/receipts?requestId=fixture-1234', { headers: { cookie } });
  assert.deepEqual(calls.map(row => row[0]), ['list', 'import', 'send', 'receipt']);
});

test('remote sticker proxy is same-origin and session protected and exposes only image bytes', async t => {
  const md5 = 'a'.repeat(32);
  let reads = 0;
  const bytes = testPng(5);
  const f = await fixture(t, {}, { stickers: { remoteImage: async value => {
    reads++; assert.equal(value, md5); return { bytes, mime: 'image/png' };
  } } });
  const route = 'api/stickers/image?md5=' + md5;
  assert.equal((await f.call(route)).status, 401);
  assert.equal(reads, 0);
  const cookie = (await f.authorize()).split(';', 1)[0];
  assert.equal((await f.call(route, { headers: { cookie, 'sec-fetch-site': 'cross-site' } })).status, 403);
  assert.equal((await f.call('api/stickers/image?md5=../secret', { headers: { cookie } })).status, 400);
  assert.equal((await f.call(route + '&token=not-allowed', { headers: { cookie } })).status, 400);
  assert.equal(reads, 0);
  const image = await f.call(route, { headers: { cookie } });
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/png');
  assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(image.headers.get('cache-control'), 'no-store');
  assert.match(image.headers.get('content-security-policy'), /img-src 'self';/);
  assert.doesNotMatch(image.headers.get('content-security-policy'), /qpic/);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
  assert.equal(reads, 1);
});

test('existing bridge state exposes only recognized turn-state values', async t => {
  let turnState = 'thinking';
  const f = await fixture(t, { async state() { return { ...defaultState, turnState }; } }, { runtime: 'cetvia', chatMode: 'existing-bridge' });
  const cookie = (await f.authorize()).split(';', 1)[0];
  const state = () => f.call('api/state?cursor=', { headers: { cookie } }).then(response => response.json());
  assert.equal((await state()).turnState, 'thinking');
  turnState = 'private-token';
  assert.equal((await state()).turnState, undefined);
});
