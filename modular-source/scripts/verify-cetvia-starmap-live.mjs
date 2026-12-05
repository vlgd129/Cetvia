import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { createCetviaMemory } from '../cetviabridge/memory.mjs';
import { startStarmapServer } from '../cetviabridge/starmap/starmap-serve.mjs';

const workspace = fileURLToPath(new URL('../../../', import.meta.url));
const outputParent = path.join(workspace, 'outputs', 'Cetvia');
const scratchParent = path.join(workspace, 'temp');
await Promise.all([mkdir(outputParent, { recursive: true }), mkdir(scratchParent, { recursive: true })]);
const output = await mkdtemp(path.join(outputParent, 'starmap-live-'));
const scratch = await mkdtemp(path.join(scratchParent, 'starmap-live-'));
const local = path.join(scratch, 'local');
const bridgeMemory = path.join(scratch, 'bridge', 'memory');
const profile = path.join(scratch, 'chrome-profile');
await Promise.all([local, bridgeMemory, profile].map(directory => mkdir(directory, { recursive: true })));

const localMemory = createCetviaMemory({ local });
const bridgeDbPath = path.join(bridgeMemory, 'starmap.db');
const bridge = new DatabaseSync(bridgeDbPath);
const bridgeAccess = randomBytes(24).toString('hex');
const secretRoute = '/bridge/' + bridgeAccess;
const redact = value => String(value).replaceAll(bridgeAccess, '[redacted]');
const report = { status: 'failed', synthetic: true, viewport: [1440, 900], steps: {}, errors: [], screenshots: [] };
let service, browser, cdp, send, evaluate, browserExited;
const traffic = [];

async function until(check, label, timeout = 15000) {
  const end = performance.now() + timeout;
  let last;
  while (performance.now() < end) {
    try { if (await check()) return; }
    catch (error) { last = error; }
    await delay(35);
  }
  throw Error(label + (last ? ': ' + last.message : ''));
}

try {
  localMemory.setEnabled(true);
  localMemory.remember({ level: 'fact', content: '仅用于本机隔离核对的本机星辰' });
  bridge.exec(
    'CREATE TABLE memories (id INTEGER PRIMARY KEY, ts INTEGER, scope TEXT, subject TEXT, content TEXT, importance INTEGER, hits INTEGER, depth INTEGER);' +
    'CREATE TABLE messages (id INTEGER PRIMARY KEY, ts INTEGER);' +
    'CREATE TABLE entities (scope TEXT, name TEXT, facts TEXT, current_status TEXT, judgment TEXT, fact_count INTEGER, updated_at INTEGER);'
  );
  const add = bridge.prepare('INSERT INTO memories(id, ts, scope, subject, content, importance, hits, depth) VALUES(?,?,?,?,?,?,?,?)');
  const scopes = ['owner', 'friend', 'group', 'self'];
  const topics = Array.from({ length: 47 }, (_, index) => '演示主题 ' + (index + 1));
  const total = 2778;
  const initialAt = Date.UTC(2026, 0, 4);
  const article = '这段合成的星图记忆用于测试目录预览与正文解耦。'.repeat(18) + '全文专属定位词：月白鲸落。';
  // Keep all stars in a topic on the same scope so selecting the filtered
  // long article also exercises bounded local edges in its constellation.
  bridge.exec('BEGIN');
  for (let id = 1; id <= total; id++) {
    const topicIndex = (id - 1) % topics.length;
    add.run(id, initialAt + id * 1000, scopes[topicIndex % scopes.length], topics[topicIndex],
      id === total ? article : ('星图测试星辰 ' + id + '，合成资料。'), id % 5, id % 8, 0);
  }
  bridge.exec('COMMIT');

  service = await startStarmapServer({ port: 0, dbPath: path.join(local, 'memory.db'), bridgeDbPath, bridgeAccess });
  assert.equal(service.bridgeReady, true);
  const origin = 'http://127.0.0.1:' + service.port;
  const catalog = '/api/starmap/view?catalog=1';
  const get = (route, headers) => fetch(origin + route, { headers, signal: AbortSignal.timeout(5000) });
  const localView = await get(catalog).then(response => response.json());
  assert.equal(localView.page.total, 1);
  assert.match(localView.memories[0].content, /本机星辰/);
  assert.equal((await get('/bridge/' + '0'.repeat(48) + catalog)).status, 404);
  assert.equal((await get(secretRoute + catalog, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await get(secretRoute + catalog, { 'Sec-Fetch-Site': 'same-site' })).status, 404);
  assert.equal((await get(secretRoute + '/api/starmap/memory?id=2778', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await get(secretRoute + '/starmap/galaxy', { 'Sec-Fetch-Site': 'cross-site' })).status, 200);
  report.steps.isolation = { bundledCount: localView.page.total, guessedCapability: 404,
    crossSiteCatalog: 403, sameSiteCatalog: 404, crossSiteDetail: 403, crossSiteFrame: 200 };

  browser = spawn(path.join(process.env.ProgramFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'), [
    '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
    '--disable-component-update', '--disable-sync', '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
  ], { windowsHide: true, stdio: 'ignore', env: { ...process.env, TEMP: profile, TMP: profile } });
  browser.on('error', error => { browserExited = error.message; });
  browser.on('exit', code => { browserExited = 'Chrome exited with code ' + code; });
  let port;
  await until(async () => {
    if (browserExited) throw Error(browserExited);
    const portFile = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8');
    port = Number(portFile.split('\n')[0]);
    return Number.isInteger(port) && port > 0;
  }, 'Chrome did not start');
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json());
  cdp = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl);
  await once(cdp, 'open');
  let callId = 0;
  const pending = new Map();
  send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++callId;
    pending.set(id, { resolve, reject });
    cdp.send(JSON.stringify({ id, method, params }));
  });
  cdp.addEventListener('message', ({ data }) => {
    const { id, result, error, method, params } = JSON.parse(data);
    if (method === 'Runtime.exceptionThrown') report.errors.push(redact(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text));
    if (method === 'Fetch.requestPaused') {
      const { requestId, request } = params;
      const url = new URL(request.url);
      const sameService = url.origin === origin;
      if (sameService) traffic.push({ path: redact(url.pathname), offset: url.searchParams.get('offset'),
        revision: url.searchParams.has('revision'), query: url.searchParams.has('q') });
      const allow = sameService || url.protocol === 'data:';
      void send(allow ? 'Fetch.continueRequest' : 'Fetch.failRequest', allow ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    }
    const item = pending.get(id);
    if (!item) return;
    pending.delete(id);
    if (error) item.reject(Error(redact(error.message)));
    else item.resolve(result);
  });
  evaluate = async expression => {
    const value = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (value.exceptionDetails) throw Error(redact(value.exceptionDetails.exception?.description ?? value.exceptionDetails.text));
    return value.result.value;
  };
  await send('Runtime.enable');
  await send('Page.enable');
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  async function screenshot(name) {
    const { data } = await send('Page.captureScreenshot', { format: 'png' });
    await writeFile(path.join(output, name + '.png'), Buffer.from(data, 'base64'));
    report.screenshots.push(name + '.png');
  }
  const opened = performance.now();
  await send('Page.navigate', { url: origin + secretRoute + '/starmap/galaxy' });
  await until(() => evaluate('G.loaded && !G.loading && !G.bursting && G.nodes.length === 2778'), 'Full 2,778-star chart did not load');
  assert.equal(await evaluate('$("count-all").textContent'), '2778');
  assert.equal(await evaluate('G.groups.length'), topics.length);
  const initialPages = traffic.filter(request => request.offset !== null && !request.revision && !request.query).map(request => Number(request.offset));
  assert.deepEqual(initialPages, [0, 500, 1000, 1500, 2000, 2500]);
  report.steps.initial = { stars: total, topics: topics.length, fetchedOffsets: initialPages, elapsedMs: Math.round(performance.now() - opened) };
  await screenshot('01-星图全景');

  const sample = String(total);
  await evaluate('$("btnRot").click()');
  assert.equal(await evaluate('G.autoRot'), false);
  const state = '(() => ({ camera: [G.rotX, G.rotY, G.zoom, G.cam, G.panX, G.panY], coordinates: ((n) => [n.x,n.y,n.z])(G.byId.get("' + sample + '")) }))()';
  const beforeAppend = await evaluate(state);
  add.run(total + 1, initialAt + (total + 1) * 1000, 'owner', '新增主题', '这颗星来自浏览中的自动同步。', 3, 0, 0);
  const appendAt = performance.now();
  await until(() => evaluate('G.nodes.length === 2779 && !!G.byId.get("2779") && !G.loading'), 'Scheduled live update did not reach the chart');
  assert.deepEqual(await evaluate(state), beforeAppend);
  assert.equal(await evaluate('G.byId.get("2779").bornAt > 0'), true);
  assert.equal(await evaluate('$("count-all").textContent'), '2779');
  report.steps.autoSync = { stars: 2779, elapsedMs: Math.round(performance.now() - appendAt),
    cameraPreserved: true, existingPositionPreserved: true, newStarAnimated: true };

  const topic = topics[(total - 1) % topics.length];
  const selectedTopic = JSON.stringify(topic);
  await evaluate('$("category").value=' + selectedTopic + '; $("category").dispatchEvent(new Event("change", { bubbles:true })); true');
  const filtered = await evaluate('G.visible.length');
  assert.ok(filtered > 0 && filtered < total);
  assert.equal(await evaluate('G.visible.every(node => node.category === ' + selectedTopic + ')'), true);
  report.steps.classification = { topics: topics.length + 1, selected: topic, stars: filtered };
  await screenshot('02-主题分类');
  assert.equal(await evaluate('G.byId.get("2778").content.includes("月白鲸落")'), false);
  await evaluate('$("search").value="月白鲸落"; $("search").dispatchEvent(new Event("input", { bubbles:true })); true');
  await until(() => evaluate('G.visible.length === 1 && G.visible[0].id === "2778" && $("results").querySelector(".result")'), 'Full-text search did not find the word beyond the preview');
  report.steps.fullTextSearch = { hits: 1, phraseAbsentInPreview: true };

  // Opening a result with other visible neighbors exercises its anchored
  // article and silk. Clear the text search while keeping the selected topic.
  await evaluate('$("clearSearch").click()');
  await until(() => evaluate('G.visible.length === ' + filtered), 'Topic selection was lost while clearing search');
  await evaluate('$("results").querySelector(".result").click(); true');
  await until(() => evaluate('G.selected === "2778" && entry === null && !!silk && $("panel").classList.contains("anchored") && $("panelContent").querySelector(".body")?.textContent.includes("月白鲸落")'),
    'Opening a star did not show its anchored full article and silk');
  assert.equal(await evaluate('$("panelContent").querySelector(".body").textContent'), article);
  report.steps.detail = { articleMatches: true, anchored: true, silk: true,
    onDemandRequests: traffic.filter(request => request.path.endsWith('/api/starmap/memory')).length };
  await screenshot('03-星辰全文');

  await evaluate('$("panelX").click(); true');
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await until(() => evaluate('reduced'), 'Reduced motion media setting not observed');
  await evaluate('$("results").querySelector(".result").click(); true');
  assert.equal(await evaluate('!entry && !silk && !$("panel").hidden'), true);
  report.steps.reducedMotion = { immediateDetail: true, noSilkAnimation: true };
  // Read the real layout once, then exercise the same stationary view for one second at 144 Hz.
  const stationary = await evaluate(`(() => {
    const measure=Element.prototype.getBoundingClientRect,rect=Path2D.prototype.rect,direct=ctx.rect;
    const originalPan=G.panX,originalQuality=G.quality;
    let reads=0,dustRects=0,steadyReads;
    Element.prototype.getBoundingClientRect=function(){reads++;return measure.call(this)};
    Path2D.prototype.rect=function(...args){dustRects++;return rect.apply(this,args)};
    ctx.rect=function(...args){dustRects++;return direct.apply(this,args)};
    try{
      G.panX+=1;G.quality='high';
      sceneViewport();reads=0;
      for(let i=0;i<144;i++)drawGalaxyDust(sceneProjection(sceneViewport()));
      steadyReads=reads;
      const still=dustRects;dustRects=0;
      G.quality='low';drawGalaxyDust(sceneProjection(sceneViewport()));
      const low=dustRects;dustRects=0;
      G.quality='high';G.panY+=1;
      try{drawGalaxyDust(sceneProjection(sceneViewport()))}finally{G.panY-=1}
      return {steadyReads,still,low,moved:dustRects};
    }finally{
      Element.prototype.getBoundingClientRect=measure;Path2D.prototype.rect=rect;ctx.rect=direct;
      G.panX=originalPan;G.quality=originalQuality;mark();
    }
  })()`);
  assert.equal(stationary.steadyReads,0,'the steady viewport should not read layout during animation');
  assert.ok(stationary.still>0&&stationary.still<=2*880,'the steady dust paths should be reused');
  assert.ok(stationary.low>0&&stationary.low<=180,'changing quality must rebuild with the new density');
  assert.ok(stationary.moved>stationary.low&&stationary.moved<=880,'moving the camera must replace the old dust geometry');
  report.steps.stationaryGeometry=stationary;
  assert.deepEqual(report.errors, []);
  report.status = 'passed';
} catch (error) {
  report.failure = redact(error.message);
  process.exitCode = 1;
} finally {
  if (cdp?.readyState === 1 && send) await Promise.race([send('Browser.close').catch(() => {}), delay(1000)]);
  cdp?.close();
  browser?.kill();
  await service?.close();
  localMemory.close();
  bridge.close();
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify({ output, ...report }));
}

