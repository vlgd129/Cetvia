'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomBytes, randomUUID } = require('node:crypto')

const permissions = new Set(['fs:read', 'fs:write', 'fs:delete', 'proc:list', 'proc:kill', 'net:public', 'net:local', 'ui:open', 'ui:notify'])
const reserved = new Set(['constructor', 'prototype', '__proto__', 'config', 'permissions', 'page', 'log', 'rescan', 'install', 'lifecycle', 'trash'])
const reservedActions = new Set(['enable', 'uninstall'])
const idPattern = /^[a-z][a-z0-9_-]{0,47}$/
const keyPattern = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/
const deviceName = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i
function validId(s) { return typeof s === 'string' && idPattern.test(s) && !reserved.has(s) && !deviceName.test(s) }
function validKey(s) { return typeof s === 'string' && keyPattern.test(s) && !reserved.has(s) }
function plain(s) { return s && typeof s === 'object' && !Array.isArray(s) }
function error(code, message, status = 400) { return Object.assign(Error(message), { code, status }) }
function check(value, message) { if (!value) throw error('invalid_manifest', message) }
function digest(...texts) { const hash = createHash('sha256'); for (const t of texts) hash.update(JSON.stringify(t) + '\n'); return hash.digest('hex') }
function dir(p) {
  fs.mkdirSync(p, { recursive: true, mode: 0o700 })
  if (!fs.lstatSync(p).isDirectory() || path.relative(path.resolve(p), fs.realpathSync.native(p))) throw error('unsafe_path', '目录位置不安全。')
  return p
}
function read(p, max = 256 * 1024, { stripBom = true } = {}) {
  const st = fs.lstatSync(p)
  if (!st.isFile() || st.nlink !== 1 || path.relative(path.resolve(p), fs.realpathSync.native(p)) || st.size > max) throw error('unsafe_file', '文件类型、大小或路径不符合要求。')
  const text = fs.readFileSync(p, 'utf8')
  return stripBom ? text.replace(/^\uFEFF/, '') : text
}
function write(p, text) {
  dir(path.dirname(p))
  const tmp = p + '.' + randomUUID() + '.tmp'
  try { fs.writeFileSync(tmp, text, { flag: 'wx', mode: 0o600 }); fs.renameSync(tmp, p) }
  finally { try { fs.unlinkSync(tmp) } catch {} }
}
function json(p, fallback) {
  try { const value = JSON.parse(read(p, 4 * 1024 * 1024)); if (!plain(value)) throw Error('数据文件格式无效。'); return value }
  catch (e) { if (e.code === 'ENOENT') return fallback; throw e }
}
function readOrCreateCredentials(dataDir) {
  const folder = dir(path.join(dataDir, 'state'))
  const file = path.join(folder, 'gateway-credentials.json')
  if (!fs.existsSync(file)) {
    // Publish a complete file before any other process can see the credentials.
    const tmp = path.join(folder, randomUUID() + '.tmp')
    const fresh = { token: randomBytes(32).toString('hex'), adminToken: randomBytes(32).toString('hex') }
    try {
      fs.writeFileSync(tmp, JSON.stringify(fresh), { flag: 'wx', mode: 0o600 })
      try { fs.linkSync(tmp, file) } catch (e) { if (e.code !== 'EEXIST') throw e }
    } finally { try { fs.unlinkSync(tmp) } catch {} }
  }
  // fs.linkSync + unlink is atomic for creation. A racing creator may still
  // hold its temporary name for one scheduler tick, so validate the target
  // type and canonical path rather than applying the module-file link limit.
  const st = fs.lstatSync(file)
  if (!st.isFile() || st.size > 1024 || path.relative(path.resolve(file), fs.realpathSync.native(file))) throw Error('网关凭据文件无效。')
  const value = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (![value.token, value.adminToken].every(s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)) || value.token === value.adminToken) throw Error('网关凭据文件无效。')
  return value
}

function parseManifest(m, expectedId) {
  check(plain(m) && validId(m.id) && m.id === expectedId, '模块 id 必须与文件夹对应。')
  check(typeof m.name === 'string' && m.name.trim() && m.name.length <= 100, '模块名称无效。')
  check(Number.isSafeInteger(m.apiVersion), '缺少 apiVersion。')
  const kind = m.kind ?? 'tool'
  check(['tool', 'page', 'both'].includes(kind), '模块类型无效。')
  for (const [filename, ext] of [[m.entry ?? 'main.mjs', '.mjs'], ...(m.ui ? [[m.ui, '.html']] : [])]) {
    check(typeof filename === 'string' && /^[a-zA-Z0-9_-]+\.(mjs|html)$/.test(filename) && filename.endsWith(ext) && !deviceName.test(filename), '模块文件名无效。')
  }
  const grants = m.permissions ?? []
  check(Array.isArray(grants) && grants.length <= 9 && new Set(grants).size === grants.length && grants.every(p => permissions.has(p)), '权限清单无效。')
  const config = m.config ?? []
  const actionDefs = m.actions ?? []
  check(Array.isArray(config) && config.length <= 32 && new Set(config.map(i => i?.key)).size === config.length, '配置字段无效。')
  check(Array.isArray(actionDefs) && actionDefs.length <= 32 && new Set(actionDefs.map(i => i?.name)).size === actionDefs.length, '动作清单无效。')
  const configFields = config.map(c => {
    check(plain(c) && validKey(c.key) && ['text', 'password', 'number', 'boolean'].includes(c.type ?? 'text'), '配置字段类型无效。')
    const field = { key: c.key, label: String(c.label ?? c.key).slice(0, 100), type: c.type ?? 'text', secret: c.secret === true || c.type === 'password', required: c.required === true }
    if (!field.secret && c.default !== undefined) {
      check(matchesType(c.default, field.type === 'text' ? 'string' : field.type), '配置默认值类型无效。')
      field.default = c.default
    }
    return field
  })
  const actions = actionDefs.map(a => {
    check(plain(a) && validKey(a.name) && !reservedActions.has(a.name) && plain(a.args ?? {}) && Object.keys(a.args ?? {}).length <= 32, '模块动作无效。')
    check(Object.entries(a.args ?? {}).every(([k, t]) => validKey(k) && ['string', 'boolean', 'number', 'integer', 'object', 'array'].includes(t)), '动作参数类型无效。')
    const description = typeof a.description === 'string' ? a.description.trim().slice(0, 800) : ''
    return { name: a.name, label: String(a.label ?? a.name).slice(0, 100), args: a.args ?? {}, ...(description ? { description } : {}) }
  })
  const timeoutMs = m.timeoutMs ?? 15000
  check(Number.isInteger(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 120000, '超时时间应在 100 到 120000 毫秒之间。')
  return { id: m.id, name: m.name, apiVersion: m.apiVersion, kind, version: String(m.version ?? '1').slice(0, 50), description: String(m.description ?? '').slice(0, 800),
    icon: String(m.icon ?? '◇').slice(0, 12), entry: m.entry ?? 'main.mjs', ui: m.ui || null, permissions: grants, config: configFields, actions, timeoutMs }
}
function matchesType(v, t) {
  if (t === 'integer') return Number.isSafeInteger(v)
  if (t === 'array') return Array.isArray(v)
  if (t === 'object') return Boolean(plain(v))
  if (t === 'number') return Number.isFinite(v)
  return typeof v === t
}
function scan(root, source) {
  const found = []
  const folders = fs.readdirSync(root, { withFileTypes: true })
  for (const f of folders) {
    if (!f.isDirectory() || !validId(f.name)) continue
    const folder = path.join(root, f.name)
    let manifest = { id: f.name, name: f.name, icon: '◇', apiVersion: 1, description: '', version: '', kind: 'tool', permissions: [], actions: [], config: [], ui: null }
    let code = '', page = '', problem = null, broken = 'error'
    try {
      manifest = parseManifest(JSON.parse(read(path.join(folder, 'manifest.json'), 64 * 1024)), f.name)
      if (manifest.apiVersion !== 1) throw Error('待更新：此模块需要 API ' + manifest.apiVersion + '，当前支持 API 1。')
      code = read(path.join(folder, manifest.entry))
      if (manifest.ui) page = read(path.join(folder, manifest.ui))
      if (source === 'builtin' && manifest.id === 'screenshot' && process.platform !== 'win32') {
        broken = 'missing_deps'; throw Error('此截屏模块需要 Windows 桌面。')
      }
    } catch (e) {
      if (e.code === 'ENOENT') { broken = 'missing_deps'; problem = '缺少 ' + path.basename(e.path) + '，请补齐模块文件并重新扫描。' }
      else problem = String(e.message).slice(0, 300)
    }
    found.push({ manifest, code, page, source, problem, broken, fingerprint: digest(source, manifest, code, page) })
  }
  return found
}
module.exports = { validId, validKey, plain, error, digest, dir, read, write, json, readOrCreateCredentials, parseManifest, matchesType, scan, deviceName }
