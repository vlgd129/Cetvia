const { execFile } = require('node:child_process')
const { connect } = require('node:net')
const path = require('node:path')
const { performance } = require('node:perf_hooks')
const { promisify } = require('node:util')

const execute = promisify(execFile)
const HOST = '127.0.0.1'
const HTTP_PORT = 3000
const WS_PORT = 3001
const WEB_UI_PORTS = [5099, 5100]
const TIMEOUT_MS = 2500
const EXTERNAL_TIMEOUT_MS = 12000
const EXTERNAL_ROUTES = ['/api/panel/snowluma', '/api/panel/conn', '/api/panel/health']
const MAX_ACTION_BYTES = 4 * 1024 * 1024
const SAFE_TOKEN = /^[\x21-\x7e]{1,512}$/
const USER_ID = /^[1-9]\d{0,15}$/

function portNumber(value) {
  return Number.isInteger(value) && value >= 1024 && value <= 65535
}

function loopbackOrigin(value) {
  const match = typeof value === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/.exec(value)
  const port = match && Number(match[1])
  return portNumber(port) ? 'http://' + HOST + ':' + port : null
}

function elapsed(clock, start) {
  return Math.max(0, Math.round(clock() - start))
}

function safeNickname(value) {
  if (typeof value !== 'string') return null
  return Array.from(value.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').trim())
    .slice(0, 80).join('') || null
}

const countOrNull = value => Number.isSafeInteger(value) && value >= 0 ? value : null
const booleanOrNull = value => typeof value === 'boolean' ? value : null

function requestFailure(error) {
  if (error?.name === 'TimeoutError' || ['ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_BODY_TIMEOUT'].includes(error?.code ?? error?.cause?.code)) return 'timeout'
  return (error?.code ?? error?.cause?.code) === 'ECONNREFUSED' ? 'refused' : 'unavailable'
}

const denied = reply => reply.status === 401 || reply.status === 403
const panel = reply => reply.status === 200 && reply.body?.ok === true ? reply.body : null

function externalDetail(reply, label) {
  if (denied(reply)) return label + '鉴权失败，请核对外部桥接访问令牌。'
  if (reply.failure === 'timeout') return label + '读取超时，请检查本机桥接是否繁忙。'
  return label + '暂不可用，请刷新或查看本机桥接日志。'
}

function probeTcp(port) {
  return new Promise(resolve => {
    const socket = connect({ host: HOST, port, timeout: TIMEOUT_MS })
    const finish = open => {
      socket.destroy()
      resolve(open)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
    socket.once('timeout', () => finish(false))
  })
}

async function listQqProcesses() {
  if (process.platform !== 'win32') return null
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const { stdout } = await execute(shell, [
    '-NoProfile', '-NonInteractive', '-Command', "@(Get-Process -Name 'QQ' -ErrorAction SilentlyContinue).Count"
  ], { encoding: 'utf8', windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 4096 })
  const value = stdout.trim()
  return /^\d{1,6}$/.test(value) ? Number(value) : null
}

async function countSnowlumaProcesses(directory) {
  if (process.platform !== 'win32' || typeof directory !== 'string' || !path.isAbsolute(directory) || !directory) return null
  const shell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = "$target=Join-Path $env:CETVIA_SNOW_SOURCE 'index.mjs';" +
    "@((Get-CimInstance Win32_Process -Filter \"Name='node.exe'\") | Where-Object {" +
    "$_.CommandLine -and $_.CommandLine.IndexOf($target,[StringComparison]::OrdinalIgnoreCase) -ge 0}).Count"
  const { stdout } = await execute(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8', windowsHide: true, timeout: TIMEOUT_MS, maxBuffer: 4096,
    env: { ...process.env, CETVIA_SNOW_SOURCE: directory },
  })
  return /^\d{1,6}$/.test(stdout.trim()) ? Number(stdout.trim()) : null
}

async function jsonBody(response, limit) {
  if (!response.body || !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) {
    void response.body?.cancel().catch(() => {})
    return null
  }
  const reader = response.body.getReader()
  try {
    const chunks = []
    let size = 0
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > limit) return null
      chunks.push(value)
    }
    return JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function createCetviaQqStatusProbe({
  fetchImpl = fetch, checkPort = probeTcp, countProcesses = listQqProcesses, clock = () => performance.now(),
  countSnowluma = countSnowlumaProcesses,
} = {}) {
  async function getJson(url, headers, limit, timeout = TIMEOUT_MS) {
    const start = clock()
    let status = null
    try {
      const response = await fetchImpl(url, {
        method: 'GET', headers: { accept: 'application/json', ...headers },
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(timeout),
      })
      status = response.status
      if (!response.ok) {
        void response.body?.cancel().catch(() => {})
        return { status: response.status }
      }
      const body = await jsonBody(response, limit)
      return { status: response.status, body, latency: elapsed(clock, start) }
    } catch (error) {
      return { status, failure: requestFailure(error) }
    }
  }

  async function external(input, result) {
    const target = loopbackOrigin(input.origin)
    if (!target) return { ...result, message: '请配置外部桥接的本机地址。' }
    result.bridgePort = Number(new URL(target).port)
    if (typeof input.token !== 'string' || !SAFE_TOKEN.test(input.token)) {
      return { ...result, state: 'degraded', message: '请填写外部桥接的访问令牌。' }
    }
    const headers = { 'x-console-token': input.token }
    const [localCount, snowlumaReply, connReply, healthReply] = await Promise.all([
      Promise.resolve().then(countProcesses).catch(() => null),
      ...EXTERNAL_ROUTES.map(route => getJson(target + route, headers, 64 * 1024, EXTERNAL_TIMEOUT_MS)),
    ])
    const replies = [snowlumaReply, connReply, healthReply]
    const snowluma = panel(snowlumaReply)
    const connBody = panel(connReply)
    const conn = connBody?.bridge === true ? connBody : null
    const health = panel(healthReply)
    const foundHttp = replies.some(reply => reply.status !== null)
    const refused = replies.every(reply => reply.failure === 'refused')
    const bridgeReachable = foundHttp ? true : refused ? false : null
    const bridgeHealthy = Boolean(snowluma || conn || health)
    const oneBotHttpOpen = booleanOrNull(snowluma?.http3000)
    const oneBotWsOpen = booleanOrNull(snowluma?.ws3001)
    const webUiPort = WEB_UI_PORTS.includes(snowluma?.webuiPort) ? snowluma.webuiPort : null
    const webUiPortOpen = webUiPort !== null ? true : snowluma?.webuiPort === 0 ? false : null
    const qqLoggedIn = booleanOrNull(conn?.snowluma?.connected)
    const dshReady = booleanOrNull(conn?.dshReady)
    const memoryCount = countOrNull(health?.health?.total)
    const starmapMemoryCount = countOrNull(health?.starmap?.memories)
    const qqUserId = conn?.snowluma?.selfUserId
    const numericUser = typeof qqUserId === 'string' || Number.isSafeInteger(qqUserId) ? String(qqUserId) : null
    const state = qqLoggedIn === true && oneBotHttpOpen === true && oneBotWsOpen === true ? 'connected' :
      qqLoggedIn === false && oneBotHttpOpen === true && oneBotWsOpen === true ? 'login-required' : 'degraded'
    const diagnostics = []
    if (replies.every(denied)) diagnostics.push('外部桥接鉴权失败，请核对访问令牌。')
    else if (refused) diagnostics.push('外部桥接端口 ' + result.bridgePort + ' 未监听，请启动原有桥接。')
    else if (!bridgeHealthy && replies.some(reply => reply.failure === 'timeout')) {
      diagnostics.push('外部桥接响应超时，请检查桥接是否繁忙或卡住。')
    } else if (!bridgeHealthy && !foundHttp) diagnostics.push('外部桥接暂时无法连接，请检查地址和桥接运行状态。')
    else {
      if (!conn) diagnostics.push(externalDetail(connReply, '外部桥接连接状态'))
      if (!snowluma) diagnostics.push(externalDetail(snowlumaReply, 'SnowLuma 网关状态'))
      if (oneBotHttpOpen === false) diagnostics.push('OneBot HTTP 3000 未监听，请检查 SnowLuma 的 HTTP 配置。')
      if (oneBotWsOpen === false) diagnostics.push('OneBot WebSocket 3001 未监听，请检查 SnowLuma 的连接设置。')
      if (snowluma && (oneBotHttpOpen === null || oneBotWsOpen === null)) diagnostics.push('SnowLuma 没有返回完整的 OneBot 端口状态。')
      if (qqLoggedIn === false) diagnostics.push('桥接尚未确认 QQ 登录，请在 QQ 中核对登录并检查 SnowLuma 的进程注入。')
      else if (conn && qqLoggedIn === null) diagnostics.push('桥接未返回 QQ 登录状态，请检查 QQ 和 SnowLuma。')
      if (dshReady === false) diagnostics.push('桥接已响应，DSH 会话尚未就绪。')
      if (webUiPortOpen === false) diagnostics.push('SnowLuma WebUI 未监听，请在协议端检查 WebUI 设置。')
      if (!health) diagnostics.push(externalDetail(healthReply, '记忆健康状态'))
      else if (memoryCount === null) diagnostics.push('桥接未返回可用的记忆条数，请查看原控制台的维护页。')
    }
    return {
      ...result, state, bridgeReachable, bridgeHealthy, dshReady, oneBotHttpOpen, oneBotWsOpen, webUiPort, webUiPortOpen,
      qqProcessCount: countOrNull(localCount), snowlumaProcessCount: countOrNull(snowluma?.processes), qqLoggedIn,
      qqUserId: qqLoggedIn === true && USER_ID.test(numericUser ?? '') && Number.isSafeInteger(Number(numericUser)) ? numericUser : null,
      nickname: qqLoggedIn === true ? safeNickname(conn?.snowluma?.nickname) : null,
      memoryCount, starmapMemoryCount, bridgeRttMs: conn ? connReply.latency : null,
      diagnostics, message: diagnostics[0] ?? result.message,
    }
  }

  async function bundled(input, result) {
    const check = port => Promise.resolve().then(() => checkPort(port)).then(value => value === true, () => false)
    const [count, snowCount, http, ws, web5099, web5100] = await Promise.all([
      Promise.resolve().then(() => countProcesses()).catch(() => null),
      Promise.resolve().then(() => countSnowluma(input.snowlumaDirectory)).catch(() => null),
      check(HTTP_PORT), check(WS_PORT), ...WEB_UI_PORTS.map(check),
    ])
    Object.assign(result, {
      qqProcessCount: Number.isSafeInteger(count) && count >= 0 ? count : null,
      snowlumaProcessCount: countOrNull(snowCount), qqLoggedIn: null, qqUserId: null,
      webUiPortOpen: web5099 || web5100,
      webUiPort: web5099 ? 5099 : web5100 ? 5100 : null,
      oneBotHttpOpen: http, oneBotWsOpen: ws,
    })
    if (!http) {
      if (count === 0 && !ws && !web5099 && !web5100) return { ...result, message: '尚未检测到 QQ 或 OneBot 服务。' }
      return { ...result, state: 'degraded', message: 'OneBot HTTP 端口未就绪。' }
    }
    const oneBotToken = input.oneBotToken
    if (oneBotToken !== undefined && oneBotToken !== '' && (typeof oneBotToken !== 'string' || !SAFE_TOKEN.test(oneBotToken))) {
      return { ...result, state: 'degraded', message: 'OneBot 访问令牌格式不正确。' }
    }
    const headers = oneBotToken ? { Authorization: 'Bearer ' + oneBotToken } : {}
    const oneBot = 'http://' + HOST + ':' + HTTP_PORT
    const login = await getJson(oneBot + '/get_login_info', headers, 64 * 1024)
    if (login.status === 401 || login.status === 403) {
      return { ...result, state: 'degraded', message: 'OneBot 鉴权失败，请核对访问令牌。' }
    }
    const loginData = login.body?.data
    if (login.status === 200 && login.body?.status === 'ok' && login.body.retcode === 0 &&
        loginData && !Array.isArray(loginData) && USER_ID.test(String(loginData.user_id ?? '')) &&
        Number.isSafeInteger(Number(loginData.user_id))) {
      const friends = await getJson(oneBot + '/get_friend_list', headers, MAX_ACTION_BYTES)
      const confirmed = friends.status === 200 && friends.body?.status === 'ok' &&
        friends.body.retcode === 0 && Array.isArray(friends.body.data)
      return {
        ...result, loginLatencyMs: login.latency, nickname: safeNickname(loginData.nickname),
        qqLoggedIn: true, qqUserId: String(loginData.user_id),
        friendListLatencyMs: confirmed ? friends.latency : null,
        state: confirmed && ws && result.bridgeHealthy !== false ? 'connected' : 'degraded',
        message: !confirmed ? '已确认 QQ 登录，好友列表暂时不可用。' :
          !ws ? '已确认 QQ 登录，OneBot WebSocket 未就绪。' :
            result.bridgeHealthy === false ? '已确认 QQ 登录，Cetvia 桥接尚未就绪。' : result.message,
      }
    }
    const diagnostic = [login.body?.message, login.body?.wording, login.body?.msg]
      .filter(value => typeof value === 'string').join(' ').slice(0, 512)
    const loggedOut = login.status === 200 && login.body?.status === 'failed' &&
      /(?:未登录|尚未登录|请先登录|\bnot logged in\b|\bnot signed in\b|\blogin required\b)/i.test(diagnostic)
    return {
      ...result, state: loggedOut ? 'login-required' : 'degraded',
      qqLoggedIn: loggedOut ? false : null,
      message: loggedOut ? '请在 QQ 客户端完成登录。' : 'OneBot 暂时无法确认 QQ 登录状态。',
    }
  }

  return async function probe(input = {}) {
    const mode = input.mode === 'external' ? 'external' : 'bundled'
    const result = {
      mode, state: 'idle', qqProcessCount: null, webUiPortOpen: null, webUiPort: null,
      oneBotHttpOpen: null, oneBotWsOpen: null, nickname: null, loginLatencyMs: null, friendListLatencyMs: null,
      bridgePort: portNumber(input.bridgePort) ? input.bridgePort : 3100,
      bridgeHealthy: mode === 'bundled' && typeof input.bridgeHealthy === 'boolean' ? input.bridgeHealthy : null,
      bridgeOwned: mode === 'bundled' && input.bridgeOwned === true,
      qqOwned: mode === 'bundled' && input.qqOwned === true,
      dshReady: mode === 'bundled' && typeof input.dshReady === 'boolean' ? input.dshReady : null,
      busy: mode === 'bundled' && input.busy === true,
      message: typeof input.message === 'string' ? input.message.slice(0, 160) : null,
      cooldownUntil: mode === 'bundled' && Number.isSafeInteger(input.cooldownUntil) && input.cooldownUntil > 0 ? input.cooldownUntil : null,
    }
    if (mode === 'external') Object.assign(result, { bridgeReachable: null, qqLoggedIn: null, qqUserId: null,
      snowlumaProcessCount: null, memoryCount: null, starmapMemoryCount: null, bridgeRttMs: null, diagnostics: [] })
    return mode === 'external' ? external(input, result) : bundled(input, result)
  }
}

module.exports = { createCetviaQqStatusProbe, jsonBody, loopbackOrigin, requestFailure }
