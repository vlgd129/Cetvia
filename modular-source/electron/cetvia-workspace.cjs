const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')
const { firstRole } = require('./cetvia-profile.cjs')
const { readBridgePersona } = require('./cetvia-bridge-persona.cjs')

const pages = new Set(['status', 'snowluma', 'persona', 'see', 'memories', 'diary', 'letters', 'accounts', 'params', 'maint', 'funcs', 'ashu'])
const textPages = new Set(['persona', 'memories', 'diary', 'letters'])
const featureNames = ['toolsEnabled', 'sendingEnabled', 'selfHeal']
const maxText = 256 * 1024
const personaTemplate = '# 人格卡\n\n## 名称\n\n## 自我介绍\n\n## 交流方式\n\n## 行为原则\n'
const messages = {
  LOCAL_INPUT_INVALID: '内容格式不正确，请检查后再保存。',
  LOCAL_PATH_INVALID: '本机数据路径异常，已停止读写，请检查 local 目录。',
  LOCAL_CONFLICT: '文件已被其他窗口或程序修改，请先重新读取，再合并你的草稿。',
  LOCAL_TOO_LARGE: '内容超过 256KB，请缩短后再保存。',
  LOCAL_SERVICE_RUNNING: '请先在维护页停止内置桥接，再修改它的配置。',
  LOCAL_SERVICE_UNAVAILABLE: '此服务暂时不可用，请检查完整包和连接设置。',
}
const fail = code => Object.assign(new Error(messages[code] || messages.LOCAL_SERVICE_UNAVAILABLE), { code })
const revision = text => createHash('sha256').update(text).digest('hex')

function createCetviaWorkspace({ local, services = {}, clock = Date.now }) {
  if (!path.isAbsolute(local) || path.basename(local).toLowerCase() !== 'local') throw fail('LOCAL_PATH_INVALID')
  const root = path.resolve(local)
  createOwnDirectory(root)
  function checked(relative, directory = false) {
    const file = path.resolve(root, relative)
    if (!file.startsWith(root + path.sep) || path.relative(root, fs.realpathSync.native(root))) throw fail('LOCAL_PATH_INVALID')
    let cursor = root
    const parts = path.relative(root, file).split(path.sep)
    for (let i = 0; i < parts.length; i++) {
      cursor = path.join(cursor, parts[i])
      try {
        const st = fs.lstatSync(cursor)
        const isDirectory = i < parts.length - 1 || directory
        if ((isDirectory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1) || path.relative(cursor, fs.realpathSync.native(cursor))) throw fail('LOCAL_PATH_INVALID')
      } catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    return file
  }
  function readText(relative) {
    const file = checked(relative)
    try {
      const before = fs.statSync(file)
      if (before.size > maxText) throw fail('LOCAL_TOO_LARGE')
      const fd = fs.openSync(file, 'r')
      try {
        const actual = fs.fstatSync(fd)
        if (actual.ino !== before.ino || actual.dev !== before.dev || actual.nlink !== 1 || actual.size > maxText) throw fail('LOCAL_PATH_INVALID')
        let bytes = Buffer.allocUnsafe(actual.size + 1)
        let size = fs.readSync(fd, bytes, 0, bytes.length, 0)
        if (size === bytes.length && size <= maxText) {
          // A writer appended after fstat. Retry with room to detect an oversized file.
          bytes = Buffer.allocUnsafe(maxText + 1)
          size = fs.readSync(fd, bytes, 0, bytes.length, 0)
        }
        if (size > maxText) throw fail('LOCAL_TOO_LARGE')
        return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, size)).replace(/^\uFEFF/, '')
      } finally { fs.closeSync(fd) }
    } catch (error) { if (error.code === 'ENOENT') return ''; throw error }
  }
  function writeText(relative, text, expected) {
    if (typeof text !== 'string' || Buffer.byteLength(text) > maxText) throw fail('LOCAL_TOO_LARGE')
    if (expected !== undefined && expected !== revision(readText(relative))) throw fail('LOCAL_CONFLICT')
    const file = checked(relative)
    createOwnDirectory(path.dirname(file))
    checked(relative)
    const temp = path.join(path.dirname(file), '.workspace-' + randomUUID() + '.tmp')
    try {
      fs.writeFileSync(temp, text, { flag: 'wx', mode: 0o600 })
      checked(relative)
      fs.renameSync(temp, file)
    } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp) }
    return revision(text)
  }
  function day(value) {
    const text = value || new Date(clock()).toLocaleDateString('en-CA')
    const parsed = new Date(text + 'T12:00:00Z')
    if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) throw fail('LOCAL_INPUT_INVALID')
    return text
  }
  function letter(value) {
    if (typeof value !== 'string' || !/^[\p{L}\p{N}_ -]{1,80}\.md$/u.test(value) || /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(value) || /[ .]\.md$/.test(value)) throw fail('LOCAL_INPUT_INVALID')
    return value
  }
  function listLetters() {
    const directory = checked('letters', true)
    try {
      const entries = []
      for (const name of fs.readdirSync(directory).sort()) {
        try {
          letter(name)
          checked(path.join('letters', name))
        } catch { continue }
        entries.push(name)
        if (entries.length === 200) break
      }
      return entries
    } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  }
  function textFile(page, id) {
    if (page === 'persona') {
      let name = firstRole(root)
      if (!name) {
        createOwnDirectory(checked('roles', true))
        name = '默认角色.md'
        writeText(path.join('roles', name), readText('persona.md') || personaTemplate)
      }
      return { relative: path.join('roles', name), roleName: path.basename(name, path.extname(name)) }
    }
    if (page === 'memories') return { relative: 'memory-notes.md' }
    if (page === 'diary') { const name = day(id); return { relative: 'diary/' + name + '.md', id: name } }
    const entries = listLetters()
    const name = id ? letter(id) : entries[0] || '第一封信.md'
    return { relative: 'letters/' + name, id: name, entries }
  }
  const configPath = 'cetviabridge/config.json'
  function config() {
    let raw = readText(configPath)
    if (!raw) {
      const blank = { port: 3100, ownerQQ: '', whitelist: [], consoleToken: '', dsh: { baseUrl: '' },
        oneBot: { httpOrigin: 'http://127.0.0.1:3000', wsUrl: 'ws://127.0.0.1:3001', accessToken: '' },
        messaging: { enabled: false, botQQ: '', provider: 'onebot', toolsEnabled: false, sendingEnabled: false, selfHeal: true, groupTargets: [], groupAdminTargets: [] } }
      raw = JSON.stringify(blank, null, 2) + '\n'
      writeText(configPath, raw)
    }
    const value = JSON.parse(raw)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('LOCAL_INPUT_INVALID')
    return { value, revision: revision(raw) }
  }
  function id(value) { return value === '' || typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value)) }
  function ids(value, limit) { return Array.isArray(value) && value.length <= limit && value.every(item => item !== '' && id(item)) }
  function origin(value, scheme) {
    const match = typeof value === 'string' && new RegExp('^' + scheme + '://127\\.0\\.0\\.1:([1-9]\\d{3,4})/?$').exec(value)
    return !!match && Number(match[1]) <= 65535 && Number(match[1]) >= 1024
  }
  function requireRunnableConfig(c) {
    const m = c.messaging ?? {}
    const owner = String(c.ownerQQ ?? '')
    const bot = String(m.botQQ ?? '')
    const dsh = c.dsh?.baseUrl ?? ''
    const http = c.oneBot?.httpOrigin ?? 'http://127.0.0.1:3000'
    const ws = c.oneBot?.wsUrl ?? 'ws://127.0.0.1:3001'
    if (!id(owner) || !id(bot) || !origin(http, 'http') || !origin(ws, 'ws') || (dsh !== '' && !origin(dsh, 'http')) ||
        [http, ws, dsh].filter(Boolean).some(value => Number(new URL(value).port) === c.port) ||
        (dsh && dsh.replace(/\/$/, '') === http.replace(/\/$/, '')) ||
        ((m.enabled || m.toolsEnabled) && (!owner || !bot || owner === bot || (c.whitelist ?? []).map(String).includes(bot))) ||
        (m.enabled && !dsh)) throw fail('LOCAL_INPUT_INVALID')
  }
  async function read(page, input = {}) {
    if (!pages.has(page) || !input || typeof input !== 'object') throw fail('LOCAL_INPUT_INVALID')
    if (page === 'persona' && input.source === 'current') {
      const current = await readBridgePersona(root)
      if (current) return current
    }
    if (textPages.has(page)) {
      const selected = textFile(page, input.id)
      if (page === 'persona' && !fs.existsSync(checked(selected.relative))) writeText(selected.relative, personaTemplate)
      const text = readText(selected.relative)
      return { ok: true, page, ...selected, text, revision: revision(text),
        ...(page === 'persona' ? { source: 'local', readOnly: false } : {}) }
    }
    if (['accounts', 'params', 'funcs'].includes(page)) {
      const saved = config(); const c = saved.value
      return { ok: true, page, revision: saved.revision, config: {
        port: c.port ?? 3100, ownerQQ: String(c.ownerQQ ?? ''), botQQ: String(c.messaging?.botQQ ?? ''),
        allow: { private: c.allow?.private ?? c.whitelist ?? [], groups: c.allow?.groups ?? c.messaging?.groupTargets ?? [] },
        dshBaseUrl: c.dsh?.baseUrl ?? '', httpOrigin: c.oneBot?.httpOrigin ?? 'http://127.0.0.1:3000', wsUrl: c.oneBot?.wsUrl ?? 'ws://127.0.0.1:3001',
        provider: c.messaging?.provider ?? 'onebot', forwarding: c.messaging?.enabled === true,
        toolsEnabled: c.messaging?.toolsEnabled === true, sendingEnabled: c.messaging?.sendingEnabled === true, selfHeal: c.messaging?.selfHeal !== false,
      } }
    }
    if (page === 'snowluma') return { ok: true, page, snowluma: await services.snowluma?.(), bridge: await services.bridgeStatus?.() }
    if (['maint', 'status'].includes(page)) {
      let logs = ''
      if (page === 'maint') {
        try { logs = readText('cetviabridge.log').split('\n').slice(-100).join('\n') } catch { logs = '日志暂时不可读取。' }
        logs = logs.replace(/(token|password|secret)\s*[:=]\s*[^\s,;]+/gi, '$1=[已隐藏]')
      }
      return { ok: true, page, logs, bridge: await services.bridgeStatus?.(), starmap: await services.starmapStatus?.(), chat: services.chatStatus?.() }
    }
    return { ok: true, page, message: page === 'ashu' ? '阿枢仅本机主人可用。连接已有桥接后可打开对应面板。' : '看屏幕需要本机桥接，当前不可用。请先在 QQ 连接页完成连接。' }
  }
  async function save(page, input) {
    if (!pages.has(page) || !input || typeof input !== 'object' || typeof input.revision !== 'string') throw fail('LOCAL_INPUT_INVALID')
    if (page === 'persona' && input.source !== undefined && input.source !== 'local') throw fail('LOCAL_INPUT_INVALID')
    if (textPages.has(page)) {
      const selected = textFile(page, input.id)
      writeText(selected.relative, input.text, input.revision)
      return read(page, { id: selected.id })
    }
    if (!['accounts', 'params', 'funcs'].includes(page)) throw fail('LOCAL_INPUT_INVALID')
    if ((await services.bridgeStatus?.())?.bridgeOwned) throw fail('LOCAL_SERVICE_RUNNING')
    const saved = config(); const c = saved.value
    if (input.revision !== saved.revision) throw fail('LOCAL_CONFLICT')
    const v = input.config
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw fail('LOCAL_INPUT_INVALID')
    if (page === 'accounts') {
      if (!id(v.ownerQQ) || !ids(v.allow?.private, 20) || !ids(v.allow?.groups, 50)) throw fail('LOCAL_INPUT_INVALID')
      c.ownerQQ = v.ownerQQ
      c.allow = { private: [...new Set(v.allow.private)], groups: [...new Set(v.allow.groups)] }
      c.whitelist = c.allow.private
      c.messaging = { ...c.messaging, groupTargets: c.allow.groups, groupAdminTargets: (c.messaging?.groupAdminTargets ?? []).filter(value => c.allow.groups.includes(value)) }
    } else if (page === 'params') {
      if (!Number.isInteger(v.port) || v.port < 1024 || v.port > 65535 || [3000, 3001, 3220, 3334, 3335, 3336, 5099, 5100].includes(v.port) || !id(v.botQQ) ||
          (v.dshBaseUrl !== '' && !origin(v.dshBaseUrl, 'http')) || !origin(v.httpOrigin, 'http') || !origin(v.wsUrl, 'ws') ||
          !['onebot', 'snowluma', 'napcat', 'llonebot', 'lagrange'].includes(v.provider)) throw fail('LOCAL_INPUT_INVALID')
      c.port = v.port; c.dsh = { baseUrl: v.dshBaseUrl }
      c.oneBot = { ...c.oneBot, httpOrigin: v.httpOrigin, wsUrl: v.wsUrl }
      c.messaging = { ...c.messaging, botQQ: v.botQQ, provider: v.provider }
    } else {
      if (featureNames.some(name => typeof v[name] !== 'boolean') || typeof v.forwarding !== 'boolean') throw fail('LOCAL_INPUT_INVALID')
      if ((v.forwarding || v.toolsEnabled) && (!c.ownerQQ || !c.messaging?.botQQ || !c.dsh?.baseUrl || c.ownerQQ === c.messaging.botQQ || (c.whitelist ?? []).includes(c.messaging.botQQ))) throw fail('LOCAL_INPUT_INVALID')
      c.messaging = { ...c.messaging, enabled: v.forwarding, ...Object.fromEntries(featureNames.map(name => [name, v[name]])) }
    }
    requireRunnableConfig(c)
    writeText(configPath, JSON.stringify(c, null, 2) + '\n', saved.revision)
    return read(page)
  }
  async function action(name) {
    const methods = { 'bridge-start': services.bridgeStart, 'bridge-stop': services.bridgeStop, 'starmap-start': services.starmapStart, 'starmap-stop': services.starmapStop }
    if (!Object.hasOwn(methods, name) || typeof methods[name] !== 'function') throw fail('LOCAL_INPUT_INVALID')
    const result = await methods[name]()
    return { ok: true, result, ...await read('maint') }
  }
  return { read, save, action }
}
module.exports = { createCetviaWorkspace }
