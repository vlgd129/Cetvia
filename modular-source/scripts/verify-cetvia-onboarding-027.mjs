import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

// Real compiled setup page + actual local onboarding backend. The only account,
// personality and bridge data in this script are synthetic acceptance fixtures.
const root = fileURLToPath(new URL('../', import.meta.url))
const installed = existsSync(path.join(root, 'app-core/chat/server.mjs')) || existsSync(path.join(root, 'tools/chat/server.mjs'))
const browserSandbox = !process.argv.includes('--no-browser-sandbox')
assert.ok(process.argv.slice(2).every(arg => arg === '--no-browser-sandbox'))
const outputBase = path.resolve(root, installed ? 'local/verification' : '../../outputs/Cetvia')
await mkdir(outputBase, { recursive: true })
const output = await mkdtemp(path.join(outputBase, 'onboarding027-'))
const require = createRequire(import.meta.url)
const { createCetviaOnboarding } = require(path.join(root, 'electron/cetvia-onboarding.cjs'))
const local = path.join(output, 'imported/local')
const skipLocal = path.join(output, 'blank/local')
const existingLocal = path.join(output, 'existing/local')
const bridgeFile = path.join(output, 'synthetic-bridge/config.json')
const bridgeText = JSON.stringify({ ownerQQ: '88004', consoleToken: 'synthetic-read-only-bridge-token' })
await mkdir(local, { recursive: true }); await mkdir(skipLocal, { recursive: true }); await mkdir(existingLocal, { recursive: true })
await mkdir(path.dirname(bridgeFile)); await writeFile(bridgeFile, bridgeText)
let origin
const create = directory => createCetviaOnboarding({ local: directory, fetchImpl: async (input, options) => {
  const url = new URL(input)
  assert.equal(url.origin, origin, 'Only the synthetic local bridge can be queried')
  assert.equal(url.pathname, '/api/panel/conn'); assert.equal(options.method, 'GET')
  return fetch(input, options)
} })
const imported = create(local); const skipped = create(skipLocal)
const existing = create(existingLocal)
let selected = imported
const fakePersona = '# 合成角色\n\n这份内容仅用于首启导入验收，属于临时资料。\n'
const calls = []
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture.invalid')
  if (url.pathname === '/api/panel/conn') {
    assert.equal(req.method, 'GET')
    assert.equal(req.headers['x-console-token'], 'synthetic-read-only-bridge-token')
    return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, bridge: true, dshReady: true }))
  }
  if (url.pathname.startsWith('/fixture/')) {
    try {
      assert.equal(req.method, 'POST')
      const chunks = []; let length = 0
      for await (const chunk of req) { length += chunk.length; if (length > 300000) throw Error('oversized'); chunks.push(chunk) }
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}')
      const action = url.pathname.slice('/fixture/'.length); calls.push(action)
      let result
      if (action === 'status') result = selected.status()
      else if (action === 'save') result = selected.save(body)
      else if (action === 'keep') result = selected.keepExisting(body)
      else if (action === 'persona') result = { ok: true, name: 'synthetic-persona.md', text: fakePersona }
      else if (action === 'probe') result = await selected.probe(body)
      else if (action === 'bridge') result = { ok: true, path: bridgeFile }
      else throw Error('Unexpected fixture endpoint')
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(result))
    } catch (error) { res.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: false, error: error.message })) }
    return
  }
  const relative = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
  if (!/^(index.html|icon.png|assets\/[A-Za-z0-9_.-]+)$/.test(relative)) return res.writeHead(404).end()
  try {
    const dist = path.join(root, installed ? 'verification-ui/dist' : 'dist')
    res.writeHead(200, { 'content-type': relative.endsWith('.js') ? 'text/javascript' : relative.endsWith('.css') ? 'text/css' : relative.endsWith('.png') ? 'image/png' : 'text/html' }).end(await readFile(path.join(dist, relative)))
  } catch { res.writeHead(404).end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
origin = 'http://127.0.0.1:' + server.address().port
const profile = path.join(output, 'profile'); await mkdir(profile)
const child = spawn(path.join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'), [
  '--headless=new', '--no-first-run', '--no-default-browser-check', '--disable-background-networking', '--disable-extensions',
  ...(!browserSandbox ? ['--no-sandbox'] : []), '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank',
], { windowsHide: true, stdio: 'ignore', env: { ...process.env, TEMP: profile, TMP: profile } })
let socket, call, run
const errors = []
async function until(check, message) {
  const end = Date.now() + 20000
  while (Date.now() < end) { const value = await check().catch(() => null); if (value) return value; await delay(25) }
  throw Error(message)
}
try {
  const port = await until(async () => Number((await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0]), 'Chrome startup')
  const pages = await fetch('http://127.0.0.1:' + port + '/json/list').then(response => response.json())
  socket = new WebSocket(pages.find(page => page.type === 'page').webSocketDebuggerUrl)
  await once(socket, 'open')
  let id = 0; const pending = new Map()
  socket.addEventListener('message', event => {
    const item = JSON.parse(event.data)
    if (item.method === 'Runtime.exceptionThrown') errors.push(item.params.exceptionDetails.exception?.description || item.params.exceptionDetails.text)
    const entry = pending.get(item.id); if (!entry) return
    pending.delete(item.id); item.error ? entry.reject(Error(item.error.message)) : entry.resolve(item.result)
  })
  call = (method, params = {}) => new Promise((resolve, reject) => { const sequence = ++id; pending.set(sequence, { resolve, reject }); socket.send(JSON.stringify({ id: sequence, method, params })) })
  run = async expression => { const result = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails)); return result.result.value }
  await call('Runtime.enable'); await call('Page.enable')
  await call('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false })
  await call('Page.addScriptToEvaluateOnNewDocument', { source: `
    const send=(action,body={})=>fetch('/fixture/'+action,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}).then(response=>response.json());
    window.cetvia={onboardingStatus:()=>send('status'),onboardingSave:input=>send('save',input),onboardingKeepExisting:input=>send('keep',input),
      onboardingPickPersona:()=>send('persona'),onboardingProbe:input=>send('probe',input),onboardingPickBridge:()=>send('bridge'),desktopShortcut:async()=>({ok:true}),
      consoleAccess:async()=>({ok:false,origin:'',reason:'当前不是本机桥接模式。'}),
      workspaceRead:async()=>({ok:true,page:'status'}),openChat:async()=>({ok:false,code:'SYNTHETIC_ACCEPTANCE'}),chatBounds:()=>{},hideChat:()=>{}};
  ` })
  await call('Page.navigate', { url: origin + '/#/setup' })
  await until(() => run('!!document.querySelector("[data-testid=setup-wizard]")'), 'First-run setup visible')
  const screenshot = async name => { await delay(170); await writeFile(path.join(output, name), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64')) }
  const fill = async (selector, value) => run(`(()=>{const input=document.querySelector(${JSON.stringify(selector)});if(!input)throw Error('Missing input');input.value=${JSON.stringify(value)};input.dispatchEvent(new Event('input',{bubbles:true}));input.dispatchEvent(new Event('change',{bubbles:true}))})()`)
  const click = async name => run(`document.querySelector('[data-testid='+${JSON.stringify(name)}+']').click()`)
  await screenshot('18-首次启动.png')
  await fill('[data-testid=setup-owner]', '88002'); await fill('[data-testid=setup-bot]', '88001')
  await click('setup-next')
  await until(() => run('!!document.querySelector("[data-testid=setup-mode-bundled]")'), 'Mode step')
  await click('setup-mode-bundled'); await screenshot('19-选择运行模式.png'); await click('setup-next')
  await until(() => run('!!document.querySelector("[data-testid=setup-pick-persona]")'), 'Persona step')
  await click('setup-pick-persona')
  await until(() => run('document.body.innerText.includes("synthetic-persona.md")'), 'Selected synthetic persona')
  await screenshot('20-导入合成人格卡.png'); await click('setup-save')
  await until(async () => imported.status().completed, 'Setup writes complete marker')
  await until(() => run('!!document.querySelector("[data-testid=setup-completed]")'), 'Completed page')
  assert.equal(await readFile(path.join(local, 'persona.md'), 'utf8'), fakePersona)
  assert.equal(JSON.parse(await readFile(path.join(local, 'cetvia-config.json'), 'utf8')).mode, 'bundled-dsh')
  await screenshot('21-向导完成.png')
  selected = skipped
  await call('Page.navigate', { url: origin + '/#/setup?new=1' }); await call('Page.reload')
  await until(() => run('!!document.querySelector("[data-testid=setup-owner]")'), 'Second blank setup')
  await fill('[data-testid=setup-owner]', '88003'); await click('setup-next')
  await until(() => run('!!document.querySelector("[data-testid=setup-mode-bundled]")'), 'Second mode step')
  await click('setup-mode-bundled'); await click('setup-next')
  await until(() => run('!!document.querySelector("[data-testid=setup-save]")'), 'Skip persona step')
  await click('setup-save'); await until(async () => skipped.status().completed, 'Setup without persona complete')
  const blankPersona = await readFile(path.join(skipLocal, 'persona.md'), 'utf8')
  assert.equal(blankPersona.includes('合成角色'), false)
  assert.equal(blankPersona.split('\n').every(line => !line || line.startsWith('#')), true)
  selected = existing
  await call('Page.navigate', { url: origin + '/#/setup?existing=1' }); await call('Page.reload')
  await until(() => run('!!document.querySelector("[data-testid=setup-owner]")'), 'Existing-bridge blank setup')
  await fill('[data-testid=setup-owner]', '88004'); await click('setup-next')
  await until(() => run('!!document.querySelector("[data-testid=setup-mode-existing]")'), 'Existing mode step')
  await click('setup-mode-existing'); await click('setup-pick-bridge'); await fill('[data-testid=setup-bridge-origin]', origin)
  await click('setup-probe')
  await until(() => run('document.body.innerText.includes("桥接和 DSH 已就绪")'), 'Actual synthetic bridge probe')
  await screenshot('22-已有桥接检测.png'); await click('setup-next')
  await until(() => run('!!document.querySelector("[data-testid=setup-save]")'), 'Existing identity choice')
  assert.equal(await run('!!document.querySelector("[data-testid=setup-pick-persona]")'), false, 'Existing bridge mode must not clone personality')
  await click('setup-save'); await until(async () => existing.status().completed, 'Existing bridge saved')
  const savedExisting = JSON.parse(await readFile(path.join(existingLocal, 'cetvia-config.json'), 'utf8'))
  assert.equal(savedExisting.mode, 'existing-bridge'); assert.equal(savedExisting.existingBridge.origin, origin)
  assert.equal(await readFile(bridgeFile, 'utf8'), bridgeText, 'Existing bridge config is never changed')
  assert.equal(existsSync(path.join(existingLocal, 'persona.md')), false, 'Existing personality is never copied')
  assert.deepEqual(errors, [])
  const report = { status: 'passed', environment: 'Compiled production setup page with actual local onboarding backend; synthetic identity only', browserSandbox,
    ownerSaved: true, selectedMode: 'bundled-dsh', syntheticPersonaImported: true, skipPersonaCreatesBlankTemplate: true,
    existingBridgeProbeAndSave: true, existingIdentityNotCopied: true,
    screenshots: ['18-首次启动.png','19-选择运行模式.png','20-导入合成人格卡.png','21-向导完成.png','22-已有桥接检测.png'], productionSendCalls: 0, rendererErrors: errors, calls }
  await writeFile(path.join(output, 'verification.json'), JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ ...report, output }))
} catch (error) {
  console.log(JSON.stringify({ error: error.message, errors, output, document: run ? await run('({url:location.href,text:document.body.innerText.slice(0,2000)})').catch(() => null) : null }))
  if (call) await writeFile(path.join(output, 'failure.png'), Buffer.from((await call('Page.captureScreenshot', { format: 'png' })).data, 'base64'))
  throw error
} finally {
  if (socket?.readyState === 1 && call) await Promise.race([call('Browser.close').catch(() => {}), delay(1000)])
  socket?.close(); child.kill(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve))
}
