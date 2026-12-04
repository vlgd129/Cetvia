import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// All documents and memory records are synthetic. No installed bridge is used.
const root = fileURLToPath(new URL('../', import.meta.url));
const installed = existsSync(path.join(root, 'app-core/chat/server.mjs')) || existsSync(path.join(root, 'tools/chat/server.mjs'));
const sandbox = !process.argv.slice(2).includes('--no-browser-sandbox');
const emptyMemory = process.argv.slice(2).includes('--empty-memory');
const aboutOnly = process.argv.slice(2).includes('--about-only');
assert.ok(process.argv.slice(2).every(arg => ['--no-browser-sandbox', '--empty-memory', '--about-only'].includes(arg)));
const outputBase = path.resolve(root, installed ? 'local/verification' : '../../outputs/Cetvia');
await mkdir(outputBase, { recursive: true });
const output = await mkdtemp(path.join(outputBase, 'local-026-'));
const local = path.join(output, 'fixture/local');
await mkdir(local, { recursive: true });
const require = createRequire(import.meta.url);
const { createCetviaWorkspace } = require(path.join(root, 'electron/cetvia-workspace.cjs'));
const { createCetviaStarmapManager } = require(path.join(root, 'electron/cetvia-starmap-manager.cjs'));
const startupModule = path.join(root, 'electron/cetvia-startup-services.cjs');
const { createCetviaMemory } = await import(pathToFileURL(path.join(root, 'cetviabridge/memory.mjs')).href);
const memory = createCetviaMemory({ local });
memory.setEnabled(true);
if (!emptyMemory) for (let i = 0; i < 12; i++) memory.remember({ level: 'fact', content: '合成验收记忆 ' + (i + 1) + '：用于本机星图展示，不是真实用户资料。' });
const star = createCetviaStarmapManager({ packageRoot: root, local, port: 0, nodeExecutable: process.execPath });
const startup = existsSync(startupModule) ? require(startupModule).createStartupServices({ memory: Promise.resolve(memory), starmap: star }) : null;
if (startup) assert.equal((await startup.start()).ok, true, 'Application startup must initialize the star service before visiting its route');
const bridgeStatus = { mode: 'bundled', state: 'idle', qqProcessCount: 0, qqLoggedIn: false, bridgeHealthy: false,
  bridgeOwned: false, qqOwned: false, bridgePort: 3100, dshReady: false, busy: false, cooldownUntil: null,
  webUiPortOpen: false, oneBotHttpOpen: false, oneBotWsOpen: false, nickname: null, friendListLatencyMs: null,
  message: '尚未配置内置桥接。' };
const snowluma = { source: 'missing', directory: '', version: null, snowlumaDir: '', qqExecutable: '', passwordSaved: false,
  downloadUrl: '', localData: 'local', cooldownUntil: null };
const workspace = createCetviaWorkspace({ local, services: {
  bridgeStatus: async () => bridgeStatus, snowluma: async () => snowluma, chatStatus: () => ({ status: 'stopped' }),
  starmapStatus: star.status, starmapStart: star.open, starmapStop: star.stop,
  bridgeStart: () => { throw Error('Synthetic acceptance never starts QQ or bridge'); }, bridgeStop: async () => bridgeStatus,
} });
const counts = {};
let activeRequests = 0;
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture.invalid');
  if (url.pathname.startsWith('/fixture/')) {
    activeRequests++;
    try {
      const buffers = [];
      for await (const chunk of req) { buffers.push(chunk); if (Buffer.concat(buffers).length > 300_000) throw Error('large body'); }
      const body = JSON.parse(Buffer.concat(buffers).toString() || '{}');
      const key = url.pathname + ':' + (body.page || body.action || '');
      counts[key] = (counts[key] || 0) + 1;
      let data;
      if (url.pathname === '/fixture/read') data = await workspace.read(body.page, body.input);
      else if (url.pathname === '/fixture/save') data = await workspace.save(body.page, body.input);
      else if (url.pathname === '/fixture/star') data = await star.open();
      else if (url.pathname === '/fixture/memory') data = { ...memory.status(), items: memory.list({ limit: 100 }).items };
      else throw Error('Unknown synthetic endpoint');
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(data));
    } catch (e) { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: e.message })); }
    finally { activeRequests--; }
    return;
  }
  if (url.pathname.startsWith('/api/')) { counts.unexpectedBridgeCalls = (counts.unexpectedBridgeCalls || 0) + 1; return res.writeHead(503).end(); }
  const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (!/^(index.html|icon.png|see-bg.jpg|assets\/[A-Za-z0-9_.-]+)$/.test(relative)) return res.writeHead(404).end();
  try {
    const dist = path.join(root, installed ? 'verification-ui/dist' : 'dist');
    res.writeHead(200, { 'content-type': relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.png') ? 'image/png' : 'text/html' }).end(await readFile(path.join(dist, relative)));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = path.join(output, 'profile'); await mkdir(profile);
const chrome = spawn(path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-background-networking',
  ...(!sandbox ? ['--no-sandbox'] : []), '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: 'ignore', env: { ...process.env, TEMP: profile, TMP: profile } });
let socket;
let debugRun;
let debugCall;
const diagnostics = [];
const contexts = new Map();
let starDocumentCheck;
async function until(check, label) {
  const end = Date.now() + 20000;
  while (Date.now() < end) { const value = await check().catch(() => null); if (value) return value; await delay(25); }
  throw Error(label);
}
try {
  const port = await until(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'Chrome startup');
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(socket, 'open');
  let sequence = 0; const pending = new Map();
  socket.addEventListener('message', event => {
    const m = JSON.parse(event.data);
    if (m.method === 'Runtime.exceptionThrown') diagnostics.push(m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    if (m.method === 'Runtime.executionContextCreated' && m.params.context.auxData?.isDefault) contexts.set(m.params.context.auxData.frameId, m.params.context.id);
    if (m.method === 'Runtime.executionContextDestroyed') for (const [frame, id] of contexts) if (id === m.params.executionContextId) contexts.delete(frame);
    const entry = pending.get(m.id); if (!entry) return;
    pending.delete(m.id); m.error ? entry.reject(Error(m.error.message)) : entry.resolve(m.result);
  });
  const call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  const run = async expression => { const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails)); return result.result.value; };
  debugRun = run; debugCall = call;
  await call('Runtime.enable'); await call('Page.enable');
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    const send=(endpoint,body={})=>fetch('/fixture/'+endpoint,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(r=>r.json());
    window.cetvia={
      consoleAccess:async()=>({ok:false,origin:'',reason:'当前不是本机桥接模式。'}),
      onboardingStatus:async()=>({ok:true,completed:true}),
      workspaceRead:(page,input)=>send('read',{page,input}),workspaceSave:(page,input)=>send('save',{page,input}),
      workspaceAction:async()=>({ok:false,error:'Synthetic acceptance does not launch real services'}),
      starmapOpen:()=>send('star'),memoryList:()=>send('memory'),
      qqStatus:async()=>(${JSON.stringify(bridgeStatus)}),qqSnowlumaSettings:async()=>(${JSON.stringify(snowluma)}),
      about:async()=>({version:'0.2.7',status:'NotApplicable',publisher:null,thumbprint:null,selfIssued:false}),
      openChat:async()=>({ok:false,code:'SYNTHETIC_ACCEPTANCE'}),chatBounds:()=>{},hideChat:()=>{}
    };window.localFixture={};
  ` });
  await call('Page.navigate', { url: origin + '/#/status' });
  const navigate = async route => {
    await until(() => run(`(()=>{const a=[...document.querySelectorAll('.side a')].find(a=>a.getAttribute('href')==='#'+${JSON.stringify(route)});if(!a)return false;a.click();return true})()`), 'sidebar mount');
    await until(() => run(`location.hash===${JSON.stringify('#' + route)} && (${JSON.stringify(route)}==='/starmap'?!!document.querySelector('.retained-starmap .starmap-frame'):!!document.querySelector('.route-panel[data-page='+JSON.stringify(${JSON.stringify(route)})+']'))`), 'local route ' + route);
    const endpoint = route === '/starmap' ? '/fixture/star:' : route === '/local-memory' ? '/fixture/memory:' : '/fixture/read:' + route.slice(1);
    await until(async () => (route === '/about' || (counts[endpoint] || 0) > 0) && activeRequests === 0, 'fixture reads finish');
    await run('new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))');
  };
  const routes = aboutOnly ? [['/about', '24-关于版本']] : [
    ['/snowluma', '01-登录管理'], ['/persona', '02-人格卡'], ['/see', '03-看屏幕'], ['/starmap', '04-记忆星图'],
    ['/local-memory', '05-本机记忆'], ['/memories', '06-我的记忆'], ['/diary', '07-日记'], ['/letters', '08-信'],
    ['/accounts', '09-账号白名单'], ['/params', '10-参数'], ['/maint', '11-维护'], ['/funcs', '12-功能'], ['/ashu', '13-阿枢'],
  ];
  const shots = [];
  const pageChecks = [];
  for (const [route, name] of routes) {
    await navigate(route);
    await delay(220);
    if (route === '/starmap') {
      starDocumentCheck = await until(async () => {
        const tree = await call('Page.getFrameTree');
        const frame = tree.frameTree.childFrames?.find(child => child.frame.url.includes('/starmap/galaxy'))?.frame;
        const contextId = frame && contexts.get(frame.id);
        if (!contextId) return null;
        const result = await call('Runtime.evaluate', { contextId, returnByValue: true, expression: `(()=>{
          const loader=document.querySelector('#loader');
          const loading=loader && getComputedStyle(loader).visibility!=='hidden' && Number(getComputedStyle(loader).opacity)>.05;
          return {ready:document.readyState==='complete'&&!loading,canvas:!!document.querySelector('canvas'),
            textLength:document.body.innerText.trim().length,failed:document.body.innerText.includes('星图暂时没有连上')};
        })()` });
        const value = result.result.value;
        return value?.ready ? value : null;
      }, 'Star iframe must finish reading the empty memory database');
      assert.equal(starDocumentCheck.canvas, true); assert.equal(starDocumentCheck.failed, false); assert.ok(starDocumentCheck.textLength > 50);
      await run('window.localFixture.starFrame=document.querySelector(".starmap-frame")');
    }
    const check = await run(`(()=>{
      const root=${JSON.stringify(route)}==='/starmap'?document.querySelector('.retained-starmap'):document.querySelector('.route-panel[data-page='+JSON.stringify(${JSON.stringify(route)})+']');
      const rect=root?.getBoundingClientRect();
      const error=[...(root?.querySelectorAll('[role=alert],.notice.bad,.error,.degrade')||[])].filter(el=>el.getBoundingClientRect().width&&el.textContent.trim()).map(el=>el.textContent.trim());
      return {visible:!!rect&&rect.width>100&&rect.height>100,textLength:root?.innerText.trim().length||0,errors:error,
        iframe:${JSON.stringify(route)}==='/starmap'?!!root?.querySelector('iframe'):undefined};
    })()`);
    assert.equal(check.visible, true, route + ' must have a visible panel');
    assert.ok(check.textLength > 20, route + ' must not be a blank panel');
    assert.deepEqual(check.errors, [], route + ' must not display a read/render error');
    assert.equal(await run('!!document.querySelector(".empty")?.textContent?.includes("读不到")'), false);
    pageChecks.push({ route, ...check });
    const file = name + '.png';
    await writeFile(path.join(output, file), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
    shots.push({ route, file });
  }
  if (aboutOnly) {
    assert.equal(await run('document.body.innerText.includes("0.2.7")'), true);
    assert.deepEqual(diagnostics, []);
    const report = { status: 'passed', productVersion: '0.2.7', source: 'Production About page with synthetic native version/signature response', screenshots: shots, pageChecks,
      productionTouched: false, nativeSignatureChecked: false };
    await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify({ ...report, output }));
  } else {
  await navigate('/persona');
  await run(`(()=>{const t=document.querySelector('.workspace .editor');t.value='合成验收人格卡。仅临时目录。';t.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.workspace .footer button.primary').click()})()`);
  await until(async () => (await readFile(path.join(local, 'persona.md'), 'utf8')) === '合成验收人格卡。仅临时目录。', 'real UI persona save');
  await navigate('/params');
  await run(`(()=>{const input=document.querySelector('.workspace .fields input');input.value='3326';input.dispatchEvent(new Event('input',{bubbles:true}));document.querySelector('.workspace .footer button.primary').click()})()`);
  await until(async () => JSON.parse(await readFile(path.join(local, 'cetviabridge/config.json'), 'utf8')).port === 3326, 'real UI params save');
  await navigate('/persona');
  await run(`(()=>{const t=document.querySelector('.workspace .editor');t.value='未保存的合成草稿\\n'.repeat(100);t.dispatchEvent(new Event('input',{bubbles:true}));t.scrollTop=137;t.dispatchEvent(new Event('scroll'));window.localFixture.draft=t.value;window.localFixture.editor=t})()`);
  const before = { ...counts };
  for (let n = 0; n < 10; n++) {
    await navigate('/status'); await navigate('/persona');
    const state = await run(`(()=>{const t=document.querySelector('.workspace .editor');return {same:t===window.localFixture.editor,scroll:t.scrollTop,draft:t.value===window.localFixture.draft}})()`);
    assert.deepEqual(state, { same: true, scroll: 137, draft: true });
  }
  assert.deepEqual(counts, before, 'ten local round trips add no requests');
  await navigate('/starmap');
  assert.equal(await run('document.querySelector(".starmap-frame")===window.localFixture.starFrame'), true);
  assert.equal(counts.unexpectedBridgeCalls || 0, 0);
  assert.deepEqual(diagnostics, []);
  const running = await star.status();
  assert.equal(running.running, true); assert.equal(running.owned, true);
  assert.equal(await (startup ? startup.close() : star.close()), true);
  const report = { status: 'passed', environment: 'Production Vue build in real Chromium; actual local workspace and read-only star child; synthetic data only',
    browserSandbox: sandbox, emptyMemory, screenshots: shots, pageChecks, personaSavedByUI: true, paramsSavedByUI: true, localRoundTrips: 10,
    scrollPreserved: '10/10', draftPreserved: '10/10', additionalNavigationRequests: 0, starmapIframeRetained: true,
    starmapOwnedChildStopped: true, starmapStartedBeforeRoute: Boolean(startup), starDocumentCheck, bridgeRequests: 0, qqSendCalls: 0, counts, rendererErrors: diagnostics };
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ ...report, output }));
  }
} catch (error) {
  console.log(JSON.stringify({ diagnostics, counts, debug: debugRun ? await debugRun('({url:location.href,text:document.body.innerText.slice(0,1200),links:[...document.querySelectorAll(".side a")].map(a=>a.getAttribute("href"))})').catch(() => null) : null, output }));
  if (debugCall) await writeFile(path.join(output, 'failure.png'), Buffer.from((await debugCall('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  throw error;
} finally {
  socket?.close(); chrome.kill(); await (startup ? startup.close() : star.close());
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
