import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

// All endpoints and native replies below are synthetic. Never contact an installed bridge.
const root = fileURLToPath(new URL('../', import.meta.url));
const browserSandbox = !process.argv.slice(2).includes('--no-browser-sandbox');
assert.ok(process.argv.slice(2).every(arg => arg === '--no-browser-sandbox'), 'Unknown verification option');
const development = existsSync(path.join(root, 'src', 'App.vue'));
const dist = path.join(root, development ? 'dist' : 'verification-ui/dist');
const outputBase = path.resolve(root, development ? '../../temp' : 'local/verification');
await mkdir(outputBase, { recursive: true });
const output = await mkdtemp(path.join(outputBase, 'cetvia-navigation-'));
const chrome = path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe');
const counts = {};
const diagnostics = [];
const diary = Array.from({ length: 120 }, (_, index) => '第 ' + index + ' 段：这是隔离验收的合成日记。').join('\n\n');
const fixtures = {
  '/api/panel/conn': { ok: true, bridge: true, dshReady: true, mode: 'active' },
  '/api/panel/context': { ok: true, context: { percent: 12, tokens: 1200, limit: 10000 }, sizes: {}, mood: {} },
  '/api/panel/activity': { ok: true, activity: [], calls: [] },
  '/api/panel/snowluma': { ok: true, connected: true, processes: 1, webuiPort: 5099 },
  '/api/starmap/view': { ok: true, stats: { memories: 60, messages: 100, entities: 5 } },
  '/api/panel/memories': { ok: true, counts: { all: 60, fact: 60 }, items: Array.from({ length: 60 }, (_, index) =>
    ({ id: String(index), level: 'fact', title: '合成记忆 ' + index, content: '隔离验收内容。'.repeat(8), status: 'active' })) },
  '/api/panel/diary': { ok: true, items: [{ who: '测试助手', exists: true, text: diary, mtime: Date.now() }] },
  '/api/panel/letters': { ok: true, threads: Array.from({ length: 45 }, (_, index) =>
    ({ id: String(index), title: '合成信 ' + index, at: Date.now(), letter: { name: 'test', text: diary.slice(0, 100), mtime: Date.now() }, replies: [] })) },
  '/api/roles/content': { ok: true, content: '合成人格卡，仅用于验收。' },
  '/api/panel/params': { ok: true, params: {} },
  '/api/whitelist': { ok: true, allow: { private: [], groups: [] }, deny: { private: [], groups: [] } },
  '/api/panel/features': { ok: true, features: {} },
  '/api/panel/health': { ok: true, health: null, backups: [], logMB: 0, starmap: {} },
  '/api/panel/logs': { ok: true, tail: 'Synthetic log' },
  '/api/console/page-ticket': { ok: true, ticket: 'synthetic-page-ticket' },
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture.invalid');
  if (url.pathname.startsWith('/api/')) {
    counts[url.pathname] = (counts[url.pathname] || 0) + 1;
    if (!fixtures[url.pathname]) return res.writeHead(404).end();
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(fixtures[url.pathname]));
  }
  if (url.pathname === '/starmap/galaxy' || url.pathname === '/ashu') {
    counts[url.pathname] = (counts[url.pathname] || 0) + 1;
    return res.writeHead(200, { 'content-type': 'text/html' }).end('<p>Synthetic retained iframe</p>');
  }
  const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
  if (!/^(index.html|icon.png|assets\/[A-Za-z0-9_.-]+)$/.test(file)) return res.writeHead(404).end();
  try {
    res.writeHead(200, { 'content-type': file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html' })
      .end(await readFile(path.join(dist, file)));
  } catch { res.writeHead(404).end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = path.join(output, 'profile');
await mkdir(profile);
const child = spawn(chrome, ['--headless=new', '--no-first-run', '--no-default-browser-check',
  ...(!browserSandbox ? ['--no-sandbox'] : []),
  '--disable-background-networking', '--disable-extensions', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'],
{ stdio: 'ignore', windowsHide: true, env: { ...process.env, TEMP: profile, TMP: profile } });
let socket;
async function until(check, message) {
  const end = Date.now() + 15000;
  while (Date.now() < end) { const value = await check().catch(() => null); if (value) return value; await delay(20); }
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
    const sequence = ++id; pending.set(sequence, { resolve, reject }); socket.send(JSON.stringify({ id: sequence, method, params }));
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
    window.navigationFixture = { calls: {}, clockOffset: 0, nodes: {}, bodyLoads: 1 };
    const realNow = Date.now.bind(Date); Date.now = () => realNow() + window.navigationFixture.clockOffset;
    const count = name => window.navigationFixture.calls[name] = (window.navigationFixture.calls[name] || 0) + 1;
    window.seeApi = {
      chatInit:async()=>{count('seeInit');return {messages:[]}},
      chatPoll:async()=>{count('seePoll');return {messages:[]}},
      startCapture:()=>count('startCapture'),stopCapture:()=>{},frame:async()=>null
    };
    window.cetvia = {
      profileRead: async () => ({ok:true,profile:{name:'测试伙伴'},roleName:'test-role',revision:'fixture'}),
      integrationQqStatus: async () => ({enabled: localStorage.getItem('fixture-qq') === 'on'}),
      integrationQqSetEnabled: async enabled => {
        localStorage.setItem('fixture-qq', enabled ? 'on' : 'off');
        return {enabled};
      },
      consoleAccess: async () => ({ok:true,origin:${JSON.stringify(origin)},token:'synthetic-navigation-token',source:'local'}),
      openChat:async()=>{count('openChat');return {ok:true}},chatBounds:()=>{},hideChat:()=>{},
      about:async()=>{count('about');return {version:'navigation-test',status:'NotApplicable',publisher:null,thumbprint:null,selfIssued:false}},
      memoryList:async()=>{count('memoryList');return {enabled:true,count:0,counts:{},items:[]}},
      starmapOpen:async()=>{count('starmapOpen');return {ok:true,url:${JSON.stringify(origin + '/starmap/galaxy')},owned:false}},
      qqStatus:async()=>{count('qqStatus');return {mode:'external',state:'connected',qqProcessCount:1,webUiPortOpen:true,oneBotHttpOpen:true,oneBotWsOpen:true,
        bridgePort:3100,bridgeHealthy:true,bridgeOwned:false,qqOwned:false,dshReady:true,busy:false,message:'Synthetic healthy'}},
      qqExternalSettings:async()=>{count('externalSettings');return {expectedSelf:'88001',privateTargets:['88002'],groupTargets:[]}},
      qqSnowlumaSettings:async()=>{count('snowlumaSettings');return {source:'missing',directory:'',version:null,snowlumaDir:'',qqExecutable:'',passwordSaved:false,downloadUrl:'',localData:'local',cooldownUntil:null}}
    };
  ` });
  await call('Page.navigate', { url: origin + '/#/status' });
  await until(() => run("document.querySelector('.route-panel[data-page=\"/status\"]') !== null"), 'status mount');
  const navigate = async route => {
    const elapsed = await run(`(async()=>{
      const started=performance.now();
      const link=[...document.querySelectorAll('.side a')].find(link=>link.getAttribute('href')==='#'+${JSON.stringify(route)});
      if(!link)throw Error('Missing sidebar link: '+${JSON.stringify(route)});
      link.click();
      for(let step=0;step<100;step++) { await new Promise(resolve=>requestAnimationFrame(resolve));
        if(document.querySelector('.route-panel')?.dataset.page===${JSON.stringify(route)}) return performance.now()-started;
      } throw Error('Route not visible: '+${JSON.stringify(route)}+' '+location.hash+' '+JSON.stringify([...document.querySelectorAll('.route-panel')].map(el=>[el.dataset.page,el.getBoundingClientRect().width])));
    })()`);
    return elapsed;
  };
  const qqLinks = "document.querySelectorAll('.side a[href=\"#/qq\"], .side a[href=\"#/accounts\"], .side a[href=\"#/snowluma\"]').length";
  const toggle = "document.querySelector('button[aria-label=\"启用 QQ 接入\"]')";
  assert.equal(await run(qqLinks), 0);
  for (const route of ['/qq', '/snowluma', '/accounts']) {
    await navigate('/chat');
    await run('location.hash=' + JSON.stringify(route));
    await until(() => run("location.hash === '#/funcs' && !!" + toggle + " && !" + toggle + ".disabled"), 'Disabled deep link: ' + route);
  }
  assert.equal(await run('window.navigationFixture.calls.qqStatus || 0'), 0);
  await run(toggle + '.click()');
  await until(() => run(qqLinks + ' > 0'), 'Enable QQ integration');
  await navigate('/qq');
  await navigate('/funcs');
  await until(() => run('!' + toggle + '.disabled'), 'Ready to disable QQ');
  await run(toggle + '.click()');
  await until(() => run(qqLinks + ' === 0'), 'Disable QQ integration');
  await call('Page.reload');
  await until(() => run("!!" + toggle + " && !" + toggle + ".disabled"), 'Reload integration setting');
  assert.equal(await run(toggle + ".getAttribute('aria-pressed')"), 'false');
  await run(toggle + '.click()');
  await until(() => run(qqLinks + ' > 0'), 'Re-enable QQ integration');
  const routes = ['/status', '/memories', '/diary', '/letters', '/persona', '/params', '/accounts', '/funcs', '/maint', '/qq', '/local-memory', '/about', '/chat'];
  for (const route of routes) await navigate(route);
  const localStar = async () => run(`(async()=>{
    location.hash='/starmap?mode=local';
    for(let step=0;step<100;step++){await new Promise(resolve=>requestAnimationFrame(resolve));
      const frame=document.querySelector('.starmap-frame');
      if(location.hash==='#/starmap?mode=local' && document.querySelector('.retained-starmap')?.getBoundingClientRect().width && frame?.contentDocument?.body?.textContent.includes('Synthetic retained iframe'))return true}
    throw Error('Local starmap not visible');
  })()`);
  await localStar();
  await run("window.navigationFixture.localStar=document.querySelector('.starmap-frame');window.navigationFixture.localStarDocument=window.navigationFixture.localStar.contentDocument");
  await navigate('/chat');
  await localStar();
  assert.equal(await run("document.querySelector('.starmap-frame')===window.navigationFixture.localStar && window.navigationFixture.localStar.contentDocument===window.navigationFixture.localStarDocument"), true, 'local starmap iframe and document must remain mounted');
  await navigate('/see');
  await run(`(()=>{
    window.navigationFixture.stoppedTracks=0;window.navigationFixture.recordings=0;
    Object.defineProperty(navigator,'mediaDevices',{configurable:true,value:{
      getUserMedia:()=>new Promise(resolve=>window.navigationFixture.resolveMic=resolve),
      getDisplayMedia:()=>new Promise((_resolve,reject)=>window.navigationFixture.rejectScreen=reject)
    }});
    window.MediaRecorder=class {constructor(stream){this.stream=stream}start(){window.navigationFixture.recordings++}};
    document.querySelector('.mic').dispatchEvent(new MouseEvent('mousedown',{bubbles:true}));
  })()`);
  await navigate('/chat');
  await run(`(async()=>{
    window.navigationFixture.resolveMic({getTracks:()=>[{stop:()=>window.navigationFixture.stoppedTracks++}]});
    await new Promise(resolve=>setTimeout(resolve,0));
  })()`);
  assert.equal(await run('window.navigationFixture.stoppedTracks'), 1, 'late microphone stream must be stopped');
  assert.equal(await run('window.navigationFixture.recordings'), 0, 'inactive page must not start recording');
  await navigate('/see');
  await run("[...document.querySelectorAll('.see button')].find(button=>button.textContent==='开始看').click()");
  await navigate('/chat');
  await run("(async()=>{window.navigationFixture.rejectScreen(Error('Synthetic cancellation'));await new Promise(resolve=>setTimeout(resolve,0))})()");
  assert.equal(await run('window.navigationFixture.calls.startCapture||0'), 0, 'cancelled capture must not start fallback');
  // Let the first-load prefetch queue finish before counting warm-cache revisits.
  await delay(1300);
  const baseline = { ...counts };
  const nativeBefore = await run('({...window.navigationFixture.calls})');
  const measurements = [];
  const scrolls = [];
  for (const route of ['/memories', '/diary', '/letters', '/persona']) {
    await navigate(route);
    const scroll = await run(`(()=>{
      const root=document.querySelector('.route-panel');
      window.navigationFixture.nodes[${JSON.stringify(route)}]=root;
      const input=root.querySelector('textarea')||root.querySelector('input[type=text]');
      if(input){input.value=${JSON.stringify(route)}==='/persona'?'草稿保留 0.2.6\\n'.repeat(80):'草稿保留 0.2.6';input.dispatchEvent(new Event('input',{bubbles:true}))}
      const target=${JSON.stringify(route)}==='/persona'?input:${JSON.stringify(route)}==='/diary'?root.querySelector('.md-body'):root;
      target.scrollTop=137;target.dispatchEvent(new Event('scroll',{bubbles:false}));
      return {page:${JSON.stringify(route)},scroll:target.scrollTop,draft:input?.value||null};
    })()`);
    assert.equal(scroll.scroll, 137, route + ' must really scroll');
    scrolls.push(scroll);
  }
  for (let cycle = 0; cycle < 10; cycle++) {
    for (const row of scrolls) {
      const ms = await navigate(row.page);
      const observed = await run(`(()=>{
        const root=document.querySelector('.route-panel');
        const input=root.querySelector('textarea')||root.querySelector('input[type=text]');
        const target=${JSON.stringify(row.page)}==='/persona'?input:${JSON.stringify(row.page)}==='/diary'?root.querySelector('.md-body'):root;
        return {sameNode:root===window.navigationFixture.nodes[${JSON.stringify(row.page)}],scroll:target.scrollTop,draft:input?.value||null};
      })()`);
      assert.equal(observed.sameNode, true);
      assert.equal(observed.scroll, row.scroll);
      assert.equal(observed.draft, row.draft);
      measurements.push({ cycle: cycle + 1, page: row.page, ms, ...observed });
      await navigate('/chat');
    }
  }
  assert.deepEqual(counts, baseline, 'warm-cache route switches must not add panel HTTP requests');
  const nativeAfter = await run('({...window.navigationFixture.calls})');
  assert.deepEqual(nativeAfter, nativeBefore, 'warm native panel switches must not re-read');
  assert.equal(nativeAfter.openChat, 1, 'retained Vue chat launches once');
  assert.deepEqual(diagnostics, [], 'renderer errors');
  const report = { status: 'passed', environment: 'Real headless Chromium, production Vue build, isolated synthetic HTTP/native fixtures', browserSandbox,
    windowSeconds: 60, roundTrips: 40, routeSwitches: 80, measuredReturns: measurements.length,
    initialRequests: baseline, finalRequests: counts, additionalHttpRequests: 0, nativeBefore, nativeAfter,
    panelHttpReads: {initial:Object.entries(baseline).filter(([route])=>route.startsWith('/api/')).reduce((sum,[,n])=>sum+n,0),
      final:Object.entries(counts).filter(([route])=>route.startsWith('/api/')).reduce((sum,[,n])=>sum+n,0)},
    sameDomNodes: measurements.filter(row => row.sameNode).length,
    scrollPreserved: measurements.length + '/' + measurements.length, scrollPreservedPercent: 100,
    draftPreserved: true, localStarmapRetained: true, lateMicrophoneStopped: true, hiddenCapturePrevented: true,
    maxSwitchMs: Math.max(...measurements.map(row => row.ms)),
    meanSwitchMs: measurements.reduce((sum, row) => sum + row.ms, 0) / measurements.length,
    measurements, rendererErrors: diagnostics };
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2));
  await navigate('/persona');
  await writeFile(path.join(output, 'retained-page.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'));
  console.log(JSON.stringify({ ...report, measurements: undefined, output }));
} finally {
  socket?.close(); child.kill();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
