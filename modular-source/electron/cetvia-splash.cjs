const path = require('node:path')

// The intro is a separate sandboxed window so the native chat view cannot cover
// it. It has no preload, credentials or IPC. Loading the actual app runs in parallel.
function createCetviaSplash({ BrowserWindow, html = path.join(__dirname, 'splash.html'), icon,
  onReveal, onCancel, targetBounds = () => null, isQuitting = () => false,
  minimumMs = 1450, maximumMs = 6000, expandMs = 440,
  fadeMs = 160, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout }) {
  let window
  let started = false
  let active = false
  let ready = false
  let finishing = false
  let dismissed = false
  let reducedMotion = false
  let revealed = false
  let visibleAt
  let motionMetrics = null
  const timers = new Set()

  function later(callback, ms) {
    const timer = setTimer(() => { timers.delete(timer); callback() }, ms)
    timers.add(timer)
    return timer
  }
  function cancelTimers() { for (const timer of timers) clearTimer(timer); timers.clear() }
  function destroy() {
    const current = window
    window = undefined
    if (current && !current.isDestroyed()) current.destroy()
  }
  function reveal() {
    if (!active || isQuitting()) { dispose(); return }
    if (revealed) return
    revealed = true
    try { onReveal() } finally {
      // Reveal the already-painted main window first; the splash fades over it.
      const current = window
      if (current && !current.isDestroyed()) {
        current.moveTop()
        current.setIgnoreMouseEvents(true)
        void current.webContents.executeJavaScript(
          "document.documentElement.classList.add('leaving')", true).catch(() => {})
      }
      later(() => { active = false; destroy() }, dismissed || reducedMotion ? 0 : fadeMs)
    }
  }
  function finish(immediate = false) {
    if (!active || finishing) return
    if (isQuitting()) { dispose(); return }
    finishing = true
    cancelTimers()
    const current = window
    if (immediate || dismissed || reducedMotion || !ready || visibleAt === undefined ||
        !current || current.isDestroyed()) { reveal(); return }
    current.setIgnoreMouseEvents(true)
    // CSS transform/opacity stay on compositor layers. In particular, do not
    // resize the native window or send a main-process callback every frame.
    void current.webContents.executeJavaScript(`/* CETVIA_COMPOSITOR_EXPAND */
      new Promise(resolve => {
        const root = document.documentElement, intro = document.querySelector('.intro');
        const intervals = []; let last, frame, done = false;
        const finish = () => {
          if (done) return; done = true; cancelAnimationFrame(frame);
          intro.removeEventListener('transitionend', ended);
          const sorted = intervals.slice().sort((a,b) => a-b);
          const mean = intervals.reduce((a,b) => a+b,0) / Math.max(1,intervals.length);
          resolve({ expanded:true, rendererFrames:intervals.length,
            rendererFps:mean ? 1000/mean : 0,
            p95Ms:sorted[Math.min(sorted.length-1, Math.floor(sorted.length*.95))] || 0,
            longFrames:intervals.filter(ms => ms>25).length, durationMs:${expandMs} });
        };
        const ended = event => { if(event.target===intro && event.propertyName==='transform') finish(); };
        const sample = at => { if(done) return; if(last!==undefined) intervals.push(at-last); last=at; frame=requestAnimationFrame(sample); };
        intro.getBoundingClientRect();
        requestAnimationFrame(() => requestAnimationFrame(() => {
          intro.addEventListener('transitionend', ended);
          root.classList.add('expanding'); frame=requestAnimationFrame(sample);
          setTimeout(finish, ${expandMs + 100});
        }));
      })`, true).then(result => {
      if (result?.expanded === true && active && !revealed) {
        motionMetrics = result
        cancelTimers()
        reveal()
      }
    }).catch(() => { if (active) reveal() })
    later(reveal, expandMs + 180)
  }
  function tryFinish() {
    if (!active || !ready || visibleAt === undefined) return
    const remaining = dismissed ? 0 : minimumMs - (now() - visibleAt)
    if (remaining <= 0) finish()
    else later(() => finish(), remaining)
  }
  function skip() {
    dismissed = true
    if (finishing && !revealed) { cancelTimers(); reveal(); return }
    tryFinish()
  }
  function focus() {
    if (!active || !window || window.isDestroyed()) return false
    if (window.isMinimized()) window.restore()
    if (visibleAt !== undefined) { window.show(); window.focus() }
    return true
  }
  function open() {
    if (started || isQuitting()) return false
    started = true
    active = true
    try {
      let target
      try { target = targetBounds() } catch { /* A standalone intro can use the default size. */ }
      const validBounds = target && ['x', 'y', 'width', 'height'].every(key => Number.isFinite(target[key])) && target.width > 0 && target.height > 0
      const width = validBounds ? Math.round(target.width) : 680
      const height = validBounds ? Math.round(target.height) : 440
      const initialX = Math.min(1, 680 / width), initialY = Math.min(1, 440 / height)
      window = new BrowserWindow({ width, height, show: false,
        ...(validBounds ? { x: Math.round(target.x), y: Math.round(target.y) } : {}),
        title: 'Cetvia · 正在启航', icon, frame: false, resizable: false,
        maximizable: false, minimizable: false, fullscreenable: false,
        alwaysOnTop: false, skipTaskbar: false, transparent: true, hasShadow: false,
        thickFrame: false, backgroundColor: '#00000000',
        autoHideMenuBar: true,
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
          webviewTag: false, devTools: false, backgroundThrottling: false,
          partition: 'cetvia-startup-animation' },
      })
      const current = window
      current.setMenuBarVisibility(false)
      current.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      current.webContents.on('will-navigate', event => event.preventDefault())
      current.webContents.on('will-attach-webview', event => event.preventDefault())
      current.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
      current.webContents.session.setPermissionCheckHandler(() => false)
      current.webContents.session.webRequest.onBeforeRequest((details, callback) => {
        callback({ cancel: !details.url.startsWith('file:') && details.url !== 'about:blank' })
      })
      current.webContents.on('before-input-event', (event, input) => {
        if (input.type === 'keyDown' && (input.key === 'Escape' || input.key === 'Enter')) {
          event.preventDefault(); skip()
        }
      })
      current.once('ready-to-show', () => {
        if (!active || finishing || isQuitting() || current.isDestroyed()) return
        void current.webContents.executeJavaScript(
          `/* CETVIA_COMPOSITOR_SETUP */
          (() => { const style=document.documentElement.style;
            style.setProperty('--intro-scale-x', '${initialX}');
            style.setProperty('--intro-scale-y', '${initialY}');
            style.setProperty('--brand-start-x', '${1 / initialX}');
            style.setProperty('--brand-start-y', '${1 / initialY}');
            style.setProperty('--intro-duration', '${expandMs}ms');
            style.setProperty('--intro-fade', '${fadeMs}ms');
            document.querySelector('.intro').getBoundingClientRect();
            return matchMedia('(prefers-reduced-motion: reduce)').matches;
          })()`, true).then(reduced => {
          if (!active || finishing || isQuitting() || current.isDestroyed()) return
          visibleAt = now()
          current.show()
          if (reduced === true) { reducedMotion = true; skip() }
          tryFinish()
        }).catch(() => finish(true))
      })
      current.on('close', event => {
        if (!active || isQuitting()) return
        event.preventDefault()
        dispose()
        onCancel?.()
      })
      current.webContents.once('render-process-gone', () => finish(true))
      current.webContents.on('did-fail-load', (_event, _code, _description, _url, mainFrame) => {
        if (mainFrame !== false) finish(true)
      })
      later(() => finish(true), maximumMs)
      void current.loadFile(html).catch(() => finish(true))
      return true
    } catch {
      finish(true)
      return false
    }
  }
  function markReady() { ready = true; tryFinish() }
  function dispose() {
    cancelTimers()
    active = false
    finishing = true
    destroy()
  }
  return { open, focus, markReady, skip, dispose,
    metrics: () => motionMetrics,
    isActive: () => active, status: () => ({ started, active, ready, finishing }) }
}

module.exports = { createCetviaSplash }
