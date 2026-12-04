import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const root = fileURLToPath(new URL('../', import.meta.url))
const output = await mkdtemp(path.resolve(root, '../../outputs/Cetvia/splash60-'))
const server = createServer(async (request, response) => {
  const pathname = new URL(request.url, 'http://fixture.invalid').pathname
  try {
    if (request.method !== 'GET' || !['/', '/splash.html', '/splash.js'].includes(pathname)) {
      response.writeHead(pathname === '/favicon.ico' ? 204 : 404).end(); return
    }
    const name = pathname === '/' ? 'splash.html' : pathname.slice(1)
    const content = await readFile(path.join(root, 'electron', name))
    response.writeHead(200, { 'content-type': name.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(content)
  } catch { response.writeHead(404).end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const profile = path.join(output, 'profile'); await mkdir(profile)
const browser = spawn(path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
  ...(process.argv.includes('--no-browser-sandbox') ? ['--no-sandbox'] : []),
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: 'ignore', env: { ...process.env, TEMP: profile, TMP: profile } })
const errors = [], blocked = []
const report = { status: 'failed', output, method: 'Renderer requestAnimationFrame intervals during twelve real CSS transform expansions; this is not a physical display presentation measurement', targetFPS: 60, viewport: { width: 1280, height: 820 }, screenshots: [], productionReads: 0, productionWrites: 0, qqSends: 0, modelPrompts: 0, errors }
let socket, call, run
async function until(check, label, limit = 30000) {
  const deadline = Date.now() + limit
  while (Date.now() < deadline) { if (await check().catch(() => false)) return; await delay(40) }
  throw Error(label)
}
try {
  let port
  await until(async () => { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); return port > 0 }, 'Chrome startup')
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())
  socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl); await once(socket, 'open')
  const pending = new Map(); let serial = 0
  call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++serial, timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)) }, 20000)
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value) }, reject: error => { clearTimeout(timer); reject(error) } })
    socket.send(JSON.stringify({ id, method, params }))
  })
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') errors.push(message.params.args.map(v => v.value ?? v.description).join(' '))
    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params, allowed = request.url.startsWith(origin + '/')
      if (!allowed) blocked.push(request.url.split('?')[0])
      void call(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {})
    }
    const task = pending.get(message.id); if (!task) return; pending.delete(message.id)
    message.error ? task.reject(Error(message.error.message)) : task.resolve(message.result)
  })
  run = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails)); return result.result.value
  }
  await call('Runtime.enable'); await call('Page.enable')
  await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false })
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  await call('Page.navigate', { url: origin + '/splash.html' })
  await until(() => run('document.readyState === "complete" && !!document.querySelector(".intro")'), 'Splash ready')
  await run(`(() => { const s=document.documentElement.style;
    s.setProperty('--intro-scale-x',String(680/1280));s.setProperty('--intro-scale-y',String(440/820));
    s.setProperty('--brand-start-x',String(1280/680));s.setProperty('--brand-start-y',String(820/440));
    s.setProperty('--intro-duration','440ms');s.setProperty('--intro-fade','160ms'); })()`)
  // Let font/layout and the brand's initial drawing complete before the measured
  // transition. No screenshots or native/window-size changes occur in this block.
  await delay(1900)
  report.measurement = await run(`(async () => {
    const root=document.documentElement,intro=document.querySelector('.intro'),brand=document.querySelector('.brand');
    const nextFrame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
    const intervals=[],rounds=[];let viewportChanges=0,lastWidth=innerWidth,lastHeight=innerHeight;
    for(let round=0;round<12;round++){
      intro.style.transition='none';brand.style.transition='none';root.classList.remove('expanding','leaving');
      for(const animation of document.getAnimations({subtree:true}))if(animation instanceof CSSTransition)animation.cancel();
      void getComputedStyle(intro).transform;
      await nextFrame();await nextFrame();
      intro.style.removeProperty('transition');brand.style.removeProperty('transition');void getComputedStyle(intro).transform;
      const initial=new DOMMatrixReadOnly(getComputedStyle(intro).transform);
      const initialBrand=new DOMMatrixReadOnly(getComputedStyle(brand).transform);
      const start=await nextFrame();root.classList.add('expanding');let previous=start,count=0,last=start;
      while(last-start<500){
        last=await nextFrame();intervals.push(last-previous);previous=last;count++;
        if(innerWidth!==lastWidth||innerHeight!==lastHeight)viewportChanges++;
        lastWidth=innerWidth;lastHeight=innerHeight;
      }
      const matrix=new DOMMatrixReadOnly(getComputedStyle(intro).transform);
      const finalBrand=new DOMMatrixReadOnly(getComputedStyle(brand).transform);
      rounds.push({round:round+1,frames:count,elapsedMs:last-start,initialScaleX:initial.m11,initialScaleY:initial.m22,initialBrandScale:initialBrand.m11,finalScaleX:matrix.m11,finalScaleY:matrix.m22,finalBrandScale:finalBrand.m11});
    }
    const sorted=intervals.slice().sort((a,b)=>a-b),sum=intervals.reduce((a,b)=>a+b,0);
    return {rendererFPS:intervals.length/sum*1000,meanFrameMs:sum/intervals.length,p95FrameMs:sorted[Math.ceil(sorted.length*.95)-1],longFramesOver25ms:intervals.filter(x=>x>25).length,sampledIntervals:intervals.length,viewportChanges,rounds};
  })()`)
  for (const round of report.measurement.rounds) {
    assert.ok(Math.abs(round.initialScaleX - 680 / 1280) < 0.001)
    assert.ok(Math.abs(round.initialBrandScale - 1280 / 680) < 0.001)
    assert.ok(Math.abs(round.finalScaleX - 1) < 0.001 && Math.abs(round.finalScaleY - 1) < 0.001)
    assert.ok(Math.abs(round.finalBrandScale - 1.28) < 0.001)
  }
  assert.equal(report.measurement.viewportChanges, 0)
  const screenshot = async name => { const result = await call('Page.captureScreenshot', { format: 'png' }); await writeFile(path.join(output, name), Buffer.from(result.data, 'base64')); report.screenshots.push(name) }
  await run(`(() => { const intro=document.querySelector('.intro'),brand=document.querySelector('.brand');intro.style.transition='none';brand.style.transition='none';document.documentElement.classList.remove('expanding');void getComputedStyle(intro).transform;void getComputedStyle(brand).transform; })()`)
  await screenshot('01-放大前.png')
  await run(`(() => { const intro=document.querySelector('.intro');intro.style.removeProperty('transition');document.querySelector('.brand').style.removeProperty('transition');void getComputedStyle(intro).transform;document.documentElement.classList.add('expanding');void getComputedStyle(intro).transform;for(const a of document.getAnimations({subtree:true}))if(a instanceof CSSTransition){a.pause();a.currentTime=220;} })()`)
  await screenshot('02-放大中.png')
  await run(`for(const a of document.getAnimations({subtree:true}))if(a instanceof CSSTransition){a.pause();a.currentTime=440;}`)
  await screenshot('03-放大后.png')
  report.blockedRequests = blocked; assert.deepEqual(blocked, []); assert.deepEqual(errors, [])
  report.status = 'passed'
} catch (error) { report.error = error.message; process.exitCode = 1 }
finally {
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
  if (socket?.readyState === 1 && call) await Promise.race([call('Browser.close').catch(() => {}), delay(1000)])
  socket?.close(); browser.kill(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
}
