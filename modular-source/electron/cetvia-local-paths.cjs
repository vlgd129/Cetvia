const fs = require('node:fs')
const path = require('node:path')

function isDrivePath(value) {
  return typeof value === 'string' && /^[a-z]:[\\/]/i.test(value)
}

function createOwnDirectory(directory) {
  const parent = path.dirname(directory)
  if (!fs.existsSync(parent)) createOwnDirectory(parent)
  if (path.relative(parent, fs.realpathSync.native(parent))) throw Error('CETVIA_DATA_DIRECTORY_REDIRECTED')
  fs.mkdirSync(directory, { recursive: true })
  if (!fs.lstatSync(directory).isDirectory() || path.relative(directory, fs.realpathSync.native(directory))) {
    throw Error('CETVIA_DATA_DIRECTORY_REDIRECTED')
  }
  return directory
}

function optionalBridgeFile(value) {
  return isDrivePath(value) ? path.resolve(value) : undefined
}

function optionalLoopback(value) {
  if (typeof value !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(value)) return undefined
  try { return new URL(value).origin } catch { return undefined }
}

async function readConfiguredBridgeOrigin(local) {
  const file = path.join(local, 'cetvia-config.json')
  try {
    const stat = await fs.promises.lstat(file)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > 4096 || path.relative(file, await fs.promises.realpath(file))) return undefined
    const handle = await fs.promises.open(file, 'r')
    try {
      const opened = await handle.stat()
      if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== stat.dev || opened.ino !== stat.ino || opened.size > 4096) return undefined
      const bytes = Buffer.alloc(4097)
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      if (bytesRead > 4096) return undefined
      const config = JSON.parse(bytes.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, ''))
      return config.mode === 'existing-bridge' ? optionalLoopback(config.existingBridge?.origin) : undefined
    } finally { await handle.close() }
  } catch {
    return undefined
  }
}

function prepareDesktopPaths({ app, env = process.env, executablePath = process.execPath, sourceRoot }) {
  const packageRoot = app.isPackaged ? path.dirname(executablePath) : sourceRoot
  if (!isDrivePath(packageRoot) || !fs.statSync(packageRoot).isDirectory() ||
      path.relative(packageRoot, fs.realpathSync.native(packageRoot))) throw Error('CETVIA_DATA_DIRECTORY_INVALID')
  const local = createOwnDirectory(path.join(packageRoot, 'local'))
  const desktop = createOwnDirectory(path.join(local, 'desktop'))
  const userData = createOwnDirectory(path.join(desktop, 'profile'))
  const sessionData = createOwnDirectory(path.join(desktop, 'session'))
  const logs = createOwnDirectory(path.join(desktop, 'logs'))
  const crashDumps = createOwnDirectory(path.join(desktop, 'crash'))
  const temp = createOwnDirectory(path.join(desktop, 'temp'))
  const screen = createOwnDirectory(path.join(desktop, 'screen'))
  return Object.freeze({
    local, userData, sessionData, logs, crashDumps, temp,
    chatFile: path.join(screen, 'chat.jsonl'),
    asrFile: path.join(screen, 'asr.json'),
    watchWindow: path.join(screen, 'watch-window.json'),
    captureMark: path.join(screen, 'capture-on'),
    bridgeTokenFile: optionalBridgeFile(env.CETVIA_CONSOLE_TOKEN_FILE),
    bridgeConfigFile: optionalBridgeFile(env.CETVIA_CONSOLE_CONFIG_FILE),
    bridgeOrigin: optionalLoopback(env.CETVIA_CONSOLE_BRIDGE_ORIGIN),
  })
}

module.exports = { createOwnDirectory, prepareDesktopPaths, readConfiguredBridgeOrigin }
