const { spawn } = require('node:child_process')
const { lstat, readFile, realpath } = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')

const CHAT_URL = 'http://127.0.0.1:3335/chat/'
const CHAT_ORIGIN = new URL(CHAT_URL).origin
const START_TIMEOUT = 15000
const STOP_TIMEOUT = 16000
const IPC_STOP_GRACE = 8000
const READY_RETRIES = 12
const CONTROL_FILES = ['runtime/node.exe', 'Cetvia.cmd']

function failure(code) {
  return Object.assign(new Error(code), { code })
}

async function packageFile(root, name) {
  const file = path.join(root, name)
  const info = await lstat(file)
  if (!info.isFile() || info.nlink !== 1 || path.relative(file, await realpath(file))) {
    throw failure('CETVIA_PACKAGE_INVALID')
  }
  return { file, info }
}

async function findPackage(folder) {
  if (!folder || !/^[a-z]:[\\/]/i.test(folder)) return null
  try {
    const root = path.resolve(folder)
    if (root === path.parse(root).root || path.relative(root, await realpath(root))) return null
    const { file, info } = await packageFile(root, 'manifest.json')
    if (info.size > 2 * 1024 * 1024) return null
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    const scriptName = manifest?.files?.some(entry => entry?.path === 'app-core/control.mjs')
      ? 'app-core/control.mjs' : 'tools/control.mjs'
    if (manifest?.format !== 1 || manifest.product !== 'Cetvia' || !Array.isArray(manifest.files) ||
        ![...CONTROL_FILES, scriptName].every(name => manifest.files.some(entry => entry?.path === name))) return null
    const [node, script] = await Promise.all(['runtime/node.exe', scriptName].map(name => packageFile(root, name)))
    return { root, node: node.file, script: script.file }
  } catch {
    return null
  }
}

function workerEnv(env) {
  const keep = /^(APPDATA|COMMONPROGRAMFILES|COMSPEC|HOMEDRIVE|HOMEPATH|LANG|LOCALAPPDATA|LOGNAME|NUMBER_OF_PROCESSORS|OS|PATH|PATHEXT|PROCESSOR_ARCHITECTURE|PROGRAMDATA|PROGRAMFILES(\(X86\))?|SYSTEMDRIVE|SYSTEMROOT|USER|USERNAME|USERPROFILE|WINDIR)$/i
  return { ...Object.fromEntries(Object.entries(env).filter(([name]) => keep.test(name))), NODE_DISABLE_COMPILE_CACHE: '1' }
}

function isChatReady(state) {
  return state?.status === 'ready' && state.mode === 'cetvia' && state.url === CHAT_URL
}

function dshLoginUrl(state) {
  if (!isChatReady(state) || state.loginUrl !== CHAT_URL + 'login') return null
  const match = /^http:\/\/127\.0\.0\.1:(\d{4,5})\/\?token=[A-Za-z0-9_-]{32,128}$/.exec(state.dshUrl ?? '')
  if (!match || Number(match[1]) < 1024 || Number(match[1]) > 65535 || Number(match[1]) === 3335) return null
  return state.dshUrl
}

function runControl(pkg, args, spawnImpl, env, onStart) {
  const start = args[0] === 'start'
  return new Promise((resolve, reject) => {
    const child = spawnImpl(pkg.node, [pkg.script, ...args], {
      cwd: pkg.root, env: workerEnv(env), stdio: start ? ['ignore', 'pipe', 'ignore', 'ipc'] : ['ignore', 'pipe', 'ignore'],
      windowsHide: true, shell: false,
    })
    const closed = new Promise(resolve => {
      child.once('exit', resolve)
      child.once('close', resolve)
    })
    if (start) onStart({ pkg, child, closed, ready: false })
    let buffer = ''
    let output
    let settled = false
    function finish(error, state) {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve({ state, child })
    }
    function terminate(code) {
      finish(failure(code))
      if (!start) {
        try { child.kill() } catch { /* The control command already ended. */ }
      }
    }
    const timer = setTimeout(() => terminate('CETVIA_CONTROL_TIMEOUT'), START_TIMEOUT)
    child.on('error', () => finish(failure('CETVIA_CONTROL_FAILED')))
    child.once('close', code => {
      if (!start && code === 0 && output) finish(null, output)
      else finish(failure('CETVIA_CONTROL_FAILED'))
    })
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      if (settled) return
      buffer += chunk
      if (buffer.length > 8192) return terminate('CETVIA_CONTROL_FAILED')
      const lines = buffer.split('\n')
      buffer = lines.pop()
      for (const line of lines) {
        if (!line.trim()) continue
        try { output = JSON.parse(line) } catch { return terminate('CETVIA_CONTROL_FAILED') }
        if (start) {
          if (!isChatReady(output)) return terminate('CETVIA_CONTROL_FAILED')
          return finish(null, output)
        }
      }
    })
  })
}

async function waitForExit(closed, timeout) {
  let timer
  try {
    return await Promise.race([
      closed.then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), timeout) }),
    ])
  } finally { clearTimeout(timer) }
}

function createCetviaLauncher({
  packageDirectory, bundledDirectory, chooseDirectory, openExternal, presentChat, onStatus = () => {},
  spawnImpl = spawn, env = process.env,
}) {
  let selectedDirectory
  let owned
  let opening
  let closing
  let status = 'stopped'

  function updateStatus(next) {
    if (next === status) return
    status = next
    onStatus({ status: next })
  }

  function claim(record) {
    owned = record
    void record.closed.then(() => {
      if (owned === record) {
        owned = undefined
        updateStatus('stopped')
      }
    })
  }

  async function stopOwned(record) {
    if (record !== owned) return true
    if (record.child.connected) {
      try { record.child.disconnect() } catch { /* The child may already be shutting down. */ }
      if (await waitForExit(record.closed, IPC_STOP_GRACE)) return true
    }
    if (record !== owned) return true
    if (!record.ready) {
      try { record.child.kill() } catch { /* The child may already have exited. */ }
      return waitForExit(record.closed, IPC_STOP_GRACE)
    }
    void runControl(record.pkg, ['stop'], spawnImpl, env).catch(() => {})
    return waitForExit(record.closed, STOP_TIMEOUT)
  }

  async function open() {
    let pkg = await findPackage(selectedDirectory)
    if (!pkg) {
      for (const folder of [packageDirectory, bundledDirectory]) {
        pkg = await findPackage(folder)
        if (pkg) break
      }
      if (!pkg && chooseDirectory) {
        const folder = await chooseDirectory()
        if (!folder) return { ok: false, code: 'CETVIA_SELECTION_CANCELLED' }
        pkg = await findPackage(folder)
      }
      if (!pkg) return { ok: false, code: 'CETVIA_PACKAGE_NOT_FOUND' }
      selectedDirectory = pkg.root
    }
    if (closing) return { ok: false, code: 'CETVIA_CLOSING' }

    const status = async () => (await runControl(pkg, ['status'], spawnImpl, env)).state
    let state = await status()
    for (let attempt = 0; state?.status === 'starting' && attempt < READY_RETRIES; attempt++) {
      await delay(250)
      state = await status()
    }
    if (closing) return { ok: false, code: 'CETVIA_CLOSING' }
    if (state?.status === 'starting') return { ok: false, code: 'CETVIA_CONTROL_TIMEOUT' }
    if (state?.status === 'not-running') {
      const { child } = await runControl(pkg, ['start', 'cetvia'], spawnImpl, env, claim)
      if (owned?.child !== child) return { ok: false, code: 'CETVIA_CONTROL_FAILED' }
      owned.ready = true
    } else if (!isChatReady(state)) {
      return { ok: false, code: 'CETVIA_OTHER_MODE' }
    }
    if (closing) return { ok: false, code: 'CETVIA_CLOSING' }
    updateStatus('running')
    if (presentChat) await presentChat({ url: CHAT_URL, root: pkg.root })
    else await openExternal(CHAT_URL)
    return { ok: true }
  }

  return {
    openChat() {
      if (closing) return Promise.resolve({ ok: false, code: 'CETVIA_CLOSING' })
      if (!opening) {
        if (status !== 'running') updateStatus('starting')
        opening = open().catch(async error => {
          if (owned && !owned.ready && !closing) await stopOwned(owned)
          const code = error?.code
          return { ok: false, code: ['CETVIA_CONTROL_TIMEOUT', 'CETVIA_CONTROL_FAILED', 'CETVIA_UNLOCK_FAILED'].includes(code)
            ? code : 'CETVIA_OPEN_FAILED' }
        }).finally(() => {
          if (status === 'starting') updateStatus('stopped')
          opening = undefined
        })
      }
      return opening
    },
    async openLogin() {
      if (!selectedDirectory || closing) return false
      try {
        const pkg = await findPackage(selectedDirectory)
        if (!pkg || closing) return false
        const { state } = await runControl(pkg, ['status'], spawnImpl, env)
        const url = dshLoginUrl(state)
        if (!url || closing) return false
        await openExternal(url)
        return true
      } catch {
        return false
      }
    },
    getStatus() { return { status } },
    close() {
      closing ??= Promise.resolve().then(async () => {
        if (owned && !await stopOwned(owned)) return false
        updateStatus('stopped')
        return true
      }).then(ok => {
        if (!ok) closing = undefined
        return ok
      })
      return closing
    },
  }
}

module.exports = { CHAT_ORIGIN, CHAT_URL, createCetviaLauncher }
