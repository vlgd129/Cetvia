const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { mkdir, mkdtemp, rename, rm, symlink, writeFile } = require('node:fs/promises')
const path = require('node:path')
const { PassThrough } = require('node:stream')
const test = require('node:test')
const { CHAT_URL, createCetviaLauncher } = require('../electron/cetvia-launcher.cjs')

const ready = { status: 'ready', mode: 'cetvia', url: 'http://127.0.0.1:3335/chat/' }
const notRunning = { status: 'not-running' }

async function fixture(t) {
  const parent = path.resolve(process.env.CETVIA_TEST_TEMP || path.join(__dirname, '..'))
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'cetvia-launch-fixture-'))
  t.after(async () => {
    const name = path.relative(parent, root)
    assert.match(name, /^cetvia-launch-fixture-[A-Za-z0-9]+$/)
    await rm(root, { recursive: true, force: true })
  })
  const files = ['runtime/node.exe', 'tools/control.mjs', 'Cetvia.cmd']
  await mkdir(path.join(root, 'runtime'))
  await mkdir(path.join(root, 'tools'))
  await Promise.all(files.map(file => writeFile(path.join(root, file), 'fixture')))
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
    format: 1, product: 'Cetvia', files: files.map(file => ({ path: file })),
  }))
  return root
}

function fakeControl(outputs, { ipc = false, stopDelay = 0, delayedStart = false } = {}) {
  const checks = { commands: [], killed: 0, disconnected: 0, exited: false }
  let controller
  function finish(child, code) {
    if (child === controller) {
      controller = undefined
      checks.exited = true
    }
    child.emit('close', code)
  }
  return {
    checks,
    spawnImpl(node, [script, ...args], options) {
      checks.commands.push({ node, script, args, options })
      const child = new EventEmitter()
      child.stdout = new PassThrough()
      child.kill = () => {
        checks.killed++
        finish(child, null)
      }
      if (args[0] === 'start') {
        controller = child
        child.connected = ipc
        child.disconnect = () => {
          child.connected = false
          checks.disconnected++
          queueMicrotask(() => finish(child, 0))
        }
      }
      const output = outputs.shift()
      queueMicrotask(() => {
        if (args[0] === 'start' && delayedStart) return
        child.stdout.write(JSON.stringify(output) + '\n')
        if (args[0] !== 'start') finish(child, 0)
        if (args[0] === 'stop' && controller && output.status === 'stopped') {
          const managed = controller
          setTimeout(() => finish(managed, 0), stopDelay)
        }
      })
      return child
    },
  }
}

test('missing or cancelled package cannot launch a process or browser', async () => {
  const missing = path.join(__dirname, 'missing-fixture')
  const options = { packageDirectory: missing, bundledDirectory: missing,
    spawnImpl() { assert.fail('unexpected process'); }, openExternal() { assert.fail('unexpected browser'); } }
  const launch = createCetviaLauncher(options)
  assert.deepEqual(await launch.openChat(), { ok: false, code: 'CETVIA_PACKAGE_NOT_FOUND' })
  const cancel = createCetviaLauncher({ ...options, async chooseDirectory() { return null } })
  assert.deepEqual(await cancel.openChat(), { ok: false, code: 'CETVIA_SELECTION_CANCELLED' })
})

test('can reopen an existing Cetvia instance without stopping the process it did not start', async t => {
  const root = await fixture(t)
  const urls = []
  const { checks, spawnImpl } = fakeControl([ready])
  const launch = createCetviaLauncher({ packageDirectory: root, spawnImpl, openExternal: url => urls.push(url) })
  assert.deepEqual(await launch.openChat(), { ok: true })
  await launch.close()
  assert.deepEqual(urls, [CHAT_URL])
  assert.deepEqual(checks.commands.map(command => command.args), [['status']])
  assert.equal(checks.killed, 0)
})

test('the slim release launches app-core without requiring the removed tools directory', async t => {
  const root = await fixture(t)
  await rename(path.join(root, 'tools'), path.join(root, 'app-core'))
  await writeFile(path.join(root, 'manifest.json'), JSON.stringify({
    format: 1, product: 'Cetvia', productVersion: '0.2.7', edition: 'release',
    files: ['runtime/node.exe', 'app-core/control.mjs', 'Cetvia.cmd'].map(file => ({ path: file })),
  }))
  const { checks, spawnImpl } = fakeControl([ready])
  const launch = createCetviaLauncher({ packageDirectory: root, spawnImpl, presentChat() {} })
  assert.deepEqual(await launch.openChat(), { ok: true })
  assert.equal(checks.commands[0].script, path.join(root, 'app-core/control.mjs'))
  assert.equal(await launch.close(), true)
})

test('a failed native unlock reports a retryable checkpoint while keeping the owned service running', async t => {
  const root = await fixture(t)
  const { checks, spawnImpl } = fakeControl([notRunning, ready, ready], { ipc: true })
  let attempts = 0
  const launch = createCetviaLauncher({ packageDirectory: root, spawnImpl,
    presentChat() {
      if (++attempts === 1) throw Object.assign(new Error('unavailable'), { code: 'CETVIA_UNLOCK_FAILED' })
    },
  })
  assert.deepEqual(await launch.openChat(), { ok: false, code: 'CETVIA_UNLOCK_FAILED' })
  assert.deepEqual(launch.getStatus(), { status: 'running' })
  assert.deepEqual(await launch.openChat(), { ok: true })
  assert.equal(await launch.close(), true)
  assert.deepEqual(checks.commands.map(command => command.args), [['status'], ['start', 'cetvia'], ['status']])
  assert.equal(checks.disconnected, 1)
})

test('one click starts bundled control in Cetvia mode and only the owned process is stopped', async t => {
  const root = await fixture(t)
  const urls = []
  const { checks, spawnImpl } = fakeControl([notRunning, ready, { status: 'stopped' }], { stopDelay: 20 })
  const launch = createCetviaLauncher({
    async chooseDirectory() { return root },
    spawnImpl, openExternal: url => urls.push(url),
    env: { SystemRoot: 'fixture', CETVIA_OPEN_BROWSER: '1', NODE_OPTIONS: 'fixture', WHALE_TOKEN: 'fixture' },
  })
  const first = launch.openChat()
  assert.equal(first, launch.openChat())
  assert.deepEqual(await first, { ok: true })
  assert.equal(await launch.close(), true)
  assert.equal(checks.exited, true, 'Stop must wait for the controller to close after acknowledgement')
  assert.deepEqual(urls, [CHAT_URL])
  assert.deepEqual(checks.commands.map(command => command.args), [['status'], ['start', 'cetvia'], ['stop']])
  for (const { node, script, options } of checks.commands) {
    assert.equal(node, path.join(root, 'runtime', 'node.exe'))
    assert.equal(script, path.join(root, 'tools', 'control.mjs'))
    assert.equal(options.cwd, root)
    assert.equal(options.shell, false)
    assert.equal(options.windowsHide, true)
    assert.deepEqual(options.env, { SystemRoot: 'fixture', NODE_DISABLE_COMPILE_CACHE: '1' })
  }
})

test('owned controller publishes tray states and shuts down through its dedicated IPC connection', async t => {
  const root = await fixture(t)
  const statuses = []
  const { checks, spawnImpl } = fakeControl([notRunning, ready], { ipc: true })
  const launch = createCetviaLauncher({ packageDirectory: root, spawnImpl, presentChat() {},
    onStatus: ({ status }) => statuses.push(status) })
  assert.deepEqual(launch.getStatus(), { status: 'stopped' })
  assert.deepEqual(await launch.openChat(), { ok: true })
  assert.deepEqual(launch.getStatus(), { status: 'running' })
  assert.equal(await launch.close(), true)
  assert.deepEqual(statuses, ['starting', 'running', 'stopped'])
  assert.equal(checks.disconnected, 1)
  assert.equal(checks.killed, 0)
  assert.equal(checks.exited, true)
  assert.deepEqual(checks.commands.map(command => command.args), [['status'], ['start', 'cetvia']])
  assert.deepEqual(checks.commands[1].options.stdio, ['ignore', 'pipe', 'ignore', 'ipc'])
})

test('quit during startup stops only the child it spawned and never stops another instance via the control pipe', async t => {
  const root = await fixture(t)
  const { checks, spawnImpl } = fakeControl([notRunning, ready], { ipc: true, delayedStart: true })
  const started = Promise.withResolvers()
  const launch = createCetviaLauncher({ packageDirectory: root, presentChat() { assert.fail('app is quitting') },
    spawnImpl(...args) {
      const child = spawnImpl(...args)
      if (args[1][1] === 'start') started.resolve()
      return child
    },
  })
  const opening = launch.openChat()
  await started.promise
  assert.equal(await launch.close(), true)
  assert.deepEqual(await opening, { ok: false, code: 'CETVIA_CONTROL_FAILED' })
  assert.deepEqual(checks.commands.map(command => command.args), [['status'], ['start', 'cetvia']])
  assert.equal(checks.disconnected, 1)
})

test('refuses to launch a browser for legacy modes, external URLs or redirected launch files', async t => {
  const root = await fixture(t)
  const openExternal = () => assert.fail('unexpected browser')
  const external = { ...ready, url: 'https://example.test/' }
  for (const state of [{ ...ready, mode: 'chat' }, { ...ready, url: 'http://127.0.0.1:3333/chat/' }, external]) {
    const { checks, spawnImpl } = fakeControl([state])
    const launch = createCetviaLauncher({ packageDirectory: root, spawnImpl, openExternal })
    assert.deepEqual(await launch.openChat(), { ok: false, code: 'CETVIA_OTHER_MODE' })
    assert.deepEqual(checks.commands.map(command => command.args), [['status']])
  }
  const { checks, spawnImpl } = fakeControl([notRunning, external])
  const launch = createCetviaLauncher({ packageDirectory: root, spawnImpl, openExternal })
  assert.deepEqual(await launch.openChat(), { ok: false, code: 'CETVIA_CONTROL_FAILED' })
  assert.equal(checks.killed, 1)

  const tools = path.join(root, 'tools')
  const redirected = path.join(root, 'redirected-tools')
  await rename(tools, redirected)
  await symlink(redirected, tools, 'junction')
  const unsafe = createCetviaLauncher({ packageDirectory: root,
    spawnImpl() { assert.fail('unexpected process') }, openExternal })
  assert.deepEqual(await unsafe.openChat(), { ok: false, code: 'CETVIA_PACKAGE_NOT_FOUND' })
})

test('native chat opens with a verified package and only local DeepSeek startup URLs can open externally', async t => {
  const root = await fixture(t)
  const token = 'a'.repeat(32)
  const dshUrl = 'http://127.0.0.1:3334/?token=' + token
  const login = { ...ready, loginUrl: CHAT_URL + 'login', dshUrl }
  const { checks, spawnImpl } = fakeControl([ready, login,
    { ...login, dshUrl: 'https://example.test/?token=' + token },
    { ...login, dshUrl: dshUrl + '&foo=bar' }, { ...login, loginUrl: 'https://example.test/' }])
  const shown = []
  const opened = []
  const launch = createCetviaLauncher({ packageDirectory: root, spawnImpl,
    presentChat: input => shown.push(input), openExternal: url => opened.push(url) })
  assert.equal(await launch.openLogin(), false)
  assert.deepEqual(await launch.openChat(), { ok: true })
  assert.deepEqual(shown, [{ url: CHAT_URL, root }])
  assert.equal(await launch.openLogin(), true)
  for (let attempt = 0; attempt < 3; attempt += 1) assert.equal(await launch.openLogin(), false)
  assert.deepEqual(opened, [dshUrl])
  await launch.close()
  assert.deepEqual(checks.commands.map(command => command.args), Array.from({ length: 5 }, () => ['status']))
})
