const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, randomUUID } = require('node:crypto')
const { spawn, execFile } = require('node:child_process')
const { createNodeChild } = require('./cetvia-node-child.cjs')
const { promisify } = require('node:util')
const { setTimeout: sleep } = require('node:timers/promises')
const { connect } = require('node:net')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')

const defaultPort = 3100
const reserved = new Set([3000, 3001, 3333, 3334, 3335, 5099, 5100])
const cooldownMs = 10 * 60 * 1000
const account = /^[1-9]\d{0,15}$/
const oneBotToken = /^[\x21-\x7e]{1,512}$/
const existingBridgeNotice = '当前聊天使用现有桥接。请先在主连接配置中切换聊天模式，再启用内置桥接。'
const snowlumaDownloadUrl = 'https://github.com/SnowLuma'
const execute = promisify(execFile)

function plainDirectory(directory) {
  if (typeof directory !== 'string' || !/^[a-z]:[\\/]/i.test(directory) || /[\x00-\x1f]/.test(directory)) return false
  try { return fs.lstatSync(directory).isDirectory() && !path.relative(directory, fs.realpathSync.native(directory)) }
  catch { return false }
}

function snowlumaRuntime(directory) {
  if (!plainDirectory(directory)) return null
  try {
    const entry = path.join(directory, 'index.mjs')
    const executable = path.join(directory, 'node.exe')
    assertFile(entry); assertFile(executable)
    const info = readLocalJson(path.join(directory, 'package.json'), 16384)
    if (info.name !== '@snowluma/runtime' || typeof info.version !== 'string') return null
    return { directory, entry, executable, version: info.version.slice(0, 32) }
  } catch { return null }
}

async function qqProcesses() {
  if (process.platform !== 'win32') throw Error('SNOWLUMA_PROCESS_QUERY_FAILED')
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = "@((Get-CimInstance Win32_Process -Filter \"Name='QQ.exe'\") | ForEach-Object { " +
    "[pscustomobject]@{pid=$_.ProcessId;parentPid=$_.ParentProcessId;path=$_.ExecutablePath;" +
    "created=$_.CreationDate.ToUniversalTime().ToString('o')}}) | ConvertTo-Json -Compress"
  const { stdout } = await execute(shell, ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, timeout: 5000, maxBuffer: 64 * 1024,
  })
  const value = JSON.parse(stdout || '[]')
  return (Array.isArray(value) ? value : [value]).filter(row => Number.isInteger(row?.pid) && row.pid > 0)
}

async function terminateOwnedQq(row) {
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  // Match creation time and image path immediately before termination, guarding PID reuse.
  const script = "$p=Get-CimInstance Win32_Process -Filter ('ProcessId='+$env:CETVIA_QQ_PID);" +
    "if($p -and $p.Name -eq 'QQ.exe' -and $p.ExecutablePath -eq $env:CETVIA_QQ_IMAGE -and " +
    "$p.CreationDate.ToUniversalTime().ToString('o') -eq $env:CETVIA_QQ_CREATED){Stop-Process -Id $p.ProcessId -ErrorAction Stop}"
  await execute(shell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 5000,
    env: { ...process.env, CETVIA_QQ_PID: String(row.pid), CETVIA_QQ_IMAGE: row.path, CETVIA_QQ_CREATED: row.created } })
}

async function snowlumaJson(fetchImpl, route, { token, body } = {}) {
  const response = await fetchImpl('http://127.0.0.1:5099' + route, {
    method: body === undefined ? 'GET' : 'POST', redirect: 'error', cache: 'no-store',
    headers: { accept: 'application/json', ...(token ? { 'x-snowluma-token': token } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(12000),
  })
  const reader = response.body?.getReader()
  if (!reader) throw Error('SNOWLUMA_RESPONSE_INVALID')
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      size += value.length
      if (size > 128 * 1024) throw Error('SNOWLUMA_RESPONSE_INVALID')
      chunks.push(value)
    }
  } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
  let value
  try { value = JSON.parse(Buffer.concat(chunks, size).toString('utf8')) } catch { throw Error('SNOWLUMA_RESPONSE_INVALID') }
  if (value?.consentRequired) throw Error('SNOWLUMA_CONSENT_REQUIRED')
  if (value?.mustChangePassword) throw Error('SNOWLUMA_PASSWORD_CHANGE_REQUIRED')
  if (value?.needsTotp) throw Error('SNOWLUMA_SECOND_FACTOR_REQUIRED')
  if (response.status === 401 || response.status === 403) throw Error('SNOWLUMA_AUTH_FAILED')
  if (!response.ok) throw Error('SNOWLUMA_REQUEST_FAILED')
  return value
}

const snowErrors = {
  SNOWLUMA_WEBUI_TIMEOUT: 'SnowLuma 的 5099 端口尚未就绪。请打开原程序检查启动日志。',
  SNOWLUMA_AUTH_FAILED: 'SnowLuma 入口鉴权失败（401）。请核对 WebUI 密码后重新登录。',
  SNOWLUMA_CONSENT_REQUIRED: '请打开 SnowLuma 设置，亲自阅读并接受它的用户协议，再返回连接。',
  SNOWLUMA_PASSWORD_CHANGE_REQUIRED: '请打开 SnowLuma 设置，完成首次修改密码后更新这里的 WebUI 密码。',
  SNOWLUMA_SECOND_FACTOR_REQUIRED: 'SnowLuma 需要二次验证，请在它的 WebUI 完成登录。',
  SNOWLUMA_QQ_NOT_FOUND: 'QQ 尚未出现。请手动打开 QQ 并完成登录，再返回连接。',
  SNOWLUMA_QQ_AMBIGUOUS: '检测到多个可注入的 QQ 进程。请在 SnowLuma 的进程注入页选择目标。',
  SNOWLUMA_VERSION_MISMATCH: 'QQ 文件已损坏或注入失败：请核对 SnowLuma 与 QQ 版本是否匹配。',
  SNOWLUMA_NOT_LOGGED_IN: 'QQ 尚未登录。请在 QQ 窗口扫码，再刷新连接状态。',
  SNOWLUMA_PROCESS_QUERY_FAILED: '暂时无法确认 QQ 进程，未重复启动 QQ。请检查系统权限后重试。',
  SNOWLUMA_INJECTION_FAILED: 'SnowLuma 未确认注入成功。请打开进程注入页查看原因。',
}

function accountId(value) {
  return typeof value === 'string' && account.test(value) && Number.isSafeInteger(Number(value))
}

function allowedPort(port) {
  return Number.isInteger(port) && port >= 1024 && port <= 65535 && !reserved.has(port)
}

function assertFile(file) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, fs.realpathSync.native(file))) throw Error('UNSAFE_FILE')
  return stat
}

function readLocalJson(file, maximum = 64 * 1024) {
  const expected = assertFile(file)
  const fd = fs.openSync(file, 'r')
  try {
    const stat = fs.fstatSync(fd)
    if (stat.dev !== expected.dev || stat.ino !== expected.ino || stat.size > maximum) throw Error('UNSAFE_FILE')
    const buffer = Buffer.alloc(maximum + 1)
    const size = fs.readSync(fd, buffer, 0, buffer.length, 0)
    if (size > maximum) throw Error('UNSAFE_FILE')
    return JSON.parse(buffer.subarray(0, size).toString('utf8').replace(/^\uFEFF/, ''))
  } finally { fs.closeSync(fd) }
}

function saveLocalJson(file, value) {
  const directory = path.dirname(file)
  createOwnDirectory(directory)
  try { assertFile(file) } catch (error) { if (error.code !== 'ENOENT') throw error }
  const temporary = path.join(directory, '.write-' + randomUUID() + '.tmp')
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
  try { fs.renameSync(temporary, file) } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary) }
}

function openPort(port) {
  return new Promise(resolve => {
    const socket = connect({ host: '127.0.0.1', port, timeout: 1000 })
    socket.once('connect', () => { socket.destroy(); resolve(true) })
    socket.once('error', () => { socket.destroy(); resolve(false) })
    socket.once('timeout', () => { socket.destroy(); resolve(false) })
  })
}

function failAfter(promise, ms, fallback) {
  let timer
  return Promise.race([promise, new Promise(resolve => { timer = setTimeout(resolve, ms, fallback) })])
    .finally(() => clearTimeout(timer))
}

async function readHealth(port) {
  try {
    const response = await fetch('http://127.0.0.1:' + port + '/health', {
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(1200),
    })
    if (response.status !== 200) { await response.body?.cancel(); return null }
    const reader = response.body?.getReader()
    if (!reader) return null
    let size = 0
    const chunks = []
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        size += value.byteLength
        if (size > 8192) return null
        chunks.push(value)
      }
    } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
    const health = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
    return health?.service === 'cetviabridge' && health.ready === true ? health : null
  } catch { return null }
}

function createCetviaQqManager({ packageRoot, local, probe, externalAccess, isEnabled = () => true, clock = Date.now,
  spawnBridge = createNodeChild, portInUse = openPort, health = readHealth,
  spawnSnowluma = createNodeChild, spawnQq = spawn, listQq = qqProcesses, stopQq = terminateOwnedQq,
  snowFetch = fetch, wait = sleep, snowTimeoutMs = 30000,
}) {
  const chatSettingsFile = path.join(local, 'cetvia-config.json')
  const settingsFile = path.join(local, 'qq-connection.json')
  const configFile = path.join(local, 'cetviabridge', 'config.json')
  const logFile = path.join(local, 'cetviabridge', 'cetviabridge.log')
  const entry = path.join(packageRoot, 'cetviabridge', 'cetviabridge.mjs')
  const executable = path.join(packageRoot, 'runtime', 'node.exe')
  const snowSettingsFile = path.join(local, 'snowluma-settings.json')
  const snowData = path.join(local, 'snowluma')
  let owned
  let snowOwned
  let qqRoot
  const qqOwned = new Map()
  let snowPhase = 'idle'
  let injectionConfirmed = false
  let operation
  let suspension
  let shuttingDown = false
  let message = null
  let showModeNotice = false

  function snowConfig() {
    try { return readLocalJson(snowSettingsFile, 8192) }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    return { snowlumaDir: '', qqExecutable: '', webuiPassword: '', cooldownUntil: 0 }
  }

  function snowSource() {
    const cfg = snowConfig()
    const bundled = snowlumaRuntime(path.join(packageRoot, 'snowluma'))
    const external = bundled ? null : snowlumaRuntime(cfg.snowlumaDir)
    return { runtime: bundled ?? external, source: bundled ? 'bundled' : external ? 'external' : 'missing' }
  }

  function snowView() {
    const cfg = snowConfig()
    const selected = snowSource()
    return { source: selected.source, directory: selected.runtime?.directory ?? '', version: selected.runtime?.version ?? null,
      snowlumaDir: cfg.snowlumaDir ?? '', qqExecutable: cfg.qqExecutable ?? '', passwordSaved: !!cfg.webuiPassword,
      downloadUrl: snowlumaDownloadUrl, localData: snowData,
      cooldownUntil: Number.isSafeInteger(cfg.cooldownUntil) && cfg.cooldownUntil > clock() ? cfg.cooldownUntil : null }
  }

  async function captureOwnedQq() {
    let current
    try { current = await listQq() } catch { throw Error('SNOWLUMA_PROCESS_QUERY_FAILED') }
    if (!Array.isArray(current)) throw Error('SNOWLUMA_PROCESS_QUERY_FAILED')
    if (qqRoot) {
      const known = new Set([qqRoot.child.pid, ...qqOwned.keys()])
      for (let round = 0; round < current.length + 1; round++) {
        let added = false
        for (const row of current) {
          if (!qqOwned.has(row.pid) && (known.has(row.pid) || known.has(row.parentPid)) &&
              typeof row.path === 'string' && typeof row.created === 'string' &&
              Number.isFinite(Date.parse(row.created)) && Date.parse(row.created) >= qqRoot.startedAt - 1000) {
            qqOwned.set(row.pid, row); known.add(row.pid); added = true
          }
        }
        if (!added) break
      }
    }
    return current
  }

  async function stopSnowOwned() {
    let okay = true
    if (qqRoot) {
      try {
        await captureOwnedQq()
        // Reverse insertion order stops known descendants before their root.
        for (const row of [...qqOwned.values()].reverse()) await stopQq(row)
        if (qqRoot.child.exitCode === null && !qqOwned.has(qqRoot.child.pid)) qqRoot.child.kill()
        qqOwned.clear(); qqRoot = undefined
      } catch { okay = false }
    }
    const target = snowOwned
    if (target) {
      if (target.child.connected) { try { target.child.send('shutdown', () => {}) } catch {} }
      if (!await failAfter(target.exited, 5000, false)) {
        try { target.child.kill() } catch {}
        if (!await failAfter(target.exited, 3000, false)) okay = false
      }
    }
    if (okay) { snowPhase = 'idle'; injectionConfirmed = false }
    return okay
  }

  async function waitUntil(check) {
    const deadline = Date.now() + snowTimeoutMs
    do {
      if (shuttingDown || !isEnabled() || settings().mode !== 'bundled') return false
      if (await check()) return true
      await wait(200)
    } while (Date.now() < deadline)
    return false
  }

  async function ensureSnowluma() {
    const saved = settings()
    if (saved.mode !== 'bundled' || saved.existingBridge) { showModeNotice = true; return false }
    const cfg = snowConfig()
    if (cfg.cooldownUntil > clock()) { message = 'SnowLuma 连接处于 10 分钟冷却期，请稍后重试。'; return false }
    const { runtime } = snowSource()
    if (!runtime) { message = '请自行下载并安装 SnowLuma，再选择目录。随包分发需 SnowLumaDevs 书面授权。'; return false }
    if (typeof cfg.webuiPassword !== 'string' || cfg.webuiPassword.length < 8) {
      message = '请填写 SnowLuma WebUI 密码。新实例将用它初始化登录入口。'; return false
    }
    try {
      const alreadyListening = await portInUse(5099)
      if (!isEnabled() || shuttingDown) return false
      if (!alreadyListening && !snowOwned) {
        snowPhase = 'starting'
        createOwnDirectory(snowData)
        const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
          /^(?:SystemRoot|WINDIR|PATH|PATHEXT|LANG)$/i.test(name)))
        const child = spawnSnowluma(runtime.entry, [], { execPath: runtime.executable, cwd: snowData,
          env: { ...env, TEMP: snowData, TMP: snowData, SNOWLUMA_UPDATE_ROOT: runtime.directory,
            SNOWLUMA_HOOK_AUTOLOAD: 'false', SNOWLUMA_WEBUI_BOOTSTRAP_PASSWORD: cfg.webuiPassword },
          stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true })
        const target = { child }
        snowOwned = target
        target.exited = new Promise(resolve => {
          const clear = () => { if (snowOwned === target) snowOwned = undefined; resolve(true) }
          child.once('exit', clear); child.once('error', clear)
        })
      }
      if (!await waitUntil(() => portInUse(5099))) throw Error('SNOWLUMA_WEBUI_TIMEOUT')
      snowPhase = 'authenticating'
      const login = await snowlumaJson(snowFetch, '/api/login', { body: { password: cfg.webuiPassword } })
      if (login.success !== true || typeof login.token !== 'string' || !/^[A-Za-z0-9._~-]{16,512}$/.test(login.token)) {
        throw Error('SNOWLUMA_AUTH_FAILED')
      }
      const auth = { token: login.token }
      let current = await captureOwnedQq()
      if (!current.length) {
        if (qqRoot) throw Error('SNOWLUMA_QQ_NOT_FOUND')
        if (typeof cfg.qqExecutable !== 'string' || !path.isAbsolute(cfg.qqExecutable) ||
            path.basename(cfg.qqExecutable).toLowerCase() !== 'qq.exe') throw Error('SNOWLUMA_QQ_NOT_FOUND')
        try { assertFile(cfg.qqExecutable) } catch { throw Error('SNOWLUMA_QQ_NOT_FOUND') }
        // A second query closes the usual double-click / other-launcher race.
        current = await captureOwnedQq()
        if (!isEnabled() || shuttingDown) return false
        if (!current.length) {
          snowPhase = 'starting-qq'
          const child = spawnQq(cfg.qqExecutable, [], { cwd: path.dirname(cfg.qqExecutable), windowsHide: true, stdio: 'ignore' })
          qqRoot = { child, startedAt: Date.now() }
          child.on('error', () => {})
          if (!await waitUntil(async () => (await captureOwnedQq()).length > 0)) throw Error('SNOWLUMA_QQ_NOT_FOUND')
        }
      }
      let processes = []
      if (!await waitUntil(async () => {
        const result = await snowlumaJson(snowFetch, '/api/processes', auth)
        const running = new Set((await captureOwnedQq()).map(row => row.pid))
        processes = Array.isArray(result.list) ? result.list.filter(row => Number.isInteger(row?.pid) && running.has(row.pid)) : []
        return processes.length > 0
      })) throw Error('SNOWLUMA_QQ_NOT_FOUND')
      if (!isEnabled() || shuttingDown) return false
      const bot = config().messaging?.botQQ
      const matching = bot ? processes.filter(row => String(row.uin ?? row.account?.uin ?? '') === bot) : []
      const candidates = matching.length ? matching : processes.filter(row => row.injected === true)
      const eligible = candidates.length ? candidates : processes
      if (eligible.length !== 1) throw Error('SNOWLUMA_QQ_AMBIGUOUS')
      let target = eligible[0]
      if (target.injected !== true) {
        snowPhase = 'injecting'
        const result = await snowlumaJson(snowFetch, '/api/processes/' + target.pid + '/load', { ...auth, body: {} })
        const reason = String(result.process?.error ?? result.message ?? '')
        if (/文件.*损坏|版本|corrupt|version mismatch/i.test(reason)) throw Error('SNOWLUMA_VERSION_MISMATCH')
        if (result.success !== true || result.process?.injected !== true || result.process.pid !== target.pid) {
          throw Error('SNOWLUMA_INJECTION_FAILED')
        }
        target = result.process
      }
      injectionConfirmed = true
      snowPhase = 'checking'
      const ports = await waitUntil(async () => (await Promise.all([portInUse(3000), portInUse(3001)])).every(Boolean))
      if (!ports) {
        if (target.loggedIn === false) throw Error('SNOWLUMA_NOT_LOGGED_IN')
        throw Error('SNOWLUMA_INJECTION_FAILED')
      }
      snowPhase = 'ready'
      message = 'SnowLuma 已确认注入，3000/3001 已就绪。QQ 登录态以实时状态为准。'
      return true
    } catch (error) {
      if (!isEnabled() || shuttingDown) return false
      snowPhase = 'attention'
      message = snowErrors[error?.message] ?? 'SnowLuma 连接未完成，请打开设置检查服务和进程注入。'
      saveLocalJson(snowSettingsFile, { ...cfg, cooldownUntil: clock() + cooldownMs })
      note('snowluma-connect-failed')
      return false
    }
  }

  function note(event) {
    try {
      try { if (assertFile(logFile).size > 256 * 1024) return } catch (error) { if (error.code !== 'ENOENT') return }
      fs.appendFileSync(logFile, new Date(clock()).toISOString() + ' cetviabridge ' + event + '\n', { mode: 0o600 })
    } catch { /* logging never changes ownership */ }
  }

  function config() {
    try { return readLocalJson(configFile) } catch (error) { if (error.code !== 'ENOENT') throw error }
    const blank = { port: defaultPort, ownerQQ: '', whitelist: [], consoleToken: '', dsh: { baseUrl: '' },
      oneBot: { httpOrigin: 'http://127.0.0.1:3000', wsUrl: 'ws://127.0.0.1:3001', accessToken: '' },
      messaging: { enabled: false, botQQ: '', provider: 'onebot' } }
    saveLocalJson(configFile, blank)
    return blank
  }

  function settings() {
    try {
      if (readLocalJson(chatSettingsFile, 4096)?.mode === 'existing-bridge') {
        return { mode: 'external', cooldownUntil: 0, existingBridge: true }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    try {
      const value = readLocalJson(settingsFile, 4096)
      if (!['bundled', 'external'].includes(value.mode)) throw Error('INVALID_MODE')
      return { mode: value.mode, cooldownUntil: Number.isSafeInteger(value.cooldownUntil) ? value.cooldownUntil : 0 }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return { mode: 'external', cooldownUntil: 0 }
    }
  }

  async function status() {
    if (!isEnabled()) return null
    const saved = settings()
    const { mode } = saved
    if (mode === 'external') {
      if (saved.existingBridge) {
        if (owned) await stopOwned()
        if (snowOwned || qqRoot) await stopSnowOwned()
      }
      const result = await probe({ ...await externalAccess(), mode })
      if (!saved.existingBridge) return result
      return { ...result, modeLocked: true, modeNotice: existingBridgeNotice,
        message: showModeNotice ? existingBridgeNotice : result.message }
    }
    const cfg = config()
    const snow = snowView()
    const port = allowedPort(cfg.port) ? cfg.port : defaultPort
    const live = owned?.port === port && owned.ready ? await health(port) : null
    const hint = message ?? (live && !live.configured ? '桥接已启动。请填写主人、白名单和 DSH 地址。' :
      live && live.messagingAvailable === false ? '桥接状态检测可用。QQ 到 DSH 的私聊转发尚未就绪。' : null)
    const current = await probe({ mode, bridgePort: port, bridgeOwned: !!owned, bridgeHealthy: !!live,
      qqOwned: !!qqRoot, snowlumaDirectory: snow.directory,
      dshReady: live ? live.dshReady === true : null, oneBotToken: cfg.oneBot?.accessToken,
      busy: !!operation, cooldownUntil: saved.cooldownUntil > clock() ? saved.cooldownUntil : null, message: hint })
    if (hint && current.state !== 'login-required') current.message = hint
    current.messagingReady = live ? live.messagingAvailable === true : null
    current.toolsReady = live ? live.toolsReady === true : null
    current.sendingEnabled = live ? live.sendingEnabled === true : null
    Object.assign(current, { snowlumaSource: snow.source, snowlumaDirectory: snow.directory,
      snowlumaOwned: !!snowOwned, snowlumaPhase: snowPhase, injectionConfirmed,
      snowlumaCooldownUntil: snow.cooldownUntil, snowlumaDownloadUrl: snowlumaDownloadUrl })
    return current
  }

  function stopOwned(target = owned) {
    if (!target || target !== owned) return Promise.resolve(true)
    target.stopping ??= (async () => {
      if (target.child.connected) {
        try { target.child.send({ type: 'cetviabridge:stop' }, () => {}) } catch { /* process already closing */ }
      }
      if (await failAfter(target.exited, 4000, false)) return true
      try { target.child.kill() } catch { /* only the saved child handle is targeted */ }
      return failAfter(target.exited, 3000, false)
    })().finally(() => { target.stopping = undefined })
    return target.stopping
  }

  function run(action) {
    if (operation || shuttingDown) return status()
    operation = Promise.resolve().then(() => isEnabled() && action()).catch(() => { message = '无法读取或更新内置桥接配置。' })
      .finally(() => { operation = undefined })
    return operation.then(status)
  }

  function start() {
    return run(async () => {
      const saved = settings()
      if (saved.existingBridge) { showModeNotice = true; return }
      if (saved.mode !== 'bundled' || owned || saved.cooldownUntil > clock()) return
      const cfg = config()
      const { port } = cfg
      if (!allowedPort(port)) { message = '此端口不可用于内置桥接，请另选端口。'; return }
      if (await portInUse(port)) { message = '端口 ' + port + ' 已被其他服务占用，请选一个空闲端口。'; return }
      if (!isEnabled() || shuttingDown) return
      if (cfg.messaging?.provider === 'snowluma' && !await ensureSnowluma()) return
      if (shuttingDown || !isEnabled() || settings().mode !== 'bundled') return
      try { assertFile(entry); assertFile(executable) } catch { message = '整合包中的 cetviabridge 文件不可用，请检查解压目录。'; return }
      if (!cfg.consoleToken) saveLocalJson(configFile, { ...cfg, consoleToken: randomBytes(32).toString('base64url') })
      message = null
      let child
      try {
        const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
          /^(?:SystemRoot|WINDIR|PATH|PATHEXT|TEMP|TMP|LANG)$/i.test(name)))
        child = spawnBridge(entry, ['--config', configFile], { execPath: executable, cwd: path.dirname(configFile),
          env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true })
      } catch { child = null }
      if (child) {
        const target = { child, port, ready: false }
        owned = target
        target.exited = new Promise(resolve => {
          const clear = () => {
            if (owned === target) owned = undefined
            resolve(true)
          }
          child.once('exit', clear)
          child.once('error', clear)
        })
        const ready = Promise.withResolvers()
        const onMessage = reply => {
          if (reply?.type === 'cetviabridge:ready' && reply.port === port) ready.resolve(true)
        }
        child.on('message', onMessage)
        try {
          target.ready = await failAfter(Promise.race([ready.promise, target.exited.then(() => false)]), 8000, false)
        } finally { child.off('message', onMessage) }
        if (shuttingDown || !isEnabled()) return
        const healthy = owned === target && target.ready && await health(port)
        if (shuttingDown || !isEnabled()) return
        if (healthy && owned === target) { note('started'); return }
        await stopOwned(target)
      }
      if (shuttingDown || !isEnabled()) return
      const latest = settings()
      if (latest.mode !== 'bundled') return
      saveLocalJson(settingsFile, { ...latest, cooldownUntil: clock() + cooldownMs })
      message = 'cetviabridge 启动失败。请检查端口和配置，10 分钟后可重试。'
      note('start-failed')
    })
  }

  function settingsView() {
    if (!isEnabled() || settings().mode !== 'bundled') return null
    const cfg = config()
    return { ownerQQ: cfg.ownerQQ ?? '', botQQ: cfg.messaging?.botQQ ?? '', whitelist: cfg.allow?.private ?? cfg.whitelist ?? [],
      dshBaseUrl: cfg.dsh?.baseUrl ?? '', provider: cfg.messaging?.provider ?? 'onebot',
      forwarding: cfg.messaging?.enabled === true, tokenSaved: !!cfg.oneBot?.accessToken,
      toolsEnabled: cfg.messaging?.toolsEnabled === true, sendingEnabled: cfg.messaging?.sendingEnabled ?? cfg.messaging?.enabled === true,
      selfHeal: cfg.messaging?.selfHeal !== false, groupTargets: cfg.allow?.groups ?? cfg.messaging?.groupTargets ?? [], groupAdminTargets: cfg.messaging?.groupAdminTargets ?? [] }
  }

  function configure(input) {
    return run(() => {
      if (owned || settings().mode !== 'bundled') return
      const cfg = config()
      const { ownerQQ, botQQ, whitelist, dshBaseUrl, provider, forwarding, accessToken, clearToken,
        groupTargets = [], groupAdminTargets = [], toolsEnabled = false, sendingEnabled = forwarding, selfHeal = true } = input ?? {}
      const dshPort = typeof dshBaseUrl === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/.exec(dshBaseUrl)
      if ((ownerQQ !== '' && !accountId(ownerQQ)) || (botQQ !== '' && !accountId(botQQ)) ||
          !Array.isArray(whitelist) || whitelist.length > 20 || !whitelist.every(accountId) ||
          (dshBaseUrl !== '' && (!dshPort || Number(dshPort[1]) > 65535 || Number(dshPort[1]) < 1024 ||
            [cfg.port, 3000, 3001, 3335, 5099, 5100].includes(Number(dshPort[1])))) ||
          !['onebot', 'snowluma', 'napcat', 'llonebot', 'lagrange'].includes(provider) || typeof forwarding !== 'boolean' ||
          typeof clearToken !== 'boolean' || (accessToken !== '' && (typeof accessToken !== 'string' || !oneBotToken.test(accessToken))) ||
          [toolsEnabled, sendingEnabled, selfHeal].some(value => typeof value !== 'boolean') ||
          !Array.isArray(groupTargets) || groupTargets.length > 50 || !groupTargets.every(accountId) ||
          !Array.isArray(groupAdminTargets) || groupAdminTargets.length > 50 || !groupAdminTargets.every(id => groupTargets.includes(id)) ||
          (forwarding && !dshBaseUrl) ||
          ((forwarding || toolsEnabled) && (!ownerQQ || !botQQ || ownerQQ === botQQ || whitelist.includes(botQQ)))) {
        message = '请核对 QQ 号、白名单和本机 DSH 地址。转发需要独立的机器人 QQ 和主人 QQ。'
        return
      }
      saveLocalJson(configFile, { ...cfg, ownerQQ, whitelist: [...new Set(whitelist)],
        ...(cfg.allow ? { allow: { private: [...new Set(whitelist)], groups: [...new Set(groupTargets)] } } : {}), dsh: { baseUrl: dshBaseUrl },
        oneBot: { ...cfg.oneBot, accessToken: clearToken ? '' : accessToken || cfg.oneBot?.accessToken || '' },
        messaging: { enabled: forwarding, botQQ, provider, toolsEnabled, sendingEnabled, selfHeal,
          groupTargets: [...new Set(groupTargets)], groupAdminTargets: [...new Set(groupAdminTargets)] } })
      message = '内置桥接配置已保存。'
    })
  }

  function suspend() {
    suspension ??= (async () => {
      const [bridgeStopped] = await Promise.all([stopOwned(), operation])
      const snowStopped = await stopSnowOwned()
      return bridgeStopped && snowStopped
    })().finally(() => { suspension = undefined })
    return suspension
  }

  return {
    initialize: () => settings().existingBridge ? null : config(),
    settingsView,
    configure,
    snowlumaSettings: () => isEnabled() ? snowView() : null,
    snowlumaConfigure: input => run(() => {
      if (settings().mode !== 'bundled') return
      const { snowlumaDir, qqExecutable, webuiPassword = '', clearPassword = false } = input ?? {}
      const previous = snowConfig()
      if ((snowOwned || qqRoot) && (snowlumaDir !== previous.snowlumaDir || qqExecutable !== previous.qqExecutable)) {
        message = '修改程序目录前，请先停止由 Cetvia 启动的 SnowLuma 和 QQ。'; return
      }
      const drivePath = value => typeof value === 'string' && (value === '' ||
        /^[a-z]:[\\/]/i.test(value) && !/[\x00-\x1f]/.test(value)) && value.length <= 1024
      if (!drivePath(snowlumaDir) || !drivePath(qqExecutable) ||
          (qqExecutable && path.basename(qqExecutable).toLowerCase() !== 'qq.exe') ||
          typeof webuiPassword !== 'string' || webuiPassword.length > 512 ||
          (webuiPassword !== '' && webuiPassword.length < 8) || typeof clearPassword !== 'boolean') {
        message = '请填写有效的 SnowLuma 目录、QQ.exe 路径和至少 8 位的 WebUI 密码。'; return
      }
      saveLocalJson(snowSettingsFile, { ...previous, snowlumaDir, qqExecutable,
        webuiPassword: clearPassword ? '' : webuiPassword || previous.webuiPassword || '' })
      message = 'SnowLuma 设置已保存。'
    }),
    snowlumaStart: () => run(ensureSnowluma),
    snowlumaStop: () => run(async () => {
      if (!snowOwned && !qqRoot) { message = '没有由 Cetvia 启动的 SnowLuma 或 QQ 进程。'; return }
      const stopped = await stopSnowOwned()
      message = stopped ? 'Cetvia 启动的 SnowLuma 和 QQ 已停止。' : '部分自建进程尚未退出，请稍后重试。'
    }),
    async tool(name, args) {
      if (!isEnabled() || settings().mode !== 'bundled' || !owned?.ready || typeof name !== 'string' ||
          !/^[a-zA-Z_][a-zA-Z0-9_]{0,63}$/.test(name) || !args || typeof args !== 'object' || Array.isArray(args)) {
        return { ok: false, error: 'CETVIA_QQ_TOOLS_DISABLED' }
      }
      const target = owned
      const { consoleToken } = config()
      if (typeof consoleToken !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/.test(consoleToken)) return { ok: false, error: 'CETVIA_TOOL_AUTH_REQUIRED' }
      try {
        const reply = await fetch('http://127.0.0.1:' + target.port + '/api/cetvia/tools', {
          method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json', 'x-console-token': consoleToken },
          body: JSON.stringify({ name, args }), signal: AbortSignal.timeout(25000),
        })
        if (owned !== target) { await reply.body?.cancel(); return { ok: false, error: 'CETVIA_QQ_UNAVAILABLE' } }
        const body = await reply.json()
        return body && typeof body.ok === 'boolean' ? body : { ok: false, error: 'CETVIA_QQ_UNAVAILABLE' }
      } catch { return { ok: false, error: 'CETVIA_QQ_UNAVAILABLE' } }
    },
    status,
    start,
    stop: () => run(async () => {
      if (!owned && !snowOwned && !qqRoot) return
      const bridgeStopped = await stopOwned()
      const snowStopped = await stopSnowOwned()
      const stopped = bridgeStopped && snowStopped
      message = stopped ? 'cetviabridge 与 Cetvia 启动的 QQ 服务已停止。' : '暂时无法停止自建服务，请稍后重试。'
      if (stopped) note('stopped')
    }),
    setMode: mode => run(() => {
      const saved = settings()
      if (saved.existingBridge) { showModeNotice = mode === 'bundled'; return }
      if (owned || snowOwned || qqRoot || !['bundled', 'external'].includes(mode)) return
      saveLocalJson(settingsFile, { ...saved, mode })
      showModeNotice = false
      message = null
    }),
    setPort: port => run(() => {
      if (owned || settings().mode !== 'bundled') return
      if (!allowedPort(port)) { message = '此端口不可用于内置桥接，请另选端口。'; return }
      saveLocalJson(configFile, { ...config(), port })
      message = null
    }),
    suspend,
    close() {
      shuttingDown = true
      return suspend()
    },
  }
}

module.exports = { createCetviaQqManager, readLocalJson, saveLocalJson, allowedPort }
