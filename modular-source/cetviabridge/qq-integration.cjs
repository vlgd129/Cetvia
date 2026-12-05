'use strict'

const fs = require('node:fs')
const path = require('node:path')

const stateName = 'qq-integration.json'

function readConfig(file, limit) {
  const before = fs.lstatSync(file)
  if (!before.isFile() || before.nlink !== 1 || path.relative(file, fs.realpathSync.native(file))) throw Error('INVALID_FILE')
  const handle = fs.openSync(file, 'r')
  try {
    const stat = fs.fstatSync(handle)
    if (stat.ino !== before.ino || stat.dev !== before.dev || stat.size > limit) throw Error('INVALID_FILE')
    const bytes = Buffer.alloc(stat.size + 1)
    const length = fs.readSync(handle, bytes, 0, bytes.length, 0)
    if (length !== stat.size) throw Error('INVALID_FILE')
    return JSON.parse(bytes.subarray(0, length).toString('utf8').replace(/^\uFEFF/, ''))
  } finally { fs.closeSync(handle) }
}

function readQqIntegration(local) {
  try { return readConfig(path.join(local, stateName), 4096)?.enabled === true }
  catch (error) { if (error.code !== 'ENOENT') return false }
  try {
    const chat = readConfig(path.join(local, 'cetvia-config.json'), 4096)
    if (chat?.mode === 'existing-bridge') {
      const { bridgeConfig, origin } = chat.existingBridge ?? {}
      if (typeof bridgeConfig !== 'string' || !path.isAbsolute(bridgeConfig) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(bridgeConfig)) ||
          path.basename(bridgeConfig).toLowerCase() !== 'config.json' ||
          typeof origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/?$/.test(origin)) return false
      let legacy
      try { legacy = readConfig(bridgeConfig, 1024 * 1024) } catch { return false }
      const port = Number(new URL(origin).port)
      return (legacy.consolePort ?? 3100) === port && (legacy.socialV2?.enabled ?? legacy.social?.enabled) === true
    }
  } catch (error) { if (error.code !== 'ENOENT') return false }
  try {
    const { messaging } = readConfig(path.join(local, 'cetviabridge', 'config.json'), 1024 * 1024)
    return messaging?.enabled === true || messaging?.toolsEnabled === true || messaging?.sendingEnabled === true
  } catch { return false }
}

function createQqIntegration({ local, save, initialize, suspend }) {
  let enabled = readQqIntegration(local)
  let pending = Promise.resolve()
  const file = path.join(local, stateName)
  try {
    if (!fs.existsSync(file)) save(file, { enabled })
  } catch { /* Read-only installs can still use their saved or migrated setting. */ }
  return {
    isEnabled: () => enabled,
    setEnabled(value) {
      if (typeof value !== 'boolean') return Promise.reject(Error('请选择有效的 QQ 接入状态。'))
      const change = pending.then(async () => {
        if (value === enabled) return { enabled }
        if (value) initialize()
        save(file, { enabled: value })
        enabled = value
        if (!value && !await Promise.resolve().then(suspend).catch(() => false)) {
          // Keep the controls available for another stop attempt.
          save(file, { enabled: true })
          enabled = true
          throw Error('部分由 Cetvia 启动的 QQ 服务尚未退出，请稍后再停用。')
        }
        return { enabled }
      })
      pending = change.catch(() => {})
      return change
    },
  }
}

module.exports = { readQqIntegration, createQqIntegration }
