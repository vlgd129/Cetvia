const assert = require('node:assert/strict')
const { fork } = require('node:child_process')
const { once, EventEmitter } = require('node:events')
const fs = require('node:fs/promises')
const { createServer } = require('node:http')
const path = require('node:path')
const test = require('node:test')
const { allowedPort, createCetviaQqManager, saveLocalJson } = require('../electron/cetvia-qq-manager.cjs')
const { readQqIntegration, createQqIntegration } = require('../cetviabridge/qq-integration.cjs')

const project = path.resolve(__dirname, '..')
const temp = path.resolve(process.env.CETVIA_TEST_TEMP || path.join(project, '.test-temp'))
const runtime = process.env.CETVIA_TEST_NODE_EXE ?? process.execPath
const probe = async input => ({ ...input, state: input.bridgeHealthy ? 'degraded' : 'idle' })
const noExternalAccess = async () => ({})

async function createFixture(t, { realCli = false } = {}) {
  await fs.mkdir(temp, { recursive: true })
  const parent = await fs.realpath(temp)
  assert.equal(path.relative(temp, parent), '')
  const packageRoot = await fs.mkdtemp(path.join(parent, 'cetvia-qq-manager-test-'))
  const local = path.join(packageRoot, 'local')
  const config = path.join(local, 'cetviabridge', 'config.json')
  const settings = path.join(local, 'qq-connection.json')
  const chatSettings = path.join(local, 'cetvia-config.json')
  const managers = []
  t.after(async () => {
    try {
      for (const manager of managers) await manager.close()
    } finally {
      const actual = await fs.realpath(packageRoot)
      assert.equal(path.dirname(actual), parent)
      assert.match(path.basename(actual), /^cetvia-qq-manager-test-[a-z\d]+$/i)
      await fs.rm(actual, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  if (realCli) {
    await Promise.all(['runtime', 'cetviabridge'].map(name => fs.mkdir(path.join(packageRoot, name))))
    await Promise.all([
      fs.copyFile(runtime, path.join(packageRoot, 'runtime', 'node.exe')),
      ...['cetviabridge.mjs', 'qq-actions.mjs', 'qq-integration.cjs', 'local-tools.mjs', 'memory.mjs', 'memory-path.cjs', 'media-library.mjs'].map(file =>
        fs.copyFile(path.join(project, 'cetviabridge', file), path.join(packageRoot, 'cetviabridge', file))),
    ])
  }
  return {
    config, settings, chatSettings, packageRoot, local,
    manager(options = {}) {
      const manager = createCetviaQqManager({
        packageRoot, local, probe, externalAccess: noExternalAccess, ...options,
      })
      managers.push(manager)
      return manager
    },
  }
}

async function json(file) {
  return JSON.parse(await fs.readFile(file, 'utf8'))
}

test('QQ integration migrates only explicitly enabled features of the selected bridge', async t => {
  const f = await createFixture(t)
  assert.equal(readQqIntegration(f.local), false)
  saveLocalJson(f.config, { ownerQQ: '12345', messaging: { provider: 'snowluma', selfHeal: true } })
  saveLocalJson(f.settings, { mode: 'bundled' })
  assert.equal(readQqIntegration(f.local), false)
  saveLocalJson(f.config, { messaging: { toolsEnabled: true } })
  assert.equal(readQqIntegration(f.local), true)
  const bridgeConfig = path.join(f.packageRoot, 'existing', 'config.json')
  saveLocalJson(f.chatSettings, { mode: 'existing-bridge', existingBridge: { origin: 'http://127.0.0.1:3100', bridgeConfig } })
  assert.equal(readQqIntegration(f.local), false)
  saveLocalJson(bridgeConfig, { consolePort: 3100, social: { enabled: true }, socialV2: { enabled: false } })
  assert.equal(readQqIntegration(f.local), false)
  saveLocalJson(bridgeConfig, { consolePort: 3100, socialV2: { enabled: true } })
  assert.equal(readQqIntegration(f.local), true)
  saveLocalJson(bridgeConfig, { consolePort: 3111, socialV2: { enabled: true } })
  assert.equal(readQqIntegration(f.local), false)
})

test('QQ opt-in survives a restart and gates status, actions and tools without clearing saved settings', async t => {
  const f = await createFixture(t)
  const original = { ownerQQ: '12345', messaging: { enabled: false, botQQ: '67890', provider: 'onebot' } }
  saveLocalJson(f.config, original)
  let probes = 0
  const integration = createQqIntegration({ local: f.local, save: saveLocalJson,
    initialize: () => manager.initialize(), suspend: () => manager.suspend() })
  const manager = f.manager({ isEnabled: integration.isEnabled, probe: async input => { probes++; return probe(input) } })
  assert.equal(await manager.start(), null)
  assert.equal(await manager.snowlumaStart(), null)
  assert.equal(await manager.setMode('bundled'), null)
  assert.equal(probes, 0)
  assert.deepEqual(await integration.setEnabled(true), { enabled: true })
  assert.equal((await manager.setMode('bundled')).mode, 'bundled')
  assert.equal(manager.settingsView().ownerQQ, original.ownerQQ)
  assert.equal(readQqIntegration(f.local), true)
  assert.deepEqual(await integration.setEnabled(false), { enabled: false })
  assert.equal(readQqIntegration(f.local), false)
  assert.equal(await manager.status(), null)
  assert.deepEqual(await manager.tool('sendPrivate', {}), { ok: false, error: 'CETVIA_QQ_TOOLS_DISABLED' })
  assert.deepEqual(await json(f.config), original)
  const keys = await fs.readdir(f.local)
  assert.ok(!keys.includes('snowluma-settings.json'))
  await Promise.all([integration.setEnabled(true), integration.setEnabled(false), integration.setEnabled(true)])
  assert.equal(integration.isEnabled(), true)
  assert.equal(manager.settingsView().ownerQQ, original.ownerQQ)
  assert.equal(readQqIntegration(f.local), true)
})

test('stop failures keep management available for retry, and invalid input cannot change the gate', async t => {
  const f = await createFixture(t)
  let succeed = false
  const integration = createQqIntegration({ local: f.local, save: saveLocalJson, initialize() {}, suspend: () => succeed })
  await integration.setEnabled(true)
  await assert.rejects(integration.setEnabled(false), /尚未退出/)
  assert.equal(readQqIntegration(f.local), true)
  await assert.rejects(integration.setEnabled('false'))
  succeed = true
  assert.deepEqual(await integration.setEnabled(false), { enabled: false })
})

test('disabling during start drains the request without launching a process or imposing cooldown', async t => {
  const f = await createFixture(t)
  const checkingPort = Promise.withResolvers()
  const available = Promise.withResolvers()
  const integration = createQqIntegration({ local: f.local, save: saveLocalJson,
    initialize: () => manager.initialize(), suspend: () => manager.suspend() })
  const manager = f.manager({ isEnabled: integration.isEnabled,
    portInUse() { checkingPort.resolve(); return available.promise },
    spawnBridge() { assert.fail('startup must be cancelled') } })
  await integration.setEnabled(true)
  await manager.setMode('bundled')
  const start = manager.start()
  await checkingPort.promise
  const stopping = integration.setEnabled(false)
  await Promise.resolve()
  available.resolve(false)
  assert.deepEqual(await stopping, { enabled: false })
  assert.equal(await start, null)
  assert.equal((await json(f.settings)).cooldownUntil, 0)
})

async function listen(handler = (_, response) => response.end('fixture')) {
  for (;;) {
    const server = createServer(handler)
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const port = server.address().port
    const close = () => new Promise((resolve, reject) => {
      server.close(error => error ? reject(error) : resolve())
      server.closeAllConnections()
    })
    if (allowedPort(port)) return { server, port, close }
    await close()
  }
}

async function freePort() {
  const listener = await listen()
  await listener.close()
  return listener.port
}

function trackFork() {
  const children = []
  return {
    children,
    spawnBridge(...args) {
      const child = fork(...args)
      children.push({ child, exited: once(child, 'exit') })
      return child
    },
  }
}

async function createBranch(fixture, manager, port) {
  assert.equal((await manager.setMode('bundled')).mode, 'bundled')
  assert.equal((await manager.setPort(port)).bridgePort, port)
  assert.equal((await json(fixture.config)).ownerQQ, '')
}

test('external is default and Start never starts it; setting bundled mode creates blank defaults', async t => {
  const fixture = await createFixture(t)
  const observations = []
  const manager = fixture.manager({
    async externalAccess() { return { origin: 'fixture origin' } },
    async probe(input) { observations.push(input); return probe(input) },
    spawnBridge() { assert.fail('external must not spawn a process') },
    portInUse() { assert.fail('external must not probe a local bridge port') },
  })
  assert.equal((await manager.status()).mode, 'external')
  assert.equal((await manager.start()).mode, 'external')
  assert.equal((await manager.stop()).mode, 'external')
  assert.deepEqual(observations[0], { mode: 'external', origin: 'fixture origin' })
  await assert.rejects(fs.access(fixture.config), { code: 'ENOENT' })

  const bundled = await manager.setMode('bundled')
  assert.equal(bundled.mode, 'bundled')
  assert.equal(bundled.bridgeOwned, false)
  assert.equal(bundled.bridgeHealthy, false)
  assert.deepEqual(await json(fixture.settings), { mode: 'bundled', cooldownUntil: 0 })
  const cfg = await json(fixture.config)
  assert.equal(cfg.port, 3100)
  assert.equal(cfg.ownerQQ, '')
  assert.deepEqual(cfg.whitelist, [])
  assert.equal(cfg.consoleToken, '')
  assert.deepEqual(cfg.dsh, { baseUrl: '' })
  assert.equal(cfg.messaging.enabled, false)
})

test('explicit existing chat bridge overrides prior bundled settings without changing either config', async t => {
  const fixture = await createFixture(t)
  await fs.mkdir(path.dirname(fixture.chatSettings), { recursive: true })
  const qqConfig = '{"mode":"bundled","cooldownUntil":0}\n'
  const chatConfig = '{"mode":"existing-bridge","existingBridge":{"origin":"http://127.0.0.1:3110"}}\n'
  await fs.writeFile(fixture.settings, qqConfig)
  await fs.writeFile(fixture.chatSettings, chatConfig)
  let externalReads = 0
  const manager = fixture.manager({
    async externalAccess() { externalReads++; return { origin: 'http://127.0.0.1:3110', mode: 'bundled' } },
    async probe(input) { return { state: 'connected', mode: input.mode, origin: input.origin } },
    portInUse() { throw Error('external must not probe the bundled port') },
    spawnBridge() { throw Error('external must not launch the bundled worker') },
  })
  assert.equal(manager.initialize(), null)
  assert.equal(manager.settingsView(), null)
  const status = await manager.status()
  assert.equal(status.mode, 'external')
  assert.equal(status.modeLocked, true)
  assert.equal(status.origin, 'http://127.0.0.1:3110')
  assert.match(status.modeNotice, /主连接配置/)
  const refused = await manager.setMode('bundled')
  assert.equal(refused.mode, 'external')
  assert.match(refused.message, /主连接配置/)
  assert.equal((await manager.start()).mode, 'external')
  assert.equal((await manager.configure({})).mode, 'external')
  assert.equal((await manager.setPort(3111)).mode, 'external')
  assert.equal((await manager.tool('sendPrivate', {})).error, 'CETVIA_QQ_TOOLS_DISABLED')
  assert.ok(externalReads >= 4)
  assert.equal(await fs.readFile(fixture.settings, 'utf8'), qqConfig)
  assert.equal(await fs.readFile(fixture.chatSettings, 'utf8'), chatConfig)
  await assert.rejects(fs.access(fixture.config), { code: 'ENOENT' })

  await fs.writeFile(fixture.chatSettings, '{"mode":"bundled-dsh"}\n')
  assert.equal((await manager.status()).mode, 'bundled')
  assert.ok(await json(fixture.config))
})

test('an occupied port is reported without spawning or stopping its listener', async t => {
  const foreign = await listen((_, response) => response.end('independent fixture'))
  t.after(foreign.close)
  const fixture = await createFixture(t)
  let launches = 0
  const manager = fixture.manager({ spawnBridge() { launches++; throw Error('unexpected spawn') } })
  await createBranch(fixture, manager, foreign.port)
  const result = await manager.start()
  assert.equal(launches, 0)
  assert.equal(result.bridgeOwned, false)
  assert.equal(result.cooldownUntil, null)
  assert.match(result.message, /端口 .*已被其他服务占用/)
  await manager.stop()
  const response = await fetch('http://127.0.0.1:' + foreign.port, { signal: AbortSignal.timeout(1500) })
  assert.equal(await response.text(), 'independent fixture')
})

test('the manager launches the actual CLI and only its owning instance can release the port', async t => {
  const fixture = await createFixture(t, { realCli: true })
  saveLocalJson(path.join(fixture.local, 'qq-integration.json'), { enabled: true })
  const { children, spawnBridge } = trackFork()
  const owner = fixture.manager({ spawnBridge })
  const stranger = fixture.manager({ spawnBridge })
  const port = await freePort()
  await createBranch(fixture, owner, port)
  const healthUrl = 'http://127.0.0.1:' + port + '/health'
  const health = () => fetch(healthUrl, { signal: AbortSignal.timeout(1500) })

  const start = owner.start()
  await owner.start()
  const running = await start
  assert.equal(children.length, 1)
  assert.equal(running.bridgeOwned, true)
  assert.equal(running.bridgeHealthy, true)
  assert.equal(running.dshReady, false)
  assert.match(running.message, /桥接已启动.*请填写/)
  assert.deepEqual(await (await health()).json(), {
    service: 'cetviabridge', ready: true, configured: false, messagingAvailable: false,
    toolsReady: false, sendingEnabled: false, selfHeal: true, qqIntegrationEnabled: true,
    dshReady: false, dshStatus: 'not-configured', oneBotReady: false, oneBotStatus: 'not-configured',
  })
  assert.equal((await stranger.stop()).bridgeOwned, false)
  assert.equal((await health()).status, 200)
  assert.equal((await owner.setMode('external')).mode, 'bundled')

  const stopped = await owner.stop()
  assert.equal(stopped.bridgeOwned, false)
  assert.equal(stopped.bridgeHealthy, false)
  assert.match(stopped.message, /已停止/)
  assert.deepEqual(await children[0].exited, [0, null])
  assert.equal(children[0].child.killed, false)
  await assert.rejects(health())
  const listener = createServer()
  listener.listen(port, '127.0.0.1')
  await once(listener, 'listening')
  await new Promise(resolve => listener.close(resolve))
})

test('closing a bridge before it is ready stops the child without imposing a cooldown', async t => {
  const fixture = await createFixture(t)
  for (const file of ['runtime/node.exe', 'cetviabridge/cetviabridge.mjs']) {
    const target = path.join(fixture.packageRoot, file)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.writeFile(target, 'test fixture, never executed')
  }
  const spawned = Promise.withResolvers()
  const messages = []
  const child = new EventEmitter()
  child.connected = true
  child.send = message => {
    messages.push(message.type)
    queueMicrotask(() => child.emit('exit', 0))
  }
  child.kill = () => assert.fail('graceful shutdown must be tried first')
  const manager = fixture.manager({
    portInUse: async () => false,
    health: async () => assert.fail('no readiness message was sent'),
    spawnBridge() { spawned.resolve(); return child },
  })
  await createBranch(fixture, manager, 3100)
  const starting = manager.start()
  await spawned.promise
  const closing = manager.close()
  assert.deepEqual(messages, ['cetviabridge:stop'])
  assert.equal(await closing, true)
  assert.equal((await starting).bridgeOwned, false)
  assert.equal((await json(fixture.settings)).cooldownUntil, 0)
  assert.equal(child.listenerCount('message'), 0)
})

test('a real CLI configuration failure persists a ten-minute cooldown across managers', async t => {
  const fixture = await createFixture(t, { realCli: true })
  const { children, spawnBridge } = trackFork()
  let now = 1_795_840_000_000
  const manager = fixture.manager({ clock: () => now, spawnBridge })
  const port = await freePort()
  await createBranch(fixture, manager, port)
  const valid = await json(fixture.config)
  await fs.writeFile(fixture.config, JSON.stringify({ ...valid, unsupportedField: true }))

  const failure = await manager.start()
  assert.equal(children.length, 1)
  assert.deepEqual(await children[0].exited, [1, null])
  assert.equal(failure.bridgeOwned, false)
  assert.match(failure.message, /启动失败.*10 分钟/)
  const deadline = now + 600_000
  assert.equal(failure.cooldownUntil, deadline)
  assert.equal((await json(fixture.settings)).cooldownUntil, deadline)

  const recreated = fixture.manager({ clock: () => now, spawnBridge })
  assert.equal((await recreated.status()).cooldownUntil, deadline)
  now = deadline - 1
  assert.equal((await recreated.start()).cooldownUntil, deadline)
  assert.equal(children.length, 1)
  await fs.writeFile(fixture.config, JSON.stringify(valid))

  now = deadline
  assert.equal((await recreated.start()).bridgeOwned, true)
  assert.equal(children.length, 2)
  assert.equal((await recreated.stop()).bridgeOwned, false)
  assert.deepEqual(await children[1].exited, [0, null])
})

async function snowFixture(t, { alreadyRunning = false, injected = false, loginStatus = 200, noSource = false } = {}) {
  const fixture = await createFixture(t)
  const directory = path.join(fixture.packageRoot, 'snowluma')
  const external = path.join(fixture.packageRoot, 'external-snow')
  for (const folder of noSource ? [] : [directory, external]) {
    await fs.mkdir(folder)
    await Promise.all([
      fs.writeFile(path.join(folder, 'index.mjs'), '// fixture only'),
      fs.writeFile(path.join(folder, 'node.exe'), 'fixture, never executed'),
      fs.writeFile(path.join(folder, 'package.json'), JSON.stringify({ name: '@snowluma/runtime', version: '2.2.1' })),
    ])
  }
  const qqExecutable = path.join(fixture.packageRoot, 'QQ.exe')
  await fs.writeFile(qqExecutable, 'fixture, never executed')
  let webui = alreadyRunning
  let hook = injected
  let qq = alreadyRunning ? [{ pid: 7001, parentPid: 50, path: qqExecutable, created: new Date(Date.now() - 20000).toISOString() }] : []
  const spawned = [], stopped = [], calls = []
  function child(pid, connected) {
    const result = new EventEmitter()
    Object.assign(result, { pid, connected, exitCode: null })
    result.kill = () => { result.exitCode = 0; result.emit('exit', 0); return true }
    result.send = input => { assert.equal(input, 'shutdown'); result.kill() }
    return result
  }
  const manager = fixture.manager({
    clock: () => 100000, snowTimeoutMs: 10, wait: () => Promise.resolve(),
    listQq: async () => qq,
    portInUse: async port => port === 5099 ? webui : port === 3000 || port === 3001 ? hook : false,
    spawnSnowluma(entry, args, options) {
      spawned.push({ kind: 'snow', entry, args, options })
      assert.equal(entry, path.join(directory, 'index.mjs'))
      assert.equal(options.cwd, path.join(fixture.local, 'snowluma'))
      assert.equal(options.env.SNOWLUMA_HOOK_AUTOLOAD, 'false')
      webui = true
      return child(6001, true)
    },
    spawnQq(file, args, options) {
      spawned.push({ kind: 'qq', file, args, options })
      qq = [{ pid: 7001, parentPid: 50, path: file, created: new Date().toISOString() },
        { pid: 7002, parentPid: 7001, path: file, created: new Date().toISOString() }]
      return child(7001, false)
    },
    stopQq: async row => { stopped.push(row.pid); qq = qq.filter(item => item.pid !== row.pid) },
    async snowFetch(url, request) {
      calls.push(new URL(url).pathname)
      assert.equal(new URL(url).origin, 'http://127.0.0.1:5099')
      if (url.endsWith('/api/login')) {
        assert.deepEqual(JSON.parse(request.body), { password: 'fixture-password-only' })
        return Response.json(loginStatus === 200 ? { success: true, token: 'fixture-session-token-only' } : {}, { status: loginStatus })
      }
      assert.equal(request.headers['x-snowluma-token'], 'fixture-session-token-only')
      const process = { pid: 7001, injected: hook, loggedIn: true, connected: hook, uin: '900001' }
      if (url.endsWith('/api/processes')) return Response.json({ list: [process] })
      assert.equal(new URL(url).pathname, '/api/processes/7001/load')
      hook = true
      return Response.json({ success: true, process: { ...process, injected: true, connected: true } })
    },
  })
  await manager.setMode('bundled')
  await manager.snowlumaConfigure({ snowlumaDir: external, qqExecutable, webuiPassword: 'fixture-password-only' })
  return { ...fixture, manager, directory, external, spawned, stopped, calls }
}

test('SnowLuma chooses the package source and starts one QQ; it stops only its recorded processes', async t => {
  const fixture = await snowFixture(t)
  const { manager, spawned, stopped } = fixture
  assert.equal(manager.snowlumaSettings().source, 'bundled')
  assert.equal(manager.snowlumaSettings().directory, fixture.directory)
  assert.equal(manager.snowlumaSettings().passwordSaved, true)
  assert.doesNotMatch(JSON.stringify(manager.snowlumaSettings()), /fixture-password/)
  const first = manager.snowlumaStart()
  await manager.snowlumaStart()
  const ready = await first
  assert.equal(ready.injectionConfirmed, true)
  assert.equal(ready.snowlumaPhase, 'ready')
  assert.equal(ready.snowlumaOwned, true)
  assert.equal(ready.qqOwned, true)
  assert.deepEqual(spawned.map(row => row.kind), ['snow', 'qq'])
  assert.equal(fixture.calls.filter(route => route.endsWith('/load')).length, 1)
  await manager.snowlumaStart()
  assert.equal(spawned.length, 2, 'repeated connect must reuse both existing processes')
  assert.equal(fixture.calls.filter(route => route.endsWith('/load')).length, 1, 'existing injection must not be repeated')
  const stoppedStatus = await manager.snowlumaStop()
  assert.deepEqual(stopped, [7002, 7001])
  assert.equal(stoppedStatus.qqOwned, false)
  assert.equal(stoppedStatus.snowlumaOwned, false)
})

test('existing SnowLuma and QQ are reused without ownership or duplicate injection', async t => {
  const fixture = await snowFixture(t, { alreadyRunning: true, injected: true })
  const ready = await fixture.manager.snowlumaStart()
  assert.equal(ready.injectionConfirmed, true)
  assert.equal(ready.snowlumaOwned, false)
  assert.equal(ready.qqOwned, false)
  await fixture.manager.stop()
  await fixture.manager.snowlumaStop()
  assert.deepEqual(fixture.spawned, [])
  assert.deepEqual(fixture.stopped, [])
  assert.ok(!fixture.calls.some(route => route.endsWith('/load')))
})

test('SnowLuma authentication failure gives an actionable message and persistent cooldown', async t => {
  const fixture = await snowFixture(t, { alreadyRunning: true, loginStatus: 401 })
  const result = await fixture.manager.snowlumaStart()
  assert.match(result.message, /401.*密码/)
  assert.equal(result.snowlumaCooldownUntil, 700000)
  assert.equal((await json(path.join(fixture.local, 'snowluma-settings.json'))).cooldownUntil, 700000)
  await fixture.manager.snowlumaStart()
  assert.deepEqual(fixture.calls, ['/api/login'])
  assert.deepEqual(fixture.spawned, [])
})

test('SnowLuma falls back to an external source and missing runtime leads to install guidance', async t => {
  const fixture = await snowFixture(t)
  await fs.rename(fixture.directory, path.join(fixture.packageRoot, 'disabled-snow'))
  assert.equal(fixture.manager.snowlumaSettings().source, 'external')
  assert.equal(fixture.manager.snowlumaSettings().directory, fixture.external)
  await fs.rename(fixture.external, path.join(fixture.packageRoot, 'disabled-external'))
  const result = await fixture.manager.snowlumaStart()
  assert.equal(result.snowlumaSource, 'missing')
  assert.match(result.message, /自行下载.*书面授权/)
  assert.deepEqual(fixture.spawned, [])
})

test('existing-bridge refuses SnowLuma mutations and never contacts its WebUI', async t => {
  const fixture = await snowFixture(t)
  await fs.writeFile(fixture.chatSettings, JSON.stringify({ mode: 'existing-bridge', existingBridge: { origin: 'http://127.0.0.1:3110' } }))
  const before = await fs.readFile(path.join(fixture.local, 'snowluma-settings.json'), 'utf8')
  await fixture.manager.snowlumaConfigure({ snowlumaDir: '', qqExecutable: '', webuiPassword: 'different-password' })
  await fixture.manager.snowlumaStart()
  assert.equal(await fs.readFile(path.join(fixture.local, 'snowluma-settings.json'), 'utf8'), before)
  assert.deepEqual(fixture.calls, [])
  assert.deepEqual(fixture.spawned, [])
})
