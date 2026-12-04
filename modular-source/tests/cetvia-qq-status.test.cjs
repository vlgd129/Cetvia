const assert = require('node:assert/strict')
const test = require('node:test')
const { createCetviaQqStatusProbe } = require('../electron/cetvia-qq-status.cjs')

const action = data => Response.json({ status: 'ok', retcode: 0, data })

test('bundled status checks only fixed loopback ports and sanitized read-only OneBot results', async () => {
  const checks = []
  const calls = []
  let tick = 0
  const probe = createCetviaQqStatusProbe({
    checkPort: port => { checks.push(port); return port !== 5099 },
    countProcesses: () => 2,
    countSnowluma: () => 1,
    clock: () => tick++ * 14,
    async fetchImpl(url, options) {
      calls.push([url, options.method, options.headers.Authorization, options.redirect])
      if (url.endsWith('/get_login_info')) return action({ user_id: 810061, nickname: '\n小鲸\u202e  ' })
      return action([{ user_id: 987654321, nickname: '私人联系人' }])
    },
  })
  const status = await probe({
    mode: 'bundled', bridgePort: 34100, bridgeHealthy: true, bridgeOwned: true, qqOwned: false, oneBotToken: 'fixture-onebot',
  })
  assert.deepEqual(checks, [3000, 3001, 5099, 5100])
  assert.deepEqual(calls, [
    ['http://127.0.0.1:3000/get_login_info', 'GET', 'Bearer fixture-onebot', 'error'],
    ['http://127.0.0.1:3000/get_friend_list', 'GET', 'Bearer fixture-onebot', 'error'],
  ])
  assert.deepEqual(status, {
    mode: 'bundled', state: 'connected', qqProcessCount: 2, webUiPortOpen: true, webUiPort: 5100,
    oneBotHttpOpen: true, oneBotWsOpen: true, nickname: '小鲸',
    loginLatencyMs: 14, friendListLatencyMs: 14, bridgePort: 34100,
    bridgeHealthy: true, bridgeOwned: true, qqOwned: false, dshReady: null,
    busy: false, message: null, cooldownUntil: null,
    qqLoggedIn: true, qqUserId: '810061', snowlumaProcessCount: 1,
  })
  assert.doesNotMatch(JSON.stringify(status), /987654321|私人联系人|fixture-onebot/)
})

test('bundled probe distinguishes no listeners, auth failure, and clear QQ login requirement', async () => {
  const noListeners = createCetviaQqStatusProbe({
    checkPort: () => false, countProcesses: () => 0, fetchImpl: () => assert.fail('should not fetch'),
  })
  assert.equal((await noListeners({ mode: 'bundled' })).state, 'idle')

  let response
  const probe = createCetviaQqStatusProbe({
    checkPort: port => port === 3000, countProcesses: () => 1,
    async fetchImpl(url, options) {
      assert.match(url, /get_login_info$/)
      assert.equal(options.headers.Authorization, undefined, 'console token must not reach OneBot')
      return response
    },
  })
  response = Response.json({}, { status: 401 })
  const unauthorized = await probe({ mode: 'bundled', token: 'console-token' })
  assert.equal(unauthorized.state, 'degraded')
  assert.match(unauthorized.message, /鉴权失败/)
  response = Response.json({ status: 'failed', retcode: 100, message: 'QQ 尚未登录，upstream confidential' })
  const loggedOut = await probe({ mode: 'bundled' })
  assert.equal(loggedOut.state, 'login-required')
  assert.equal(loggedOut.message, '请在 QQ 客户端完成登录。')
  assert.equal(loggedOut.friendListLatencyMs, null)
  assert.doesNotMatch(JSON.stringify(loggedOut), /upstream confidential/)
})

test('external probe loads the three real panel contracts concurrently and never probes OneBot directly', async () => {
  const calls = []
  let resolveCalls
  let countReads = 0
  const allStarted = new Promise(resolve => { resolveCalls = resolve })
  const probe = createCetviaQqStatusProbe({
    checkPort: () => assert.fail('external status must not inspect ports'),
    countProcesses: () => { countReads++; return 6 },
    async fetchImpl(url, options) {
      calls.push([url, options.method, options.headers['x-console-token'], options.redirect])
      if (calls.length === 3) resolveCalls()
      await allStarted
      if (url.endsWith('/snowluma')) return Response.json({ ok: true, processes: 2, http3000: true, ws3001: true, webuiPort: 5099, connected: true })
      if (url.endsWith('/conn')) return Response.json({ ok: true, bridge: true, dshReady: true,
        snowluma: { connected: true, selfUserId: '810061' }, token: 'other-secret', role: 'private-role' })
      return Response.json({ ok: true, health: { total: 91, persona: 42, ledgerOut: 'private-ledger' },
        starmap: { memories: 500 }, backups: [{ name: 'private-log' }] })
    },
  })
  const status = await probe({
    mode: 'external', origin: 'http://127.0.0.1:3100/', token: 'fixture-console',
    bridgeOwned: true, qqOwned: true, busy: true, cooldownUntil: 42,
  })
  assert.deepEqual(calls, ['snowluma', 'conn', 'health'].map(endpoint =>
    ['http://127.0.0.1:3100/api/panel/' + endpoint, 'GET', 'fixture-console', 'error']))
  assert.equal(countReads, 1)
  assert.equal(status.state, 'connected')
  assert.equal(status.bridgeHealthy, true)
  assert.equal(status.bridgeReachable, true)
  assert.equal(status.dshReady, true)
  assert.equal(status.qqProcessCount, 6)
  assert.equal(status.snowlumaProcessCount, 2)
  assert.equal(status.qqLoggedIn, true)
  assert.equal(status.qqUserId, '810061')
  assert.equal(status.nickname, null)
  assert.equal(status.oneBotHttpOpen, true)
  assert.equal(status.oneBotWsOpen, true)
  assert.equal(status.webUiPort, 5099)
  assert.equal(status.webUiPortOpen, true)
  assert.equal(status.memoryCount, 91)
  assert.equal(status.starmapMemoryCount, 500)
  assert.equal(typeof status.bridgeRttMs, 'number')
  assert.deepEqual(status.diagnostics, [])
  assert.equal(status.friendListLatencyMs, null)
  assert.equal(status.bridgeOwned, false)
  assert.equal(status.qqOwned, false)
  assert.equal(status.busy, false)
  assert.equal(status.cooldownUntil, null)
  assert.doesNotMatch(JSON.stringify(status), /fixture-console|other-secret|private-role|private-ledger|private-log/)
})

test('external rejects unsafe addresses and reveals no response content on malformed/auth errors', async () => {
  let calls = 0
  let failAuth = false
  const probe = createCetviaQqStatusProbe({
    countProcesses: () => null,
    async fetchImpl() {
      calls++
      if (failAuth) return Response.json({ error: 'auth secret' }, { status: 403 })
      return new Response('<h1>other page secret</h1>', { headers: { 'content-type': 'text/html' } })
    },
  })
  for (const origin of [
    'http://127.0.0.1:3100/@elsewhere', 'https://127.0.0.1:3100',
    'http://127.0.0.1:3100/?x=stuff', 'http://127.0.0.2:3100', 'http://localhost:3100',
  ]) {
    const result = await probe({ mode: 'external', origin, token: 'safe-looking' })
    assert.equal(result.bridgeHealthy, null)
    assert.equal(result.state, 'idle')
  }
  const input = { mode: 'external', origin: 'http://127.0.0.1:3100' }
  assert.match((await probe(input)).message, /访问令牌/)
  assert.equal(calls, 0)
  const malformed = await probe({ ...input, token: 'safe-looking' })
  assert.equal(malformed.state, 'degraded')
  assert.equal(malformed.bridgeHealthy, false)
  assert.doesNotMatch(JSON.stringify(malformed), /other page secret/)
  failAuth = true
  const denied = await probe({ ...input, token: 'safe-looking' })
  assert.equal(denied.state, 'degraded')
  assert.equal(denied.bridgeReachable, true)
  assert.equal(denied.qqLoggedIn, null)
  assert.match(denied.message, /鉴权失败/)
  assert.doesNotMatch(JSON.stringify(denied), /auth secret/)
})

test('external reports partial results, unknowns and confirmed unhealthy conditions independently', async () => {
  let available = true
  let gateway = { ok: true, processes: 0, http3000: true, ws3001: true, webuiPort: 0, connected: true }
  let health = Response.json({ ok: true, health: null, starmap: { memories: 73 } })
  const probe = createCetviaQqStatusProbe({
    countProcesses: () => { throw Error('private-process-error') },
    async fetchImpl(url) {
      if (url.endsWith('/snowluma')) return Response.json(gateway)
      if (url.endsWith('/conn')) return available
        ? Response.json({ ok: true, bridge: true, dshReady: false, snowluma: { connected: false } })
        : Response.json({ error: 'secret upstream detail' }, { status: 401 })
      return health.clone()
    },
  })
  const origin = { mode: 'external', origin: 'http://127.0.0.1:3100', token: 'fixture-console' }
  const loggedOut = await probe(origin)
  assert.equal(loggedOut.state, 'login-required')
  assert.equal(loggedOut.qqLoggedIn, false)
  assert.equal(loggedOut.dshReady, false)
  assert.equal(loggedOut.webUiPort, null)
  assert.equal(loggedOut.webUiPortOpen, false)
  assert.equal(loggedOut.snowlumaProcessCount, 0)
  assert.equal(loggedOut.qqProcessCount, null)
  assert.equal(loggedOut.memoryCount, null)
  assert.equal(loggedOut.starmapMemoryCount, 73)
  assert.match(loggedOut.message, /尚未确认 QQ 登录/)
  available = false
  gateway = { ...gateway, http3000: false, ws3001: null, connected: false, webuiPort: '5099' }
  health = Response.json({ ok: true, health: { total: 0 } })
  const partial = await probe(origin)
  assert.equal(partial.state, 'degraded')
  assert.equal(partial.bridgeHealthy, true)
  assert.equal(partial.qqLoggedIn, null)
  assert.equal(partial.dshReady, null)
  assert.equal(partial.oneBotHttpOpen, false)
  assert.equal(partial.oneBotWsOpen, null)
  assert.equal(partial.webUiPortOpen, null)
  assert.equal(partial.memoryCount, 0)
  assert.match(partial.diagnostics.join('\n'), /连接状态鉴权失败[\s\S]+3000 未监听[\s\S]+完整的 OneBot 端口状态/)
  assert.doesNotMatch(JSON.stringify(partial), /private-process-error|secret upstream detail/)
})

test('external connection refusal is distinct from timeout and an unexpected response', async () => {
  const failure = code => Object.assign(new TypeError('hidden network detail'), { cause: { code } })
  let reason = failure('ECONNREFUSED')
  const probe = createCetviaQqStatusProbe({ countProcesses: () => 4, async fetchImpl() { throw reason } })
  const input = { mode: 'external', origin: 'http://127.0.0.1:3100', token: 'fixture-console' }
  const refused = await probe(input)
  assert.equal(refused.bridgeReachable, false)
  assert.equal(refused.bridgeHealthy, false)
  assert.equal(refused.qqProcessCount, 4)
  assert.equal(refused.oneBotHttpOpen, null)
  assert.match(refused.message, /3100 未监听/)
  reason = failure('UND_ERR_CONNECT_TIMEOUT')
  const timeout = await probe(input)
  assert.equal(timeout.bridgeReachable, null)
  assert.match(timeout.message, /响应超时/)
  assert.doesNotMatch(timeout.message, /未监听/)
  reason = failure('ECONNRESET')
  const offline = await probe(input)
  assert.equal(offline.bridgeReachable, null)
  assert.match(offline.message, /暂时无法连接/)
  assert.doesNotMatch(offline.message, /未监听|hidden network detail/)
})
