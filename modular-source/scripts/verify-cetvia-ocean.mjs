import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

// A synthetic loopback-only UI probe. No production configuration, accounts or
// bridge endpoints are read, no messages are sent, and every browser profile is
// created below the D-drive evidence folder.
const root = fileURLToPath(new URL('../', import.meta.url))
const output = await mkdtemp(path.resolve(root, '../../outputs/Cetvia/ocean-'))
const oldSource = await readFile(path.join(root, 'src/components/OceanBackground.vue.bak-realism-20261130'), 'utf8')
const oldVertex = /const VERT = `([\s\S]*?)`/.exec(oldSource)?.[1]
const oldFragment = /const FRAG = `([\s\S]*?)`/.exec(oldSource)?.[1]
assert.ok(oldVertex && oldFragment, 'Original renderer backup needed for before screenshot')
const initialSettings = { autoTime: false, cycle: false, powerSave: false, hour: 12, wave: 1, speed: 1, glow: 1, glass: 0.74 }
const now = Date.now()
const totals = { tokens: 240000, input: 230000, output: 10000, cacheHit: 160000, cacheMiss: 70000, cacheWrite: 0, cost: 1.23, steps: 12, turns: 4 }
const usage = { ok: true, source: 'bridge', updatedAt: now, currency: 'CNY', totals,
  series: { from: now - 86400000, to: now, bucketMs: 1800000, totals,
    buckets: Array.from({ length: 48 }, (_, i) => ({ ...totals, at: now - (48 - i) * 1800000, tokens: 800 + i * 210 })) },
  recent: [], conversations: [], message: '合成海洋验收：不连接真实账号。' }
const oldPage = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;overflow:hidden}canvas{width:100vw;height:100vh;display:block}</style><canvas id="old"></canvas><script>
const canvas=document.getElementById('old');canvas.width=1440;canvas.height=900;
const gl=canvas.getContext('webgl',{alpha:false,antialias:false});
const compile=(type,source)=>{const shader=gl.createShader(type);gl.shaderSource(shader,source);gl.compileShader(shader);if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS))throw Error(gl.getShaderInfoLog(shader));return shader};
const program=gl.createProgram();gl.attachShader(program,compile(gl.VERTEX_SHADER,${JSON.stringify(oldVertex)}));gl.attachShader(program,compile(gl.FRAGMENT_SHADER,${JSON.stringify(oldFragment)}));gl.linkProgram(program);gl.useProgram(program);
const b=gl.createBuffer();gl.bindBuffer(gl.ARRAY_BUFFER,b);gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);const a=gl.getAttribLocation(program,'aPos');gl.enableVertexAttribArray(a);gl.vertexAttribPointer(a,2,gl.FLOAT,false,0,0);
gl.uniform2f(gl.getUniformLocation(program,'uRes'),1440,900);gl.uniform1f(gl.getUniformLocation(program,'uTime'),4);gl.uniform1f(gl.getUniformLocation(program,'uHour'),12);gl.uniform1f(gl.getUniformLocation(program,'uWave'),1);gl.uniform1f(gl.getUniformLocation(program,'uGlow'),1);gl.drawArrays(gl.TRIANGLES,0,3);window.oldReady=true;
</script>`
const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://fixture.invalid')
    if (url.pathname === '/old-ocean') return res.writeHead(200, { 'content-type': 'text/html' }).end(oldPage)
    if (url.pathname === '/fixture/usage') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(usage))
    if (url.pathname === '/fixture/balance') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, status: 'ready', wallets: [{ currency: 'CNY', balance: '86.123456' }], bonusWallets: [{ currency: 'CNY', balance: '0' }], updatedAt: now }))
    const relative = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname.slice(1))
    assert.ok(relative && !relative.includes('..') && !relative.includes('\\'))
    const content = await readFile(path.join(root, 'dist', relative))
    const type = relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.png') ? 'image/png' : relative.endsWith('.ico') ? 'image/x-icon' : 'text/html'
    res.writeHead(200, { 'content-type': type }).end(content)
  } catch { res.writeHead(404).end() }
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
const errors = []
const blockedNetwork = []
const report = { status: 'failed', output, synthetic: true, productionReads: 0, productionWrites: 0, modelPrompts: 0, qqSends: 0, screenshots: [], errors }
async function until(check, label, limit = 35000) {
  const end = Date.now() + limit
  while (Date.now() < end) { if (await check().catch(() => false)) return; await delay(60) }
  throw Error(label)
}
try {
  let port
  await until(async () => { port = Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]); return port > 0 }, 'Chrome startup')
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(r => r.json())
  socket = new WebSocket(pages.find(p => p.type === 'page').webSocketDebuggerUrl)
  await once(socket, 'open')
  let id = 0
  const pending = new Map()
  socket.addEventListener('message', event => {
    const row = JSON.parse(event.data)
    if (row.method === 'Runtime.exceptionThrown') errors.push(row.params.exceptionDetails.text)
    if (row.method === 'Fetch.requestPaused') {
      const { requestId, request } = row.params
      const allowed = request.url.startsWith(origin + '/') || request.url.startsWith('data:')
      if (!allowed) blockedNetwork.push(new URL(request.url).origin)
      void call(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId } : { requestId, errorReason: 'BlockedByClient' }).catch(() => {})
    }
    const p = pending.get(row.id)
    if (!p) return
    pending.delete(row.id)
    row.error ? p.reject(Error(row.error.message)) : p.resolve(row.result)
  })
  call = (method, params = {}) => new Promise((resolve, reject) => {
    const rpcId = ++id
    pending.set(rpcId, { resolve, reject })
    socket.send(JSON.stringify({ id: rpcId, method, params }))
  })
  run = async expression => {
    const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails))
    return result.result.value
  }
  await call('Runtime.enable')
  await call('Page.enable')
  await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    if(!localStorage.getItem('wc.ocean.settings'))localStorage.setItem('wc.ocean.settings',${JSON.stringify(JSON.stringify(initialSettings))});
    window.cetvia={onboardingStatus:async()=>({ok:true,completed:true,existingInstallation:true,defaults:{mode:'existing-bridge'}}),
      consoleAccess:async()=>({ok:false,origin:'',reason:'合成海洋验收'}),workspaceRead:async()=>({ok:true}),
      usageDashboard:()=>fetch('/fixture/usage').then(r=>r.json()),usageBalance:()=>fetch('/fixture/balance').then(r=>r.json()),
      about:async()=>({version:'0.2.9',status:'NotApplicable',publisher:null,thumbprint:null}),openChat:async()=>({ok:false}),chatBounds:()=>{},hideChat:()=>{}};
  ` })
  const screenshot = async name => {
    await writeFile(path.join(output, name), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
    report.screenshots.push(name)
  }
  const inspect = () => run('window.__oceanInspect()')
  const ready = async () => {
    await until(() => run('document.querySelector(".ocean-canvas")?.dataset.state === "ok" && typeof window.__oceanInspect === "function"'), 'Ocean renderer ready')
    const state = await inspect()
    assert.equal(state.state, 'ok')
    assert.ok(state.width > 0 && state.height > 0)
  }
  const settings = async patch => {
    await run(`localStorage.setItem('wc.ocean.settings',JSON.stringify({...JSON.parse(localStorage.getItem('wc.ocean.settings')), ...${JSON.stringify(patch)}}))`)
    await call('Page.reload')
    await ready()
  }
  const hideUi = () => run(`(() => { const s=document.createElement('style');s.id='ocean-pure';s.textContent='.app-shell,.ocean-gear,.login-quick-chat,.mask{visibility:hidden!important}';document.head.append(s); })()`)
  await call('Page.navigate', { url: origin + '/old-ocean' })
  await until(() => run('window.oldReady === true'), 'Old ocean renderer')
  await screenshot('00-旧版海洋.png')
  await call('Page.navigate', { url: origin + '/#/dashboard' })
  await ready()
  await until(() => run('document.body.innerText.includes("86.1235")'), 'Synthetic dashboard ready')
  await delay(700)
  await screenshot('01-界面与海洋.png')
  await hideUi()
  await screenshot('02-正午海洋.png')
  const before = await inspect()
  const start = performance.now()
  await delay(10000)
  const after = await inspect()
  const measuredMs = performance.now() - start
  report.normal = { frames: after.frames - before.frames, measuredMs: Math.round(measuredMs), fps: Number(((after.frames - before.frames) / measuredMs * 1000).toFixed(2)), width: after.width, height: after.height, quality: after.quality, elapsedBefore: before.elapsed, elapsedAfter: after.elapsed }
  assert.ok(after.frames > before.frames + 5, 'Visible animated ocean actually draws')
  assert.ok(after.elapsed > before.elapsed, 'Water simulation advances')
  await screenshot('03-正午海洋后续帧.png')
  for (const [hour, filename] of [[17.7, '04-黄昏海洋.png'], [0, '05-夜间海洋.png'], [6.2, '06-清晨海洋.png']]) {
    await settings({ hour })
    await delay(300)
    await hideUi()
    await screenshot(filename)
  }
  await settings({ hour: 12, powerSave: true })
  const powerStart = await inspect(), powerTime = performance.now()
  await delay(4000)
  const powerEnd = await inspect(), powerMs = performance.now() - powerTime
  report.powerSave = { frames: powerEnd.frames - powerStart.frames, measuredMs: Math.round(powerMs), fps: Number(((powerEnd.frames - powerStart.frames) / powerMs * 1000).toFixed(2)), width: powerEnd.width, height: powerEnd.height }
  assert.ok(report.powerSave.fps <= 31.5, 'Power saving never exceeds 30fps scheduling tolerance')

  // A deterministic visibility event tests the component scheduler independently
  // of headless Chrome's platform-specific background throttling policy.
  await run(`Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'))`)
  const hiddenStart = await inspect()
  await delay(1100)
  const hiddenEnd = await inspect()
  assert.equal(hiddenEnd.frames, hiddenStart.frames, 'Hidden page schedules no ocean draws')
  await run(`delete document.hidden;document.dispatchEvent(new Event('visibilitychange'))`)
  await delay(350)
  const resumed = await inspect()
  assert.ok(resumed.frames > hiddenEnd.frames, 'Visible ocean resumes')
  report.visibility = { method: 'simulated document.hidden + real visibilitychange handler', hiddenDraws: hiddenEnd.frames - hiddenStart.frames, resumed: true, simulationJumpSeconds: Number((resumed.elapsed - hiddenEnd.elapsed).toFixed(3)) }

  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] })
  await delay(150)
  const reducedStart = await inspect()
  await delay(1100)
  const reducedEnd = await inspect()
  assert.equal(reducedEnd.frames, reducedStart.frames, 'Reduced motion is static')
  report.reducedMotion = { drawsWhileUnchanged: reducedEnd.frames - reducedStart.frames }
  await call('Emulation.setDeviceMetricsOverride', { width: 1480, height: 920, deviceScaleFactor: 1, mobile: false })
  await delay(250)
  const reducedResized = await inspect()
  assert.ok(reducedResized.frames > reducedEnd.frames, 'Reduced motion redraws after a real resize')
  assert.equal(reducedResized.elapsed, reducedEnd.elapsed, 'Resize must not advance the frozen wave phase')
  assert.ok(reducedResized.width !== reducedEnd.width || reducedResized.height !== reducedEnd.height, 'Canvas resized')
  report.reducedMotion.resizeRedraws = reducedResized.frames - reducedEnd.frames
  report.reducedMotion.resizeKeepsPhase = true
  await screenshot('09-减少动态缩放后.png')
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false })
  await call('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] })

  const extension = await run(`(() => { const gl=document.querySelector('.ocean-canvas').getContext('webgl');const ext=gl.getExtension('WEBGL_lose_context');window.__oceanLoss=ext;if(ext)ext.loseContext();return !!ext; })()`)
  assert.equal(extension, true, 'Context-loss extension available for lifecycle test')
  await until(() => run('document.querySelector(".ocean-canvas")?.dataset.state === "context-lost"'), 'Context loss handled')
  await screenshot('07-图形恢复前静态回退.png')
  await delay(150)
  await run('window.__oceanLoss.restoreContext()')
  await ready()
  const restoredStart = await inspect()
  await delay(600)
  const restoredEnd = await inspect()
  assert.ok(restoredEnd.frames > restoredStart.frames, 'Restored GL resumes drawing')
  report.contextRecovery = { lostHandled: true, restored: true, drawsAfterRestore: restoredEnd.frames - restoredStart.frames }
  await screenshot('08-图形恢复后.png')
  await settings({ hour: 12, powerSave: false })
  await call('Emulation.setDeviceMetricsOverride', { width: 2560, height: 1440, deviceScaleFactor: 1, mobile: false })
  await delay(400)
  await hideUi()
  await screenshot('10-海洋2560x1440.png')
  const highResolution = await inspect()
  report.highResolution = { viewportWidth: 2560, viewportHeight: 1440, renderWidth: highResolution.width, renderHeight: highResolution.height, pixelCap: highResolution.width * highResolution.height }
  report.blockedExternalRequests = blockedNetwork
  assert.deepEqual(errors, [])
  assert.deepEqual(blockedNetwork, [], 'Synthetic UI must never attempt production/external requests')
  report.status = 'passed'
} catch (error) {
  report.error = error.message
  if (call) await writeFile(path.join(output, 'failure.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64')).catch(() => {})
  process.exitCode = 1
} finally {
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2) + '\n')
  console.log(JSON.stringify(report))
  if (socket?.readyState === 1 && call) await Promise.race([call('Browser.close').catch(() => {}), delay(1000)])
  socket?.close()
  browser.kill()
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
}
