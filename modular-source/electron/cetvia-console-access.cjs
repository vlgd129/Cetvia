const fs = require('node:fs/promises')
const path = require('node:path')

const TOKEN = /^[\x21-\x7e]{16,512}$/
async function readPlain(file, maxBytes = 4096) {
  let before
  try { before = await fs.lstat(file) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1 || before.size > maxBytes ||
      path.relative(file, await fs.realpath(file))) throw Object.assign(new Error('TOKEN_FILE_INVALID'), { code: 'TOKEN_FILE_INVALID' })
  const handle = await fs.open(file, 'r')
  try {
    const opened = await handle.stat()
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== before.dev || opened.ino !== before.ino ||
        opened.size !== before.size || opened.mtimeMs !== before.mtimeMs) throw Object.assign(new Error('TOKEN_FILE_INVALID'), { code: 'TOKEN_FILE_INVALID' })
    const bytes = Buffer.alloc(maxBytes + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    const after = await handle.stat()
    if (bytesRead !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs) throw Object.assign(new Error('TOKEN_FILE_INVALID'), { code: 'TOKEN_FILE_INVALID' })
    return bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, '')
  } finally { await handle.close() }
}

function createCetviaConsoleAccess({ local, readSettings, bridgeOrigin, readJson } = {}) {
  if (typeof local !== 'string' || !path.isAbsolute(local) || path.basename(local).toLowerCase() !== 'local' ||
      typeof readSettings !== 'function' || typeof bridgeOrigin !== 'function') throw new TypeError('Invalid console access configuration')
  const savedFile = path.join(local, 'console-access.json')

  async function load({ preferLocal = false } = {}) {
    let settings
    try { settings = await readSettings() } catch { return { ok: false, origin: '', reason: '无法读取本机连接设置。' } }
    if (settings?.mode !== 'existing-bridge') return { ok: false, origin: '', reason: '当前不是本机桥接模式。' }
    const origin = bridgeOrigin(settings.existingBridge?.origin)
    const bridgeConfig = settings.existingBridge?.bridgeConfig
    if (!origin) return { ok: false, origin: '', reason: '本机桥接地址无效，请检查连接设置。' }
    if (preferLocal) {
      const manual = await saved(origin, '找不到已保存的本机令牌；可手动填写访问令牌。')
      if (manual.ok) return manual
    }
    if (typeof bridgeConfig !== 'string' || !/^[a-z]:[\\/]/i.test(bridgeConfig) ||
        path.basename(bridgeConfig).toLowerCase() !== 'config.json') {
      return await saved(origin, '找不到本机桥接配置文件；可手动填写访问令牌。')
    }
    const tokenFile = path.join(path.dirname(bridgeConfig), 'state', 'console-token')
    try {
      const token = (await readPlain(tokenFile, 512))?.trim() ?? ''
      if (TOKEN.test(token)) return { ok: true, origin, token, source: 'bridge-config' }
      if (!token) return await saved(origin, '找不到桥接令牌文件；可手动填写访问令牌。')
    } catch (error) {
      return await saved(origin, error.code === 'ENOENT'
        ? '找不到桥接令牌文件；可手动填写访问令牌。'
        : '无法安全读取桥接令牌文件；可手动填写访问令牌。')
    }
    return await saved(origin, '桥接令牌格式无效；可手动填写访问令牌。')
  }

  async function saved(currentOrigin, reason) {
    try {
      const record = readJson ? await readJson(savedFile, 4096) : JSON.parse(await readPlain(savedFile, 4096) || 'null')
      if (record?.origin === currentOrigin && TOKEN.test(record.token ?? '')) {
        return { ok: true, origin: currentOrigin, token: record.token, source: 'local' }
      }
    } catch { /* Hand entry is offered when the saved token is absent or invalid. */ }
    return { ok: false, origin: currentOrigin, reason }
  }

  async function remember({ token, origin: requestedOrigin } = {}) {
    const current = await load()
    const origin = bridgeOrigin(requestedOrigin)
    if (!origin || origin !== current.origin || typeof token !== 'string' || !TOKEN.test(token)) {
      return { ok: false, reason: '令牌或桥接地址无效，未保存。' }
    }
    const parent = path.dirname(local)
    await fs.mkdir(local, { recursive: true })
    const localStat = await fs.lstat(local)
    if (!localStat.isDirectory() || localStat.isSymbolicLink() || path.relative(local, await fs.realpath(local)) ||
        path.relative(parent, await fs.realpath(parent))) return { ok: false, reason: '本机数据目录不可安全写入。' }
    if (readJson) { try { readJson(savedFile, 4096) } catch (error) { if (error.code !== 'ENOENT') return { ok: false, reason: '已保存的令牌文件异常，未覆盖。' } } }
    else { try { await readPlain(savedFile, 4096) } catch (error) { if (error.code !== 'ENOENT') return { ok: false, reason: '已保存的令牌文件异常，未覆盖。' } } }
    const temp = path.join(local, '.console-access-' + require('node:crypto').randomBytes(12).toString('hex'))
    const handle = await fs.open(temp, 'wx', 0o600)
    try { await handle.writeFile(JSON.stringify({ origin, token }) + '\n'); await handle.sync() }
    finally { await handle.close() }
    try { await fs.rename(temp, savedFile) } finally { await fs.unlink(temp).catch(() => {}) }
    return { ok: true }
  }

  return Object.freeze({ load, remember })
}

module.exports = { createCetviaConsoleAccess }
