const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { createChannelBridge } = require('../electron/cetvia-channel-bridge.cjs')

const bridgeOk = { mode: 'reserved2', dshReady: true, socialV2Paused: false }
const gatewayOk = { status: 'ok', retcode: 0, data: { online: true, good: true } }
const origin = 'http://127.0.0.1:3100'

function fixture(t, { bundled = false } = {}) {
  const local = fs.mkdtempSync(path.join(os.tmpdir(), 'cetvia-bridge-check-'))
  const root = path.join(local, 'cetviabridge')
  fs.mkdirSync(path.join(root, 'state'), { recursive: true })
  const write = (file, obj) => fs.writeFileSync(file, JSON.stringify(obj))
  const config = path.join(root, 'config.json')
  if (bundled) {
    write(path.join(local, 'qq-connection.json'), { mode: 'bundled' })
    write(config, { port: 3100, oneBot: { accessToken: 'gateway-key' }, messaging: { provider: 'snowluma' } })
  } else {
    write(path.join(local, 'cetvia-config.json'), { mode: 'existing-bridge', existingBridge: { origin, bridgeConfig: config } })
    write(config, { consolePort: 3100, snowluma: { accessToken: 'gateway-key' } })
  }
  write(path.join(root, 'state', 'sessions.json'), { sessions: { private1: 'one', group1: 'two', group2: 'two' } })
  // Remove only the known fixture files and their now-empty directories.
  t.after(() => {
    fs.unlinkSync(path.join(root, 'state', 'sessions.json'))
    fs.rmdirSync(path.join(root, 'state'))
    fs.unlinkSync(config)
    fs.rmdirSync(root)
    fs.unlinkSync(path.join(local, bundled ? 'qq-connection.json' : 'cetvia-config.json'))
    fs.rmdirSync(local)
  })
  const calls = []
  const targets = new Map([
    ['/api/status', bridgeOk], ['/get_status', gatewayOk],
    ['/health', { service: 'cetviabridge', ready: true, dshReady: true }],
    ['/api/panel/snowluma', { ok: true, action: 'start' }],
  ])
  const ports = new Map([[3001, 'open'], [5099, 'closed'], [5100, 'closed']])
  let starts = 0
  const env = { local, externalAccess: async () => ({ origin, token: 'console-key' }),
    portState: async port => ports.get(port) ?? 'unknown',
    fetchImpl: async (url, options) => {
      const route = new URL(url).pathname
      calls.push({ route, ...options })
      const result = targets.get(route)
      if (result instanceof Error) throw result
      if (typeof result === 'number') return new Response(null, { status: result })
      return Response.json(result)
    }, qqManager: { start: async () => { starts++; return { bridgeHealthy: true } },
      snowlumaStart: async () => { starts++; return { snowlumaPhase: 'ready' } } },
    startExternal: async () => { starts++; return true } }
  return { adapter: createChannelBridge(env), env, config, write, calls, ports, targets, starts: () => starts }
}

function failure(code) { return Object.assign(new Error('fetch failed'), { cause: { code } }) }

test('turning off QQ removes gateway probes and repair from a selected chat bridge', async t => {
  const f = fixture(t)
  const adapter = createChannelBridge({ ...f.env, qqEnabled: () => false })
  const state = await adapter.inspect()
  assert.equal(state.bridge.state, 'ok')
  assert.equal(state.dsh.state, 'ok')
  assert.equal(state.gateway, null)
  assert.equal(await adapter.startGateway(), false)
  assert.deepEqual(f.calls.map(c => c.route), ['/api/status'])
})

test('disabled bundled integrations can check pairing without starting or visiting any QQ service', async t => {
  const f = fixture(t, { bundled: true })
  const adapter = createChannelBridge({ ...f.env, qqEnabled: () => false })
  const { createChannelConnection } = require('../electron/cetvia-channel-connection.cjs')
  const connection = createChannelConnection({ bridge: adapter, pairing: { async inspect(ids) {
    assert.deepEqual(ids, ['one', 'two'])
    return { state: 'ready', allowed: 2, total: 2 }
  } } })
  const result = await connection.execute('connect')
  assert.equal(result.ok, true)
  assert.deepEqual(result.checks.map(item => item.id), ['pairing'])
  assert.equal(await adapter.startBridge(), false)
  assert.equal(await adapter.startGateway(), false)
  assert.deepEqual(f.calls, [])
  assert.equal(f.starts(), 0)
})

test('checks live gateway status and deduplicated active sessions without starting anything', async t => {
  const f = fixture(t)
  const check = await f.adapter.inspect()
  assert.deepEqual([check.bridge.state, check.gateway.state, check.dsh.state], ['ok', 'ok', 'ok'])
  assert.deepEqual(check.mappedIds, ['one', 'two'])
  assert.equal(f.starts(), 0)
  assert.deepEqual(f.calls.map(c => c.route).sort(), ['/api/status', '/get_status'])
  assert.ok(f.calls.every(c => c.method === 'GET' && c.redirect === 'error'))
  assert.equal(f.calls.find(c => c.route === '/api/status').headers['x-agent-call'], '1')
  assert.equal(await f.adapter.startBridge(), false)
  assert.equal(await f.adapter.startGateway(), false)
  assert.equal(f.starts(), 0)
})

test('timeouts, login failures, stale upstream and already listening instances cannot start services', async t => {
  const f = fixture(t)
  for (const [route, value] of [['/get_status', 401], ['/get_status', { ...gatewayOk, data: { online: false } }],
    ['/get_status', { ...gatewayOk, data: { online: true, good: false } }], ['/get_status', failure('ECONNREFUSED')]]) {
    f.targets.set(route, value)
    assert.equal((await f.adapter.inspect()).gateway.state, 'error')
    assert.equal(await f.adapter.startGateway(), false)
  }
  for (const value of [401, 404, {}, failure('ETIMEDOUT')]) {
    f.targets.set('/api/status', value)
    assert.equal((await f.adapter.inspect()).bridge.state, 'error')
    assert.equal(await f.adapter.startBridge(), false)
  }
  assert.equal(f.starts(), 0)
  assert.ok(f.calls.every(c => c.method === 'GET'))
})

test('rechecks both listener ports and candidate web UI before invoking start on the external bridge', async t => {
  const f = fixture(t)
  f.targets.set('/get_status', failure('ECONNREFUSED'))
  f.ports.set(3001, 'closed')
  f.ports.set(5100, 'open')
  assert.equal((await f.adapter.inspect()).gateway.state, 'offline')
  assert.equal(await f.adapter.startGateway(), false)
  f.ports.set(5100, 'closed')
  assert.equal(await f.adapter.startGateway(), true)
  assert.deepEqual(f.calls.filter(c => c.method === 'POST').map(c => [c.route, c.body]),
    [['/api/panel/snowluma', JSON.stringify({ action: 'start' })]])
  f.targets.set('/api/status', failure('ECONNREFUSED'))
  assert.equal(await f.adapter.startGateway(), false)
  assert.equal(await f.adapter.startBridge(), true)
  assert.equal(f.starts(), 1)
})

test('retains bundled mode and calls its existing manager only when stopped', async t => {
  const f = fixture(t, { bundled: true })
  assert.equal((await f.adapter.inspect()).bridge.state, 'ok')
  f.targets.set('/health', failure('ECONNREFUSED'))
  assert.equal(await f.adapter.startBridge(), true)
  f.targets.set('/get_status', failure('ECONNREFUSED'))
  f.ports.set(3001, 'closed')
  assert.equal(await f.adapter.startGateway(), true)
  assert.equal(f.starts(), 2)
})

test('discards conflicting bridge configuration and remote OneBot addresses without sending credentials', async t => {
  const f = fixture(t)
  f.write(f.config, { consolePort: 3123 })
  assert.equal((await f.adapter.inspect()).bridge.state, 'error')
  assert.equal(f.calls.length, 0)
  f.write(f.config, { consolePort: 3100, snowluma: { httpUrl: 'https://invalid.example', accessToken: 'test-key' } })
  assert.equal((await f.adapter.inspect()).gateway.state, 'skipped')
  assert.deepEqual(f.calls.map(c => c.route), ['/api/status'])
})
