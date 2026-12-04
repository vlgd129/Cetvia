const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const test = require('node:test')
const { createCetviaSplash } = require('../electron/cetvia-splash.cjs')

function fixture({ reduced = false } = {}) {
  let time = 0, serial = 0, reveals = 0, cancels = 0, quitting = false
  const jobs = new Map(), windows = []
  let completeExpansion
  class Window extends EventEmitter {
    constructor(options) {
      super(); this.options = options; this.shown = 0; this.destroyed = false
      this.bounds = { x: options.x ?? 0, y: options.y ?? 0, width: options.width, height: options.height }; this.boundsHistory = []
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: handler => { this.popup = handler },
        executeJavaScript: script => script.includes('CETVIA_COMPOSITOR_EXPAND') ? new Promise(resolve => { completeExpansion = resolve }) : Promise.resolve(script.includes('matchMedia') ? reduced : undefined),
        session: { setPermissionRequestHandler: handler => { this.permission = handler },
          setPermissionCheckHandler: handler => { this.permissionCheck = handler },
          webRequest: { onBeforeRequest: handler => { this.network = handler } } },
      }); windows.push(this)
    }
    setMenuBarVisibility() {}
    isDestroyed() { return this.destroyed }
    isMinimized() { return false }
    show() { this.shown++ }
    focus() {}
    moveTop() {}
    setIgnoreMouseEvents(value) { this.ignoresMouse = value }
    setOpacity(value) { this.opacity = value }
    getBounds() { return { ...this.bounds } }
    setBounds(value) { this.bounds = value; this.boundsHistory.push(value) }
    destroy() { this.destroyed = true; this.emit('closed') }
    loadFile(file) { this.file = file; return Promise.resolve() }
  }
  const intro = createCetviaSplash({ BrowserWindow: Window, onReveal: () => reveals++,
    targetBounds: () => ({ x: 60, y: 40, width: 1280, height: 820 }),
    onCancel: () => cancels++, isQuitting: () => quitting, now: () => time,
    setTimer(callback, ms) { const id = ++serial; jobs.set(id, { at: time + ms, callback }); return id },
    clearTimer: id => jobs.delete(id) })
  function tick(ms) {
    const target = time + ms
    while (true) {
      const next = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0]
      if (!next || next[1].at > target) break
      time = next[1].at; jobs.delete(next[0]); next[1].callback()
    }
    time = target
  }
  return { intro, windows, jobs, tick, reveals: () => reveals, cancels: () => cancels,
    quit: () => { quitting = true },
    async ready() { windows[0].emit('ready-to-show'); await Promise.resolve() },
    async expanded() { completeExpansion?.({expanded:true,rendererFps:60}); await Promise.resolve() } }
}

test('startup waits for actual app readiness and minimum visible animation, then destroys the splash', async () => {
  const f = fixture(); f.intro.open(); await f.ready()
  f.intro.markReady(); f.tick(1449); assert.equal(f.reveals(), 0)
  f.tick(1); assert.equal(f.reveals(), 0); assert.equal(f.windows[0].ignoresMouse, true)
  f.tick(220); assert.equal(f.windows[0].boundsHistory.length, 0)
  assert.equal(f.intro.isActive(), true); assert.equal(f.reveals(), 0)
  await f.expanded(); assert.equal(f.reveals(), 1); assert.equal(f.intro.metrics().rendererFps, 60)
  assert.deepEqual(f.windows[0].bounds, { x: 60, y: 40, width: 1280, height: 820 })
  f.tick(160); assert.equal(f.windows[0].destroyed, true); assert.equal(f.jobs.size, 0)
})
test('a delayed or failed splash cannot hide the app beyond the bounded startup deadline', async () => {
  const f = fixture(); f.intro.open(); f.tick(6000)
  assert.equal(f.reveals(), 1); f.tick(160); assert.equal(f.intro.isActive(), false)
})
test('Enter/Escape skip animation once app is ready without prematurely exposing an unready app', async () => {
  const f = fixture(); f.intro.open(); await f.ready()
  let prevented = false
  f.windows[0].webContents.emit('before-input-event', { preventDefault: () => { prevented = true } }, { type: 'keyDown', key: 'Escape' })
  assert.equal(prevented, true); assert.equal(f.reveals(), 0)
  f.intro.markReady(); assert.equal(f.reveals(), 1); f.tick(10000); assert.equal(f.reveals(), 1)
})
test('quitting during animation cancels all callbacks and never reopens the application', async () => {
  const f = fixture(); f.intro.open(); await f.ready(); f.intro.markReady()
  f.quit(); f.intro.dispose(); f.tick(10000)
  assert.equal(f.reveals(), 0); assert.equal(f.jobs.size, 0); assert.equal(f.windows[0].destroyed, true)
})
test('reopening or activating the application never creates or replays a second intro', async () => {
  const f = fixture(); assert.equal(f.intro.open(), true); f.intro.open(); f.intro.focus()
  assert.equal(f.windows.length, 1); await f.ready(); f.intro.markReady(); f.tick(2400)
  assert.equal(f.intro.open(), false); assert.equal(f.intro.focus(), false); assert.equal(f.windows.length, 1)
})
test('the splash uses no app preload and permits only local files with denied permissions and popups', async () => {
  const f = fixture(); f.intro.open(); const window = f.windows[0]
  assert.equal(window.options.webPreferences.preload, undefined)
  assert.equal(window.options.webPreferences.sandbox, true); assert.equal(window.options.webPreferences.nodeIntegration, false)
  assert.deepEqual(window.popup(), { action: 'deny' }); assert.equal(window.permissionCheck(), false)
  for (const [url, denied] of [['file:///splash.html', false], ['http://127.0.0.1:3100/', true], ['https://example.com', true]]) {
    let result; window.network({ url }, value => { result = value.cancel }); assert.equal(result, denied)
  }
})
test('system reduced motion skips decorative waiting and window close requests app exit', async () => {
  const f = fixture({ reduced: true }); f.intro.open(); f.intro.markReady()
  await f.ready(); await Promise.resolve(); assert.equal(f.reveals(), 1)
  const close = fixture(); close.intro.open(); close.windows[0].emit('close', { preventDefault() {} })
  assert.equal(close.cancels(), 1); close.tick(10000); assert.equal(close.reveals(), 0)
})
test('renderer failure reveals the app once and ignores subsequent delayed readiness events', async () => {
  const f = fixture(); f.intro.open(); f.windows[0].webContents.emit('render-process-gone')
  assert.equal(f.reveals(), 1); await f.ready(); assert.equal(f.windows[0].shown, 0)
  f.intro.markReady(); f.tick(10000); assert.equal(f.reveals(), 1)
})
test('quitting midway through expansion cancels native resize callbacks without showing the main window', async () => {
  const f = fixture(); f.intro.open(); await f.ready(); f.intro.markReady(); f.tick(1700)
  const count = f.windows[0].boundsHistory.length
  assert.equal(count, 0); assert.equal(f.windows[0].options.transparent, true); assert.equal(f.intro.focus(), true); assert.equal(f.reveals(), 0)
  f.quit(); f.intro.dispose(); f.tick(10000)
  assert.equal(f.windows[0].boundsHistory.length, count); assert.equal(f.reveals(), 0)
  assert.equal(f.jobs.size, 0)
})
test('skip during expansion reveals immediately, and closing during expansion cancels instead of reviving the app', async () => {
  const f = fixture(); f.intro.open(); await f.ready(); f.intro.markReady(); f.tick(1700)
  f.intro.skip(); assert.equal(f.reveals(), 1); f.tick(10000); assert.equal(f.reveals(), 1)
  const close = fixture(); close.intro.open(); await close.ready(); close.intro.markReady(); close.tick(1700)
  close.windows[0].emit('close', { preventDefault() {} }); close.tick(10000)
  assert.equal(close.cancels(), 1); assert.equal(close.reveals(), 0)
})
