const { spawn } = require('node:child_process')
const path = require('node:path')

// Electron intentionally disables child_process.fork when its RunAsNode fuse
// is off. The bundled Node is a separate executable, so launch it directly
// with a normal spawn and an IPC pipe; never weaken the Electron fuse.
function createNodeChild(modulePath, args = [], options = {}) {
  const { execPath, execArgv = [], ...spawnOptions } = options
  if (typeof execPath !== 'string' || !path.isAbsolute(execPath) || !path.isAbsolute(modulePath) ||
      !Array.isArray(execArgv) || execArgv.length || !Array.isArray(args) || args.some(value => typeof value !== 'string')) {
    throw Object.assign(Error('Invalid external Node launch'), { code: 'CETVIA_NODE_CHILD_INVALID' })
  }
  return spawn(execPath, [modulePath, ...args], { ...spawnOptions, shell: false,
    windowsHide: true, stdio: spawnOptions.stdio || ['ignore', 'pipe', 'pipe', 'ipc'] })
}
module.exports = { createNodeChild }
