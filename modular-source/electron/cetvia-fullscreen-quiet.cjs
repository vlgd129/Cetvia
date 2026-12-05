'use strict'
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { createInterface } = require('node:readline')

function createFullscreenQuiet({ helper, marker, changed, launch = spawn }) {
  let enabled = false
  let active = false
  let unavailable = false
  let child
  let retry
  let delay = 3000
  // Recover a stale marker after power loss. The normal lifetime is an OS-owned
  // delete-on-close handle in the watcher process.
  try { fs.unlinkSync(marker) } catch { /* usually absent */ }
  const status = () => ({ active, unavailable })
  function publish(value, failed = false) {
    if (active === value && unavailable === failed) return
    active = value
    unavailable = failed
    changed(status())
  }
  function start() {
    if (child || !enabled) return
    child = launch(helper, ['watch-fullscreen', String(process.pid), marker], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    })
    const current = child
    const lines = createInterface({ input: current.stdout })
    lines.on('line', line => {
      if (!enabled || current.killed || (line !== '0' && line !== '1')) return
      delay = 3000
      publish(line === '1')
    })
    current.on('error', () => { if (enabled) publish(false, true) })
    current.once('close', () => {
      lines.close()
      child = undefined
      if (!enabled) return
      if (current.killed) { start(); return }
      publish(false, true)
      retry = setTimeout(start, delay)
      retry.unref()
      delay = Math.min(60000, delay * 2)
    })
  }
  function setEnabled(value) {
    if (value === enabled) return
    enabled = value
    clearTimeout(retry)
    delay = 3000
    if (value) start()
    else {
      child?.kill()
      publish(false)
    }
  }
  return { setEnabled, status }
}
module.exports = { createFullscreenQuiet }
