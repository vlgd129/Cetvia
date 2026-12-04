import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { copyFile, mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// The splash alone, served on a random loopback port. No installed application,
// bridge, personal files, model endpoint or production process is accessed.
const root = fileURLToPath(new URL('../', import.meta.url))
const output = await mkdtemp(path.resolve(root, '../../outputs/Cetvia/splash-'))
const html = await readFile(path.join(root, 'electron/splash.html'))
const preview = path.join(output, 'Cetvia-启动动画预览.html')
await copyFile(path.join(root, 'electron/splash.html'), preview)
const served = []
const server = createServer((request, response) => {
  const url = new URL(request.url, 'http://fixture.invalid')
  served.push(url.pathname)
  if (request.method === 'GET' && ['/', '/splash.html'].includes(url.pathname)) {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }).end(html)
  } else response.writeHead(url.pathname === '/favicon.ico' ? 204 : 404).end()
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const origin = 'http://127.0.0.1:' + server.address().port
const profile = path.join(output, 'profile')
await mkdir(profile)
const browser = spawn(path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
  ...(process.argv.includes('--no-browser-sandbox') ? ['--no-sandbox'] : []),
  '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: 'ignore', env: { ...process.env, TEMP: profile, TMP: profile } })
let socket, call, run
const exceptions = [], consoleErrors = [], externalRequests = []
const report = { status: 'failed', output, preview, screenshots: [], synthetic: true,
  productionReads: 0, productionWrites: 0, modelPrompts: 0, qqSends: 0,
  exceptions, consoleErrors, externalRequests }
async function until(check, label, limit = 30000) {
  const deadline = Date.now() + limit
  while (Date.now() < deadline) { if (await check().catch(() => false)) return; await delay(50) }
  throw Error(label)
}
try {
  let port
  await until(async () => { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); return port > 0 }, 'Isolated Chrome startup')
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json())
  const target = pages.find(page => page.type === 'page')
  assert.ok(target?.webSocketDebuggerUrl)
  socket = new WebSocket(target.webSocketDebuggerUrl)
  await once(socket, 'open')
  let nextId = 0
  const pending = new Map()
  call = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++nextId
    const timer = setTimeout(() => { pending.delete(id); reject(Error('CDP timeout: ' + method)) }, 10000)
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value) }, reject: error => { clearTimeout(timer); reject(error) } })
    socket.send(JSON.stringify({ id, method, params }))
  })
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') exceptions.push(message.params.exceptionDetails.text)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      consoleErrors.push(message.params.args.map(value => value.value ?? value.description).join(' '))
    }
    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params
      const allowed = request.url.startsWith(origin + '/')
      if (!allowed) externalRequests.push(request.url.split('?')[0])
      void call(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest',
        allowed ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {})
    }
    const task = pending.get(message.id)
    if (!task) return
    pending.delete(message.id)
    message.error ? task.reject(Error(message.error.message)) : task.resolve(message.result)
  })
  run = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  await call('Runtime.enable')
  await call('Page.enable')
  await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  await call('Emulation.setDeviceMetricsOverride', { width: 680, height: 440, deviceScaleFactor: 1, mobile: false })
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })
  await call('Page.navigate', { url: origin + '/splash.html' })
  await until(() => run('document.readyState === "complete" && !!document.querySelector(".mark")'), 'Splash document ready')
  const screenshot = async filename => {
    const result = await call('Page.captureScreenshot', { format: 'png' })
    await writeFile(path.join(output, filename), Buffer.from(result.data, 'base64'))
    report.screenshots.push(filename)
  }
  const timeline = async ms => run(`(() => {
    const animations = document.getAnimations({subtree:true});
    for (const animation of animations) { animation.pause(); animation.currentTime=${ms}; }
    const css=selector=>getComputedStyle(document.querySelector(selector));
    return { animations:animations.length, markOffset:Number(css('.mark').strokeDashoffset.replace('px','')),
      waveOffset:Number(css('.wave').strokeDashoffset.replace('px','')), titleOpacity:Number(css('h1').opacity),
      taglineOpacity:Number(css('.tagline').opacity), statusOpacity:Number(css('.footer').opacity) };
  })()`)
  report.early = await timeline(300)
  assert.ok(report.early.animations >= 5)
  assert.ok(report.early.markOffset > 0, 'C mark is drawing at 300 ms')
  assert.ok(report.early.titleOpacity < 0.05, 'Title follows the mark')
  await screenshot('01-启动300ms.png')
  report.drawing = await timeline(1100)
  assert.ok(report.drawing.markOffset < report.early.markOffset, 'C stroke progresses')
  assert.ok(report.drawing.titleOpacity > 0.8, 'Title is readable at 1100 ms')
  await screenshot('02-启动1100ms.png')
  report.complete = await timeline(1850)
  assert.equal(report.complete.markOffset, 0)
  assert.equal(report.complete.waveOffset, 0)
  assert.equal(report.complete.titleOpacity, 1)
  assert.equal(report.complete.taglineOpacity, 1)
  assert.equal(report.complete.statusOpacity, 1)
  await screenshot('03-开场完整.png')
  const title = await run('document.querySelector("h1").textContent')
  assert.equal(title, 'Cetvia')
  assert.equal(await run('document.scripts.length'), 0, 'Visual does not execute any document script')
  assert.ok(await run(`document.querySelector('meta[http-equiv]').content.includes("default-src 'none'")`))
  const expansionState = () => run(`(() => {
    const brand=getComputedStyle(document.querySelector('.brand'));
    const sea=getComputedStyle(document.querySelector('.sea'));
    const transform=brand.transform==='none'?new DOMMatrixReadOnly():new DOMMatrixReadOnly(brand.transform);
    return { viewportWidth:innerWidth,viewportHeight:innerHeight,brandScale:transform.m11,
      seaTransform:sea.transform,seaOpacity:Number(sea.opacity),footerOpacity:Number(getComputedStyle(document.querySelector('.footer')).opacity) };
  })()`)
  const seekExpansion = ms => run(`(() => {
    const transitions=document.getAnimations({subtree:true}).filter(animation=>animation instanceof CSSTransition);
    for(const animation of transitions){animation.pause();animation.currentTime=${ms};}
    return transitions.map(animation=>({property:animation.transitionProperty,currentTime:animation.currentTime}));
  })()`)
  report.expansion = { method: 'CSS transition seek with sampled native-window-equivalent viewport sizes', before: await expansionState() }
  await run(`(() => { void getComputedStyle(document.querySelector('.brand')).transform;
    document.documentElement.classList.add('expanding');
    void getComputedStyle(document.querySelector('.brand')).transform; })()`)
  const expansionTransitions = await seekExpansion(340)
  assert.ok(expansionTransitions.some(animation => animation.property === 'transform'), 'Expansion has a real transform transition')
  await call('Emulation.setDeviceMetricsOverride', { width: 980, height: 630, deviceScaleFactor: 1, mobile: false })
  report.expansion.middle = await expansionState()
  assert.ok(report.expansion.middle.brandScale > 1.05 && report.expansion.middle.brandScale < 1.26, 'Brand scales smoothly at 340 ms')
  assert.notEqual(report.expansion.middle.seaTransform, report.expansion.before.seaTransform, 'Sea perspective expands with the window')
  assert.ok(report.expansion.middle.seaOpacity > report.expansion.before.seaOpacity, 'Sea brightens during expansion')
  await screenshot('05-放大中.png')
  await seekExpansion(680)
  await call('Emulation.setDeviceMetricsOverride', { width: 1280, height: 820, deviceScaleFactor: 1, mobile: false })
  report.expansion.complete = await expansionState()
  assert.ok(Math.abs(report.expansion.complete.brandScale - 1.28) < 0.001, 'Brand reaches the precise final scale')
  assert.ok(Math.abs(report.expansion.complete.seaOpacity - 0.8) < 0.001, 'Sea reaches the precise final opacity')
  assert.equal(report.expansion.complete.footerOpacity, 0, 'Loading footer clears before revealing main UI')
  await screenshot('06-展开终态.png')
  await call('Emulation.setDeviceMetricsOverride', { width: 680, height: 440, deviceScaleFactor: 1, mobile: false })
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await call('Page.reload')
  await until(() => run('document.readyState === "complete" && !!document.querySelector(".mark")'), 'Reduced-motion document ready')
  report.reducedMotion = await timeline(0)
  assert.equal(report.reducedMotion.animations, 0, 'Reduced motion contains no CSS animations')
  assert.equal(report.reducedMotion.markOffset, 0)
  assert.equal(report.reducedMotion.waveOffset, 0)
  assert.equal(report.reducedMotion.titleOpacity, 1)
  assert.equal(report.reducedMotion.taglineOpacity, 1)
  await screenshot('04-减少动态.png')
  await run("document.documentElement.classList.add('leaving')")
  assert.equal(await run("Number(getComputedStyle(document.querySelector('.intro')).opacity)"), 0, 'Native leave class hides the intro')
  assert.deepEqual(exceptions, [])
  assert.deepEqual(consoleErrors, [])
  assert.deepEqual(externalRequests, [])
  report.servedPaths = served
  report.status = 'passed'
} catch (error) {
  report.error = error.message
  process.exitCode = 1
  if (call) {
    try { await writeFile(path.join(output, 'failure.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64')) } catch {}
  }
} finally {
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
  if (socket?.readyState === 1 && call) await Promise.race([call('Browser.close').catch(() => {}), delay(1000)])
  socket?.close()
  browser.kill()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
