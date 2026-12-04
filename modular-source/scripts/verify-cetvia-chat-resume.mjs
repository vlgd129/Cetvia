import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// A real browser exercises production assets, with only synthetic in-process dialogue.
// The bridge, DSH, QQ and all installed identities remain untouched.
const root = fileURLToPath(new URL('../', import.meta.url));
const browserSandbox = !process.argv.slice(2).includes('--no-browser-sandbox');
assert.ok(process.argv.slice(2).every(arg => arg === '--no-browser-sandbox'), 'Unknown verification option');
const candidates = [
  { mode: 'installed', source: path.join(root, 'tools/chat/server.mjs'), output: path.join(root, 'local/verification') },
  { mode: 'development', source: path.resolve(root, '../whale-framework/portable/chat/server.mjs'), output: path.resolve(root, '../../outputs/Cetvia') },
];
let layout;
for (const candidate of candidates) {
  try {
    if ((await stat(candidate.source)).isFile()) { layout = candidate; break; }
  } catch (error) {
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
}
if (!layout) throw Error('找不到聊天服务。请在完整 Cetvia 包的 scripts 目录，或开发项目的 scripts 目录运行此脚本。');
const { startChatServer } = await import(pathToFileURL(layout.source).href);
const outputRoot = layout.output;
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(path.join(outputRoot, 'chat-resume-'));
const profile = path.join(output, 'profile');
await mkdir(profile);
const code = 'synthetic-browser-chat-code';
const messages = Array.from({ length: 100 }, (_, index) => ({
  id: 'synthetic-chat:' + index,
  role: index % 2 ? 'assistant' : 'user',
  text: index % 2 ? '合成回复 ' + index + '：这是独立浏览器验收数据，不连接真实聊天。' :
    '合成消息 ' + index + '：验证切回页面时，历史记录、滚动位置和草稿保持原样。',
  at: Date.now() - (100 - index) * 60_000,
}));
let stateReads = 0;
const server = await startChatServer({ port: 0, code, dialogue: {
  async state() { stateReads++; return { connected: true, busy: false, messages: messages.slice(-100) }; },
  async send() { throw Error('Acceptance must never send a message'); },
} });
const chrome = path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
const child = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  ...(!browserSandbox ? ['--no-sandbox'] : []),
  '--disable-background-networking', '--disable-extensions', '--remote-debugging-port=0',
  '--user-data-dir=' + profile, 'about:blank'],
{ stdio: 'ignore', windowsHide: true, env: { ...process.env, TEMP: profile, TMP: profile } });
let socket;
const diagnostics = [];
async function until(check, message) {
  const end = Date.now() + 15000;
  while (Date.now() < end) {
    const value = await check().catch(() => null);
    if (value) return value;
    await delay(20);
  }
  throw Error(message);
}
try {
  const port = await until(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'Chrome startup');
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let id = 0;
  const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') diagnostics.push(message.params.exceptionDetails.exception?.description || message.params.exceptionDetails.text);
    const callback = pending.get(message.id);
    if (!callback) return;
    pending.delete(message.id);
    message.error ? callback.reject(Error(message.error.message)) : callback.resolve(message.result);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => {
    const sequence = ++id;
    pending.set(sequence, { resolve, reject });
    socket.send(JSON.stringify({ id: sequence, method, params }));
  });
  const run = async expression => {
    const response = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.equal(response.exceptionDetails, undefined, JSON.stringify(response.exceptionDetails));
    return response.result.value;
  };
  await call('Runtime.enable');
  await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.chatFixture = { requests: [], nodes: {}, loads: 1 };
    const originalFetch = window.fetch.bind(window);
    window.fetch = async function(input, init) {
      const response = await originalFetch(input, init);
      const url = new URL(typeof input === 'string' ? input : input.url, location.href);
      if (url.pathname === '/chat/api/state') {
        const record = {path:url.pathname, cursor:url.searchParams.get('cursor'), status:response.status, at:performance.now()};
        window.chatFixture.requests.push(record);
        response.clone().json().then(body => {
          record.reset=body.reset; record.returnedMessages=body.messages?.length;
          record.nextCursor=body.cursor; record.complete=true;
        });
      }
      return response;
    };
  ` });
  await call('Page.navigate', { url: server.url });
  await until(() => run("document.querySelector('#locked')?.hidden === false"), 'Unlock page');
  await run(`document.querySelector('#unlock-code').value=${JSON.stringify(code)};document.querySelector('#unlock-form').requestSubmit();`);
  await until(() => run("document.querySelector('#messages')?.children.length === 100 && window.chatFixture.requests.at(-1)?.complete"), 'Initial 100 messages');
  const baseline = await run(`(()=>{
    const fixture=window.chatFixture, list=document.querySelector('#messages'), scroll=document.querySelector('#scroll-area');
    document.querySelector('#draft').value='保留草稿：切换回来继续写';
    document.querySelector('#draft').dispatchEvent(new Event('input',{bubbles:true}));
    scroll.scrollTop=137;
    fixture.nodes.retained=list.children[20]; fixture.nodes.root=list;
    fixture.originalText=list.children[20].textContent;
    return {requests:fixture.requests.length, successfulRequests:fixture.requests.filter(row=>row.status===200).length,
      scroll:scroll.scrollTop, scrollHeight:scroll.scrollHeight, clientHeight:scroll.clientHeight,
      draft:document.querySelector('#draft').value, messages:list.children.length};
  })()`);
  assert.equal(baseline.scroll, 137, 'The real browser must actually scroll');
  const stateReadsBefore = stateReads;
  const resume = await run(`(()=>{
    const started=performance.now(), rows=[];
    for(let cycle=0;cycle<10;cycle++) {
      window.dispatchEvent(new Event('focus'));
      window.dispatchEvent(new Event('cetvia:chat-resume'));
      rows.push({cycle:cycle+1,scroll:document.querySelector('#scroll-area').scrollTop,
        draft:document.querySelector('#draft').value,
        sameRoot:document.querySelector('#messages')===window.chatFixture.nodes.root,
        sameMessage:document.querySelector('#messages').children[20]===window.chatFixture.nodes.retained});
    }
    return {elapsedMs:performance.now()-started,rows,requests:window.chatFixture.requests.length};
  })()`);
  // Flush a potential zero-delay reload, while staying before the 3.2s normal poll.
  await delay(100);
  const freshState = await run('({requests:window.chatFixture.requests.length,last:window.chatFixture.requests.at(-1)})');
  assert.equal(freshState.requests, baseline.requests, 'Ten fresh resumes must not request history');
  assert.equal(stateReads, stateReadsBefore, 'No dialogue state reads on fresh resume');
  for (const row of resume.rows) {
    assert.equal(row.scroll, baseline.scroll);
    assert.equal(row.draft, baseline.draft);
    assert.equal(row.sameRoot, true);
    assert.equal(row.sameMessage, true);
  }
  assert.ok(resume.elapsedMs < 3200, 'Resume events must precede the normal poll');
  messages.push({ id: 'synthetic-chat:100', role: 'assistant', text: '仅新增这一条：后台正常增量轮询，不重建已有消息。', at: Date.now() });
  const delta = await until(() => run(`(()=>{
    const request=window.chatFixture.requests.at(-1);
    if(!request?.complete||request.returnedMessages!==1)return null;
    const list=document.querySelector('#messages');
    return {request,requests:window.chatFixture.requests.length,messages:list.children.length,
      sameRoot:list===window.chatFixture.nodes.root,
      retainedOldNode:[...list.children].includes(window.chatFixture.nodes.retained),
      oldTextUnchanged:window.chatFixture.nodes.retained.textContent===window.chatFixture.originalText,
      newMessageMatches:[...list.children].filter(node=>node.textContent.includes('仅新增这一条')).length,
      scroll:document.querySelector('#scroll-area').scrollTop,draft:document.querySelector('#draft').value};
  })()`), 'Normal 3.2s poll must append one synthetic message');
  assert.match(delta.request.cursor, /^[a-f0-9]{64}$/);
  assert.equal(delta.request.reset, false);
  assert.equal(delta.request.returnedMessages, 1);
  assert.equal(delta.requests, baseline.requests + 1);
  assert.equal(stateReads, stateReadsBefore + 1);
  assert.equal(delta.messages, 100, 'The bounded history remains 100 rows');
  assert.equal(delta.newMessageMatches, 1);
  assert.equal(delta.sameRoot, true);
  assert.equal(delta.retainedOldNode, true);
  assert.equal(delta.oldTextUnchanged, true);
  assert.equal(delta.scroll, baseline.scroll);
  assert.equal(delta.draft, baseline.draft);
  assert.deepEqual(diagnostics, []);
  const report = { status: 'passed', browserSandbox,
    environment: 'Real headless Chromium; production chat assets; isolated synthetic dialogue; no QQ/DSH/3100',
    freshnessSeconds: 60, normalPollMilliseconds: 3200, initialRows: 100, resumeEvents: 10,
    stateRequestsBeforeResume: baseline.requests, stateRequestsAfterResume: freshState.requests,
    additionalResumeRequests: 0, scrollPreserved: '10/10', scrollPreservedPercent: 100,
    draftPreserved: '10/10', oldNodesPreserved: '10/10',
    baseline, resume, incrementalNormalPoll: delta, rendererErrors: diagnostics,
    productionSendCalls: 0 };
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(output, 'retained-chat.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log(JSON.stringify({ status: report.status, output, resumeEvents: 10,
    stateRequestsBeforeResume: baseline.requests, stateRequestsAfterResume: freshState.requests,
    additionalResumeRequests: 0, scrollPreservedPercent: 100, draftPreserved: '10/10',
    incrementalRows: delta.request.returnedMessages, incrementalReset: delta.request.reset,
    retainedOldMessageNode: delta.retainedOldNode, rendererErrors: diagnostics }));
} finally {
  socket?.close();
  child.kill();
  await server.close();
}
