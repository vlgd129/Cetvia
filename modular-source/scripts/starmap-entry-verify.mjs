import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { starmapClusterPageHtml } from '../cetviabridge/starmap/starmap-cluster-page.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = await mkdtemp(path.resolve(root, '../../outputs/Cetvia/starmap-entry-'));
const fixture = { ok: true, stats: { memories: 56 }, memories: Array.from({ length: 56 }, (_, index) => ({
  id: 'synthetic-star-' + index, scope: ['owner', 'friend', 'group', 'self'][Math.floor(index / 14)],
  subject: ['潮汐实验室', '远航伙伴', '群星来信', '海洋日记'][Math.floor(index / 14)],
  content: '合成记忆 ' + index + '\n\n这是不连接真实账号的星图动画验收。\n点击一颗星，先靠近它，再读见文字，最后让关联记忆逐一点亮。',
  ts: Date.UTC(2026, 10, 30, 12) - index * 10000, importance: index % 5, hits: index * 3,
})) };
const html = starmapClusterPageHtml().replace('<script>', '<script>window.__STARMAP_PREVIEW=' + JSON.stringify(fixture).replace(/</g, '\\u003c') + ';</script><script>');
const server = createServer((request, response) => {
  if (request.url === '/starmap/galaxy') return response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
  response.writeHead(404).end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const origin = 'http://127.0.0.1:' + server.address().port;
const profile = path.join(output, 'profile'); await mkdir(profile);
const browser = spawn(path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
  ...(process.argv.includes('--no-browser-sandbox') ? ['--no-sandbox'] : []),
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: 'ignore', env: { ...process.env, TEMP: profile, TMP: profile } });
let socket, call, run;
const errors = [], unexpectedRequests = [];
const report = { status: 'failed', output, synthetic: true, productionReads: 0, productionWrites: 0, errors, screenshots: [] };
async function until(check, label, timeout = 35000) {
  const end = performance.now() + timeout;
  while (performance.now() < end) { if (await check().catch(() => false)) return; await delay(25); }
  throw Error(label);
}
try {
  let port;
  await until(async () => { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); return port > 0; }, 'Chrome startup');
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json());
  socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl); await once(socket, 'open');
  let next = 0; const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params;
      const allowed = request.url.startsWith(origin + '/') || request.url.startsWith('data:');
      if (!allowed) unexpectedRequests.push(new URL(request.url).origin);
      void call(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {});
    }
    const item = pending.get(message.id); if (!item) return; pending.delete(message.id);
    message.error ? item.reject(Error(message.error.message)) : item.resolve(message.result);
  });
  call = (method, params = {}) => new Promise((resolve, reject) => { const id = ++next; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params })); });
  run = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails)); return result.result.value;
  };
  const snap = () => run(`({zoom:G.zoom,selected:G.selected,panel:!$('panel').hidden,entry:entry&&{id:entry.id,returning:!!entry.returning},silk:silk&&{id:silk.id,count:silk.edges.size},camera:cameraPose(),now:performance.now()})`);
  const screenshot = async name => { await writeFile(path.join(output, name), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64')); report.screenshots.push(name); };
  await call('Runtime.enable'); await call('Page.enable'); await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 960, deviceScaleFactor: 1, mobile: false });
  await call('Page.navigate', { url: origin + '/starmap/galaxy' });
  await until(() => run('G.loaded && !G.bursting && G.projs.length===56'), 'Synthetic stars ready');
  await run('setAuto(false);G.labelMode="focus";mark()'); await delay(90);
  await run(`(() => {
    window.__silkPaths=[];const move=ctx.moveTo.bind(ctx),curve=ctx.quadraticCurveTo.bind(ctx);let start;
    ctx.moveTo=(x,y)=>{start={x,y};return move(x,y)};
    ctx.quadraticCurveTo=(cx,cy,x,y)=>{
      if(silk&&ctx.strokeStyle==='#d9efff'&&ctx.globalCompositeOperation==='screen')window.__silkPaths.push({at:performance.now()-silk.started,start:{...start},control:{x:cx,y:cy},end:{x,y},alpha:ctx.globalAlpha});
      return curve(cx,cy,x,y);
    };
  })()`);
  await screenshot('00-星图全景.png');
  const point = await run(`(() => { const v=sceneViewport(); const item=G.projs.find(({n,p})=>p.x>v.left+30&&p.x<v.right-30&&p.y>v.top+30&&p.y<v.bottom-30&&hitAt(p.x,p.y)?.id===n.id&&selectedEdges(n.id).length>=2);return{id:item.n.id,x:item.p.x,y:item.p.y,zoom:G.zoom,camera:cameraPose()};})()`);
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y });
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  const clickTime = await run('performance.now()');
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', clickCount: 1 });
  await delay(210);
  const midway = await snap();
  assert.equal(midway.selected, point.id); assert.equal(midway.panel, false); assert.ok(midway.entry);
  const focusZoom = Math.min(8, point.zoom * 4.2);
  assert.ok(midway.zoom > point.zoom && midway.zoom < focusZoom);
  await screenshot('01-放大中.png');
  await until(() => run('!entry && !!silk && !$(' + JSON.stringify('panel') + ').hidden'), 'Panel after focus', 1500);
  const opened = await snap();
  assert.equal(opened.zoom,focusZoom);
  const placement = await run(`(() => {const n=G.byId.get(G.selected),p=project(n.x,n.y,n.z),c=viewCenter();
    return {horizontalError:Math.abs(p.x-c.x),starAboveCard:$('panel').offsetTop-p.y,starBelowTools:p.y-sceneTools.getBoundingClientRect().bottom};})()`);
  assert.ok(placement.horizontalError<.01&&placement.starAboveCard>20&&placement.starBelowTools>0, 'The focused star stays centered horizontally and visible above its card');
  await delay(180); await screenshot('02-面板与丝线.png');
  await until(() => run('silk===null'), 'Silk returns to regular styling', 6000);
  const settled = await snap(); assert.equal(settled.panel, true); assert.equal(settled.entry, null); assert.equal(settled.silk, null);
  await screenshot('03-静置恢复.png');
  report.canvasEntry = { id: point.id, initialZoom: point.zoom, midZoom: midway.zoom, panelHiddenDuringFocus: true, finalZoom: opened.zoom,
    observedFocusMs: Math.round(opened.now - clickTime), placement, edgeCount: opened.silk.count, settled: true };
  const silkPaths = await run(`(() => {
    const n=G.byId.get(G.selected),center=project(n.x,n.y,n.z),edges=selectedEdges(n.id),result=[];
    for(const edge of edges){const a=project(...['x','y','z'].map(k=>G.byId.get(edge.a)[k])),b=project(...['x','y','z'].map(k=>G.byId.get(edge.b)[k]));
      const other=edge.a===n.id?b:a,paths=window.__silkPaths.filter(p=>Math.hypot(p.start.x-center.x,p.start.y-center.y)<.01);
      const full=paths.filter(p=>Math.hypot(p.end.x-other.x,p.end.y-other.y)<.01);
      result.push({fromSelected:paths.length>0,fullAt:Math.min(...full.map(p=>p.at)),lastAlpha:full.at(-1)?.alpha});}
    return {edges:result,earlyPaths:window.__silkPaths.filter(p=>p.at<90).length};
  })()`);
  assert.ok(silkPaths.edges.every(edge=>edge.fromSelected), 'Silk always starts at the selected star');
  assert.ok(silkPaths.edges.every((edge,index)=>edge.fullAt>=520+index*90-3), 'Each edge waits for its stagger and growth duration');
  assert.ok(silkPaths.edges.every(edge=>edge.lastAlpha<0.10), 'Silk fades down before normal styling returns');
  assert.ok(silkPaths.earlyPaths>0, 'The first edge starts before the second edge delay');
  report.silk = { directedFromSelected: true, delaysMs: [0,90], growthMs:520, holdMs:1600, fadesBeforeRegularStyle:true, observations:silkPaths };

  // DOM clicks use the same listeners users reach from the list, including rapid changes.
  const closing = await run(`(() => { const before=cameraPose();$('panelX').click();return {before,after:cameraPose()};})()`);
  assert.deepEqual(closing.before,closing.after);
  await until(() => run('!entry && $("panel").hidden'), 'Original overview restored', 2500);
  assert.deepEqual((await snap()).camera,point.camera);
  await run('$("listButton").click();document.querySelectorAll("#results .result")[1].click()');
  const firstList = await snap(); await delay(90);
  const retarget = await run(`(() => {
    window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}));
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
      const returning=entry?.returning,before=cameraPose();
      document.querySelectorAll("#results .result")[2].click();
      resolve({returning,before,after:cameraPose()});
    })));
  })()`);
  assert.equal(retarget.returning,true);
  assert.deepEqual(retarget.after,retarget.before);
  const secondList = await snap(); assert.notEqual(firstList.selected, secondList.selected); assert.equal(secondList.panel, false);
  await until(() => run('!entry && !$(' + JSON.stringify('panel') + ').hidden'), 'Interrupted list selection completes', 1800);
  assert.equal((await snap()).selected, secondList.selected);
  assert.equal(await run('silk?.id'), secondList.selected);
  report.interruption = { oldId: firstList.selected, finalId: secondList.selected, stalePanelSuppressed: true, oneSilkSequence: true, restoresOverview: true, retargetsReturnContinuously: true };
  await run('fit()'); assert.equal((await snap()).silk, null); assert.equal((await snap()).entry, null);
  await run('closePanel();document.querySelectorAll("#results .result")[1].click();setAuto(true)');
  assert.equal((await snap()).entry,null);assert.equal((await snap()).silk,null);
  const rotation = await run('G.rotY'); await delay(200); assert.ok((await run('G.rotY')) > rotation);
  await run('setAuto(false)'); const hovered = await run('(() => {const item=G.projs.find(({p})=>p.x>350&&p.x<1000&&p.y>220&&p.y<780);hoverAt(item.p.x,item.p.y);return G.hover?.type})()');
  assert.equal(hovered, 'node'); report.manualControls = { fitCancels: true, rotationCancelsEntry:true, rotationResumes: true, hoverStillFindsStars: true };

  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await until(() => run('reduced'), 'Reduced motion enabled');
  await run('closePanel()');
  const beforeReduced = await run('cameraPose()');
  await run('document.querySelectorAll("#results .result")[3].click()');
  const staticState = await snap(); assert.equal(staticState.panel, true); assert.equal(staticState.entry, null); assert.equal(staticState.silk, null);
  assert.equal(staticState.zoom, Math.min(8, beforeReduced.zoom * 4.2));
  await screenshot('04-减少动态终态.png'); report.reducedMotion = { directFinalState: true, noEntryOrSilk: true };
  await run('$("panelX").click()');
  assert.deepEqual((await snap()).camera,beforeReduced);
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });
  await until(() => run('!reduced'), 'Motion preference restored');
  await run('G.zoom=5;document.querySelectorAll("#results .result")[4].click()');
  await until(() => run('!entry && !$("panel").hidden'), 'Focus at zoom limit', 2500);
  assert.equal((await snap()).zoom, 8); await run('fit()');
  assert.deepEqual(errors, []); assert.deepEqual(unexpectedRequests, []);
  report.zoomLimit = true; report.unexpectedRequests = unexpectedRequests; report.status = 'passed';
} catch (error) {
  report.error = error.message; process.exitCode = 1;
  if (call) await screenshotFailure();
} finally {
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2) + '\n'); console.log(JSON.stringify(report));
  if (socket?.readyState === 1 && call) await Promise.race([call('Browser.close').catch(() => {}), delay(1000)]);
  socket?.close(); browser.kill(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
async function screenshotFailure() { try { await writeFile(path.join(output, 'failure.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64')); } catch {} }
