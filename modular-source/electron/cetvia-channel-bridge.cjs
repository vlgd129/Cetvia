'use strict'

const fs = require('node:fs')
const path = require('node:path')
const net = require('node:net')
const { createHash } = require('node:crypto')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { allowedPort, readLocalJson } = require('./cetvia-qq-manager.cjs')
const { jsonBody, loopbackOrigin, requestFailure } = require('./cetvia-qq-status.cjs')
const execute = promisify(execFile)
const oneBotBearer = /^[\x21-\x7e]{1,512}$/
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/
const row = (state, detail) => ({ state, detail })

function optionalJson(file, max) {
  try { return readLocalJson(file, max) } catch (err) { if (err.code !== 'ENOENT') throw err }
}

function currentSessions(root) {
  if (!root) return null
  try {
    const { sessions } = readLocalJson(path.join(root, 'state', 'sessions.json'), 1024 * 1024)
    if (!sessions || typeof sessions !== 'object' || Array.isArray(sessions)) return null
    const ids = Object.values(sessions)
    if (!ids.every(id => typeof id === 'string' && idPattern.test(id))) return null
    return [...new Set(ids)]
  } catch { return null }
}

function tcpState(port) {
  return new Promise(resolve => {
    const socket = net.connect({ port, host: '127.0.0.1', timeout: 1500 })
    function finish(value) { socket.destroy(); resolve(value) }
    socket.once('connect', () => finish('open'))
    socket.once('error', err => finish(err.code === 'ECONNREFUSED' ? 'closed' : 'unknown'))
    socket.once('timeout', () => finish('unknown'))
  })
}

async function startMigratedBridge(root, local) {
  // Older Bridge-Start scripts terminate bridge.lock PIDs. Invoke only the reviewed
  // migrated entry point, which checks DSH authorization and refuses occupied ports.
  if (process.platform !== 'win32' || !root || path.relative(path.join(local, 'cetviabridge'), root)) return false
  const scriptFile = path.join(root, 'start-bridge.ps1')
  try {
    const stat = fs.lstatSync(scriptFile)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 8192 || path.relative(scriptFile, fs.realpathSync.native(scriptFile))) return false
    const hash = createHash('sha256').update(fs.readFileSync(scriptFile)).digest('hex')
    if (hash !== 'edaead2fc286d0e1f7741a8cdc0bd68fe28527334c429536c2f499c998271e99') return false
    const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    await execute(ps, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile, '-Detached'], {
      windowsHide: true, timeout: 30000, maxBuffer: 8192,
    })
    return true
  } catch { return false }
}

function createChannelBridge({ local, qqManager, externalAccess, qqEnabled = () => true,
  fetchImpl = fetch, portState = tcpState, startExternal = startMigratedBridge }) {
  async function context() {
    const chat = optionalJson(path.join(local, 'cetvia-config.json'), 4096)
    const external = chat?.mode === 'existing-bridge'
    if (!qqEnabled() && !external) return { pairingOnly: true, root: path.join(local, 'cetviabridge') }
    const mode = external ? 'external' : optionalJson(path.join(local, 'qq-connection.json'), 4096)?.mode ?? 'external'
    if (!['external', 'bundled'].includes(mode)) throw Error('INVALID_MODE')
    let cfg, root, origin, token
    if (mode === 'bundled') {
      root = path.join(local, 'cetviabridge')
      cfg = readLocalJson(path.join(root, 'config.json'), 1024 * 1024)
      if (!allowedPort(cfg.port)) throw Error('INVALID_PORT')
      origin = 'http://127.0.0.1:' + cfg.port
    } else {
      const access = await externalAccess()
      origin = loopbackOrigin(access?.origin)
      if (!origin || (external && origin !== loopbackOrigin(chat.existingBridge?.origin))) throw Error('INVALID_ORIGIN')
      const file = external && chat.existingBridge?.bridgeConfig
      if (file && typeof file === 'string' && /^[a-z]:[\\/]/i.test(file) && path.basename(file).toLowerCase() === 'config.json') {
        cfg = readLocalJson(file, 1024 * 1024)
        if ((cfg.consolePort ?? 3100) !== Number(new URL(origin).port)) throw Error('MISMATCHED_BRIDGE')
        root = path.dirname(file)
      }
      token = access.token
    }
    const snow = mode === 'bundled' ? cfg.oneBot : cfg?.snowluma
    const http = snow && loopbackOrigin((mode === 'bundled' ? snow.httpOrigin : snow.httpUrl) ?? 'http://127.0.0.1:3000')
    const ws = snow && typeof (snow.wsUrl ?? '') === 'string' && loopbackOrigin((snow.wsUrl ?? 'ws://127.0.0.1:3001').replace(/^ws:/, 'http:'))
    return { mode, origin, token, root, http, ws, bearer: snow?.accessToken ?? '',
      canStartSnow: mode === 'bundled' ? cfg.messaging?.provider === 'snowluma' : Boolean(snow && root) }
  }

  async function request(url, headers, body) {
    try {
      const response = await fetchImpl(url, { method: body ? 'POST' : 'GET', headers: { accept: 'application/json', ...headers,
        ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
        signal: AbortSignal.timeout(body ? 20000 : 4000), cache: 'no-store', redirect: 'error' })
      if (!response.ok) { await response.body?.cancel(); return { status: response.status } }
      return { status: response.status, body: await jsonBody(response, 64 * 1024) }
    } catch (error) { return { failure: requestFailure(error) } }
  }

  async function probeBridge(c) {
    const bundled = c.mode === 'bundled'
    const headers = bundled ? {} : { 'x-agent-call': '1' }
    if (!bundled && typeof c.token === 'string' && oneBotBearer.test(c.token)) headers['x-console-token'] = c.token
    const reply = await request(c.origin + (bundled ? '/health' : '/api/status'), headers)
    const skipped = row('skipped', '桥接恢复后可检查其 DSH 连接。')
    if (reply.failure === 'refused') {
      const migrated = c.root && !path.relative(path.join(local, 'cetviabridge'), c.root)
      const detail = !bundled && !migrated
        ? '外部桥接已停止。请从原桥接管理入口启动，再回到这里连接。'
        : '配置的本机桥接端口未监听。'
      return { bridge: row('offline', detail), dsh: skipped }
    }
    const data = reply.body
    if (reply.status !== 200 || typeof data?.dshReady !== 'boolean' ||
        (bundled ? data.service !== 'cetviabridge' || data.ready !== true : typeof data.mode !== 'string' || typeof data.socialV2Paused !== 'boolean')) {
      return { bridge: row('error', '桥接状态接口未返回有效结果。请核对地址、访问权限和日志。'), dsh: skipped }
    }
    return { bridge: row('ok', '本机桥接已响应状态请求。'),
      dsh: data.dshReady ? row('ok', '运行中的桥接报告已连接 DSH。') : row('error', '运行中的桥接尚未连上 DSH。') }
  }

  async function probeGateway(c) {
    if (!c.http || !c.ws) return row('skipped', '请在「QQ 连接」中配置本机 OneBot 地址。')
    if (c.bearer && (typeof c.bearer !== 'string' || !oneBotBearer.test(c.bearer))) return row('error', '请核对 OneBot 访问令牌。')
    const [reply, socket] = await Promise.all([
      request(c.http + '/get_status', c.bearer ? { Authorization: 'Bearer ' + c.bearer } : {}),
      portState(Number(new URL(c.ws).port)),
    ])
    if (reply.failure === 'refused' && socket === 'closed') return row('offline', 'QQ 网关的 HTTP 和 WebSocket 端口均未监听。')
    if ([401,403].includes(reply.status)) return row('error', 'QQ 网关拒绝访问。请核对 OneBot 令牌。')
    const { status, retcode, data } = reply.body ?? {}
    if (status !== 'ok' || retcode !== 0 || typeof data?.online !== 'boolean') return row('error', '无法确认 QQ 登录状态。请检查网关的 OneBot HTTP 服务。')
    if (!data.online) return row('error', 'QQ 账号当前离线。请在 QQ 中完成登录后重试。')
    if (data.good === false) return row('error', 'QQ 已登录，网关报告收发异常。请打开网关检查连接。')
    if (socket !== 'open') return row('error', 'QQ 已登录，但网关 WebSocket 端口无法连接。')
    return row('ok', 'QQ 在线，OneBot 状态接口与 WebSocket 端口均可用。')
  }

  async function inspect() {
    try {
      const c = await context()
      if (c.pairingOnly) return { mappedIds: currentSessions(c.root) ?? [] }
      const [bridge, gateway] = await Promise.all([probeBridge(c), qqEnabled() ? probeGateway(c) : null])
      if (bridge.bridge.state === 'offline' && c.mode === 'external' &&
          (!c.root || path.relative(path.join(local, 'cetviabridge'), c.root))) {
        bridge.bridge.detail += ' 请用当前外部桥接的原启动入口启动，再回到这里复检。'
      }
      return { ...bridge, gateway, mappedIds: currentSessions(c.root) }
    } catch {
      return { bridge: row('error', '本机桥接配置无效，请核对桥接配置文件和端口。'),
        gateway: qqEnabled() ? row('skipped', '桥接配置不可用。') : null, dsh: row('skipped', '桥接配置不可用。'), mappedIds: null }
    }
  }
  async function startBridge() {
    const c = await context()
    if (c.pairingOnly || (await probeBridge(c)).bridge.state !== 'offline') return false
    if (c.mode === 'bundled') return (await qqManager.start())?.bridgeHealthy === true
    return Boolean(c.root) && startExternal(c.root, local)
  }
  async function startGateway() {
    if (!qqEnabled()) return false
    const c = await context()
    if (!c.canStartSnow || (await probeGateway(c)).state !== 'offline' || !qqEnabled()) return false
    if (c.mode === 'bundled') return (await qqManager.snowlumaStart())?.snowlumaPhase === 'ready'
    if (!c.token || !oneBotBearer.test(c.token) || (await probeBridge(c)).bridge.state !== 'ok') return false
    // The installed bridge's SnowLuma launcher monitors these fixed ports.
    if (c.http !== 'http://127.0.0.1:3000' || c.ws !== 'http://127.0.0.1:3001') return false
    const webUi = await Promise.all([portState(5099), portState(5100)])
    if (!qqEnabled() || webUi.some(state => state !== 'closed')) return false
    const reply = await request(c.origin + '/api/panel/snowluma', { 'x-console-token': c.token }, { action: 'start' })
    return reply.status === 200 && reply.body?.ok === true && reply.body.action === 'start'
  }
  return { inspect, startBridge, startGateway }
}

module.exports = { createChannelBridge }
