const test = require('node:test')
const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { PassThrough } = require('node:stream')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createFullscreenQuiet } = require('../electron/cetvia-fullscreen-quiet.cjs')

test('fullscreen watcher starts on demand, ignores a stopped child, and restores normal mode', t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cetvia-quiet-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const marker = path.join(directory, 'fullscreen-quiet.active')
  fs.writeFileSync(marker, '')
  const changes = []
  const children = []
  function launch(exe, args, options) {
    assert.deepEqual(args, ['watch-fullscreen', String(process.pid), marker])
    assert.equal(options.windowsHide, true)
    const child = new EventEmitter()
    child.stdout = new PassThrough()
    child.kill = () => { child.killed = true }
    children.push(child)
    return child
  }
  const service = createFullscreenQuiet({ helper: 'test', marker, changed: x => changes.push(x), launch })
  assert.equal(fs.existsSync(marker), false)
  service.setEnabled(false)
  assert.equal(children.length, 0)
  service.setEnabled(true)
  service.setEnabled(true)
  assert.equal(children.length, 1)
  const first = children[0]
  first.stdout.write('0\r\n1\r\n1\r\n')
  assert.deepEqual(changes, [{ active: true, unavailable: false }])
  service.setEnabled(false)
  assert.ok(first.killed)
  assert.deepEqual(service.status(), { active: false, unavailable: false })
  service.setEnabled(true)
  first.stdout.write('1\n')
  first.emit('close')
  assert.equal(children.length, 2)
  assert.equal(service.status().active, false)
  children[1].stdout.write('1\n0\n')
  assert.deepEqual(changes.map(x => x.active), [true, false, true, false])
  service.setEnabled(false)
  children[1].emit('close')
})

test('a bundled module gets an explicit suppressed receipt while the fullscreen lease exists', {
  skip: process.platform !== 'win32',
}, async t => {
  const { capability } = require('../tools/capabilities.cjs')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cetvia-quiet-notify-'))
  const marker = path.join(dir, 'fullscreen-quiet.active')
  const old = process.env.CETVIA_FULLSCREEN_QUIET_MARKER
  t.after(() => {
    if (old === undefined) delete process.env.CETVIA_FULLSCREEN_QUIET_MARKER
    else process.env.CETVIA_FULLSCREEN_QUIET_MARKER = old
    fs.rmSync(dir, { recursive: true, force: true })
  })
  fs.writeFileSync(marker, '')
  process.env.CETVIA_FULLSCREEN_QUIET_MARKER = marker
  const op = 'ui:notify'
  const result = await capability({ item: { manifest: { id: 'notice', name: '提醒', permissions: [op] }, source: 'builtin' },
    op, payload: { text: '测试提醒' }, granted: [op], dataDir: dir, signal: new AbortController().signal })
  assert.equal(result.shown, false)
  assert.match(result.reason, /全屏/)
})
