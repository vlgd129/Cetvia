const fs = require('node:fs')
const path = require('node:path')
const { createNodeChild } = require('./cetvia-node-child.cjs')
const { randomBytes, randomUUID } = require('node:crypto')
const { once } = require('node:events')
const { setTimeout: delay } = require('node:timers/promises')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')

const errors = {
  CETVIA_STARMAP_PORT_BUSY: '3336 星图端口已被其他服务使用，未停止或接管它。',
  CETVIA_STARMAP_NOT_INSTALLED: '内置星图文件不完整，请重新解压完整 Cetvia 包。',
  CETVIA_STARMAP_MEMORY_UNAVAILABLE: '本机记忆尚未就绪，请先打开本机记忆页面。',
  CETVIA_STARMAP_START_FAILED: '内置星图暂时无法启动，请查看 local/logs/starmap.log。',
  CETVIA_STARMAP_CLOSED: '应用正在退出，星图未重新启动。',
}
const failure = code => Object.assign(Error(code), { code })

function regularFile(file) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, fs.realpathSync.native(file))) throw failure('UNSAFE_FILE')
}

function configuredBridgeDb(local) {
  const settings = path.join(local, 'cetvia-config.json')
  try {
    regularFile(settings)
    if (fs.statSync(settings).size > 4096) return undefined
    const value = JSON.parse(fs.readFileSync(settings, 'utf8').replace(/^\uFEFF/, ''))
    const config = value.existingBridge?.bridgeConfig
    if (value.mode !== 'existing-bridge' || typeof config !== 'string' || !/^[a-z]:[\\/]/i.test(config) ||
        path.basename(config).toLowerCase() !== 'config.json') return undefined
    const file = path.resolve(config)
    regularFile(file)
    const database = path.join(path.dirname(file), 'memory', 'starmap.db')
    regularFile(database)
    return database
  } catch { return undefined }
}

function createCetviaStarmapManager({ packageRoot, local, port = 3336, databasePath = path.join(local, 'memory.db'),
  nodeExecutable = path.join(packageRoot, 'runtime', 'node.exe'),
  forkImpl = createNodeChild, fetchImpl = fetch, startupTimeoutMs = 7000 } = {}) {
  const entry = path.join(packageRoot, 'cetviabridge', 'starmap', 'starmap-serve.mjs')
  const database = databasePath
  let current
  let starting
  let stopping
  let closing
  let closed = false
  let lastMessage = ''
  let activePort = port

  function surface(livePort, target) {
    const origin = 'http://127.0.0.1:' + livePort
    return { ok: true, url: origin + '/starmap/galaxy', owned: Boolean(target && !target.exited),
      ...(target?.bridgeReady && !target.exited ? {
        bridgeUrl: origin + '/bridge/' + target.bridgeAccess + '/starmap/galaxy',
      } : {}) }
  }

  function log(line) {
    try {
      const directory = createOwnDirectory(path.join(local, 'logs'))
      const file = path.join(directory, 'starmap.log')
      if (fs.existsSync(file)) {
        regularFile(file)
        if (fs.statSync(file).size > 1024 * 1024) fs.writeFileSync(file, '', { mode: 0o600 })
      }
      fs.appendFileSync(file, new Date().toISOString() + ' ' + String(line).slice(0, 1000) + '\n', { mode: 0o600 })
    } catch { /* log failure cannot grant process ownership */ }
  }

  async function health(checkPort = activePort) {
    if (!checkPort) return { listening: false, matching: false }
    try {
      const response = await fetchImpl('http://127.0.0.1:' + checkPort + '/healthz', {
        redirect: 'error', signal: AbortSignal.timeout(900), cache: 'no-store',
      })
      let value = null
      if (response.status === 200 && response.headers.get('content-type')?.startsWith('application/json')) {
        const reader = response.body.getReader()
        const chunks = []
        let bytes = 0
        try {
          for (;;) {
            const { value: chunk, done } = await reader.read()
            if (done) break
            bytes += chunk.byteLength
            if (bytes > 8192) throw Error('oversized health')
            chunks.push(chunk)
          }
          value = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'))
        } finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
      } else void response.body?.cancel().catch(() => {})
      const matching = value?.ok === true && typeof value.dbPath === 'string' &&
        path.relative(path.resolve(database), path.resolve(value.dbPath)) === '' &&
        (value.product === 'CetviaStarmap' || value.product === undefined)
      return { listening: true, matching }
    } catch (error) {
      // An unrelated listener may close the HTTP connection; that is still an
      // occupied port. Probe TCP separately before deciding to spawn.
      const { connect } = require('node:net')
      const listening = await new Promise(resolve => {
        const socket = connect({ host: '127.0.0.1', port: checkPort, timeout: 500 })
        socket.once('connect', () => { socket.destroy(); resolve(true) })
        socket.once('error', () => { socket.destroy(); resolve(false) })
        socket.once('timeout', () => { socket.destroy(); resolve(false) })
      })
      return { listening, matching: false }
    }
  }

  async function stopOwned() {
    const target = current
    if (!target || target.exited) return true
    const exited = once(target.child, 'exit').then(() => true, () => true)
    try { target.child.send({ type: 'shutdown', nonce: target.nonce }) } catch { /* exit might be underway */ }
    if (await Promise.race([exited, delay(2500).then(() => false)])) return true
    // Only this exact ChildProcess can be terminated. Never stop a listener
    // found by port or PID, and never stop an existing service that we reused.
    try { target.child.kill() } catch { /* process might have exited */ }
    return await Promise.race([exited, delay(1500).then(() => false)])
  }

  async function launch() {
    if (closed) throw failure('CETVIA_STARMAP_CLOSED')
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw failure('CETVIA_STARMAP_PORT_BUSY')
    try { regularFile(database) } catch { throw failure('CETVIA_STARMAP_MEMORY_UNAVAILABLE') }
    const existing = await health()
    if (existing.matching) return surface(activePort, current)
    if (existing.listening) throw failure('CETVIA_STARMAP_PORT_BUSY')
    try {
      regularFile(entry); regularFile(nodeExecutable)
      if (path.relative(local, fs.realpathSync.native(local))) throw Error('redirected')
    } catch { throw failure('CETVIA_STARMAP_NOT_INSTALLED') }
    if (closed) throw failure('CETVIA_STARMAP_CLOSED')
    const nonce = randomUUID()
    const bridgeDbPath = configuredBridgeDb(local)
    const target = { nonce, exited: false, bridgeAccess: bridgeDbPath ? randomBytes(24).toString('hex') : '' }
    createOwnDirectory(path.join(local, 'logs'))
    const temporary = createOwnDirectory(path.join(local, 'desktop', 'temp'))
    target.child = forkImpl(entry, ['--port', String(port), '--db', database, '--local', local], {
      execPath: nodeExecutable, execArgv: [], cwd: packageRoot, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe', 'ipc'], env: { ...process.env, TEMP: temporary, TMP: temporary,
        NODE_OPTIONS: '', NODE_PATH: '', NODE_COMPILE_CACHE: '', NODE_V8_COVERAGE: '',
        NODE_DISABLE_COMPILE_CACHE: '1', CETVIA_STARMAP_NONCE: nonce,
        CETVIA_STARMAP_BRIDGE_DB: bridgeDbPath ?? '', CETVIA_STARMAP_BRIDGE_ACCESS: target.bridgeAccess },
    })
    current = target
    target.child.on('error', error => { if (!target.child.pid) target.exited = true; log(error.code || 'child-error') })
    target.child.once('exit', () => { target.exited = true })
    target.child.stdout?.on('data', value => log(String(value)))
    target.child.stderr?.on('data', value => log(String(value)))
    const deadline = Date.now() + startupTimeoutMs
    let readyPort
    const receive = value => {
      if (value?.type === 'ready' && value.nonce === nonce && Number.isInteger(value.port) && value.port > 0 && value.port <= 65535) {
        readyPort = value.port
        target.bridgeReady = Boolean(target.bridgeAccess && value.bridgeReady === true)
      }
    }
    target.child.on('message', receive)
    try {
      while (!target.exited && !closed && Date.now() < deadline) {
        if (readyPort) {
          activePort = readyPort
          if ((await health()).matching) return surface(activePort, target)
        }
        await delay(40)
      }
      await stopOwned()
      throw failure(closed ? 'CETVIA_STARMAP_CLOSED' : 'CETVIA_STARMAP_START_FAILED')
    } finally { target.child.removeListener('message', receive) }
  }

  function open() {
    if (starting) return starting
    starting = Promise.resolve(stopping).then(launch).catch(error => {
      log('startup failure ' + String(error?.code || '') + ' ' + String(error?.message || 'unknown').slice(0, 700))
      const code = Object.hasOwn(errors, error.code) ? error.code : 'CETVIA_STARMAP_START_FAILED'
      lastMessage = errors[code]
      return { ok: false, code, message: lastMessage }
    }).finally(() => { starting = undefined })
    return starting
  }

  async function status() {
    const state = await health()
    return { running: state.matching, owned: Boolean(current && !current.exited), port: activePort, message: lastMessage }
  }

  function stop() {
    if (stopping) return stopping
    const pending = starting
    stopping = (async () => { if (pending) await pending; return stopOwned() })().finally(() => { stopping = undefined })
    return stopping
  }
  function close() {
    if (closing) return closing
    closed = true
    closing = stop().then(stopped => {
      if (!stopped) closing = undefined
      return stopped
    }, error => {
      closing = undefined
      throw error
    })
    return closing
  }
  return { open, status, stop, close }
}

module.exports = { createCetviaStarmapManager }
