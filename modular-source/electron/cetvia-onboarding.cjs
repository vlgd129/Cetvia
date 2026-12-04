const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')

const schema = 1
const maxText = 256 * 1024
const template = '# 人格卡\n\n## 名称\n\n## 自我介绍\n\n## 交流方式\n\n## 行为原则\n'
const modeNames = ['bundled-dsh', 'existing-bridge']
const providers = ['napcat', 'llonebot', 'lagrange', 'snowluma']
const files = ['cetvia-config.json', 'cetviabridge/config.json', 'qq-connection.json', 'persona.md', 'roles/默认角色.md', 'onboarding.json']
const messages = {
  CETVIA_SETUP_INPUT_INVALID: '请检查 QQ 号、运行模式与本机桥接地址。',
  CETVIA_SETUP_PATH_INVALID: '数据文件不是普通的本机文件，已停止读写。请检查 local 目录。',
  CETVIA_SETUP_CONFLICT: '设置已被其他窗口或程序更改，请重新读取后再保存。你的草稿仍保留。',
  CETVIA_SETUP_EXISTING: '检测到已有实例。请保留现有配置，或明确选择重新配置。',
  CETVIA_SETUP_PERSONA_TOO_LARGE: '人格卡超过 256KB，请缩短后重新选择。',
  CETVIA_SETUP_PERSONA_EXISTING_BRIDGE: '已有桥接沿用原来的人格与记忆，不在这个向导复制身份。',
  CETVIA_SETUP_BRIDGE_INVALID: '请选择已有桥接的 config.json；文件需要包含与你填写一致的主人 QQ。',
  CETVIA_SETUP_BRIDGE_TOKEN: '找不到可用的控制台令牌。请确认桥接已经启动，或之后在登录页填写。',
  CETVIA_SETUP_BRIDGE_DOWN: '连接不到本机桥接，请确认地址与端口，并先启动该桥接。',
  CETVIA_SETUP_BRIDGE_AUTH: '桥接没有接受访问令牌，请在原桥接更新令牌后重试。',
  CETVIA_SETUP_WRITE_FAILED: '设置未能完整保存，已尝试恢复原文件。请检查 local 目录的写入权限后重试。',
  CETVIA_SETUP_RECOVERY_CONFLICT: '发现上次未完成的设置，同时有文件被其他程序修改。为保留资料，已停止自动覆盖，请先备份 local 后处理冲突。',
}
const fail = code => Object.assign(new Error(messages[code] || messages.CETVIA_SETUP_WRITE_FAILED), { code })

function account(value, optional = false) {
  return (optional && value === '') || typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value))
}
function origin(value) {
  const hit = typeof value === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/.exec(value)
  if (!hit || Number(hit[1]) < 1024 || Number(hit[1]) > 65535 || [3334, 3335, 3336].includes(Number(hit[1]))) throw fail('CETVIA_SETUP_INPUT_INVALID')
  return 'http://127.0.0.1:' + Number(hit[1])
}
function regular(file, maximum) {
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > maximum || path.relative(file, fs.realpathSync.native(file))) throw fail('CETVIA_SETUP_PATH_INVALID')
  return info
}
function plainBytes(file, maximum) {
  const before = regular(file, maximum)
  const fd = fs.openSync(file, 'r')
  try {
    const current = fs.fstatSync(fd)
    if (before.ino !== current.ino || before.dev !== current.dev || current.nlink !== 1 || current.size > maximum) throw fail('CETVIA_SETUP_PATH_INVALID')
    const bytes = Buffer.alloc(maximum + 1)
    const size = fs.readSync(fd, bytes, 0, bytes.length, 0)
    if (size > maximum) throw fail('CETVIA_SETUP_PATH_INVALID')
    return bytes.subarray(0, size)
  } finally { fs.closeSync(fd) }
}
function text(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '') }
  catch { throw fail('CETVIA_SETUP_INPUT_INVALID') }
}
function bridgeFile(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value) || /^[\\/]{2}/.test(value) || path.basename(value).toLowerCase() !== 'config.json') throw fail('CETVIA_SETUP_BRIDGE_INVALID')
  const resolved = path.resolve(value)
  let config
  try { config = JSON.parse(text(plainBytes(resolved, 1024 * 1024))) }
  catch { throw fail('CETVIA_SETUP_BRIDGE_INVALID') }
  if (!config || typeof config !== 'object' || Array.isArray(config) || !account(String(config.ownerQQ ?? ''))) throw fail('CETVIA_SETUP_BRIDGE_INVALID')
  return { path: resolved, config }
}

function createCetviaOnboarding({ local, fetchImpl = fetch, now = Date.now } = {}) {
  if (typeof local !== 'string' || !path.isAbsolute(local) || path.basename(local).toLowerCase() !== 'local') throw fail('CETVIA_SETUP_PATH_INVALID')
  const root = path.resolve(local)
  createOwnDirectory(root)
  let recoveryError
  function checked(relative, maximum = maxText) {
    const file = path.resolve(root, relative)
    if (!file.startsWith(root + path.sep) || path.relative(root, fs.realpathSync.native(root))) throw fail('CETVIA_SETUP_PATH_INVALID')
    let parent = path.dirname(file)
    while (parent !== root) {
      try { if (!fs.lstatSync(parent).isDirectory() || path.relative(parent, fs.realpathSync.native(parent))) throw fail('CETVIA_SETUP_PATH_INVALID') }
      catch (error) { if (error.code !== 'ENOENT') throw error }
      parent = path.dirname(parent)
    }
    try { regular(file, maximum) } catch (error) { if (error.code !== 'ENOENT') throw error }
    return file
  }
  function bytes(relative) {
    const file = checked(relative)
    try { return plainBytes(file, maxText) } catch (error) { if (error.code === 'ENOENT') return null; throw error }
  }
  function json(relative, fallback = null) {
    const value = bytes(relative)
    if (value === null) return fallback
    try {
      const data = JSON.parse(text(value))
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('invalid')
      return data
    } catch { throw fail('CETVIA_SETUP_INPUT_INVALID') }
  }
  function revision() {
    const digest = createHash('sha256')
    for (const file of files) { digest.update(file + '\0'); const value = bytes(file); digest.update(value === null ? '\0missing\0' : value); digest.update('\0') }
    return digest.digest('hex')
  }
  const journalName = '.onboarding-transaction.json'
  const journalLimit = 2 * 1024 * 1024
  const hashBytes = value => value === null ? null : createHash('sha256').update(value).digest('hex')
  function stagedFile(file, data, prefix = '.setup-') {
    createOwnDirectory(path.dirname(file))
    const temporary = path.join(path.dirname(file), prefix + randomUUID() + '.tmp')
    const fd = fs.openSync(temporary, 'wx', 0o600)
    try { fs.writeFileSync(fd, data); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    return temporary
  }
  function recoverTransaction() {
    const file = checked(journalName, journalLimit)
    let journal
    try { journal = JSON.parse(text(plainBytes(file, journalLimit))) }
    catch (error) { if (error.code === 'ENOENT') return; throw fail('CETVIA_SETUP_RECOVERY_CONFLICT') }
    if (journal.schema !== 1 || !Array.isArray(journal.entries) || journal.entries.length < 1 || journal.entries.length > files.length ||
        new Set(journal.entries.map(entry => entry?.relative)).size !== journal.entries.length) throw fail('CETVIA_SETUP_RECOVERY_CONFLICT')
    const entries = journal.entries.map(entry => {
      if (!entry || !files.includes(entry.relative) || !/^[a-f0-9]{64}$/.test(entry.nextHash) ||
          (entry.previous !== null && (typeof entry.previous !== 'string' || Buffer.from(entry.previous, 'base64').toString('base64') !== entry.previous))) throw fail('CETVIA_SETUP_RECOVERY_CONFLICT')
      const previous = entry.previous === null ? null : Buffer.from(entry.previous, 'base64')
      if (previous?.length > maxText) throw fail('CETVIA_SETUP_RECOVERY_CONFLICT')
      const current = bytes(entry.relative)
      const currentHash = hashBytes(current)
      if (currentHash !== entry.nextHash && currentHash !== hashBytes(previous)) throw fail('CETVIA_SETUP_RECOVERY_CONFLICT')
      return { ...entry, previous, currentHash }
    })
    // All targets, including the completion marker, already contain the new
    // values: the prior save completed and only journal cleanup was interrupted.
    if (!entries.every(entry => entry.currentHash === entry.nextHash)) {
      for (const entry of entries.reverse()) {
        if (entry.currentHash !== entry.nextHash) continue
        const target = checked(entry.relative)
        if (entry.previous === null) fs.unlinkSync(target)
        else {
          const temporary = stagedFile(target, entry.previous, '.setup-restore-')
          fs.renameSync(temporary, target)
        }
      }
    }
    regular(file, journalLimit)
    fs.unlinkSync(file)
  }
  function status() {
    if (recoveryError) {
      try { recoverTransaction(); recoveryError = undefined }
      catch (error) { recoveryError = error; throw error }
    }
    const settings = json('cetvia-config.json')
    const qq = json('cetviabridge/config.json', {})
    const marker = json('onboarding.json')
    const completed = marker?.schema === schema && marker?.completed === true
    const existingInstallation = !!settings || account(String(qq.ownerQQ ?? ''))
    const mode = modeNames.includes(settings?.mode) ? settings.mode : 'bundled-dsh'
    const defaults = {
      mode, ownerQQ: account(String(qq.ownerQQ ?? '')) ? String(qq.ownerQQ) : '',
      botQQ: account(String(qq.messaging?.botQQ ?? ''), true) ? String(qq.messaging?.botQQ ?? '') : '',
      provider: providers.includes(qq.messaging?.provider) ? qq.messaging.provider : 'napcat',
      bridgeOrigin: mode === 'existing-bridge' && typeof settings?.existingBridge?.origin === 'string' ? settings.existingBridge.origin : 'http://127.0.0.1:3100',
      bridgeConfig: mode === 'existing-bridge' && typeof settings?.existingBridge?.bridgeConfig === 'string' ? settings.existingBridge.bridgeConfig : '',
    }
    return { ok: true, completed, existingInstallation, revision: revision(), defaults,
      message: existingInstallation && !completed ? '检测到已有 Cetvia 实例，可以保留现有连接和全部本机资料。' : '' }
  }
  function transaction(changes, expectedRevision) {
    if (typeof expectedRevision !== 'string' || expectedRevision !== revision()) throw fail('CETVIA_SETUP_CONFLICT')
    const staged = []
    const committed = []
    let journalWritten = false
    let restoreFailed = false
    try {
      for (const [relative, value] of Object.entries(changes)) {
        if (!files.includes(relative) || typeof value !== 'string' || Buffer.byteLength(value) > maxText) throw fail('CETVIA_SETUP_INPUT_INVALID')
        const file = checked(relative)
        const previous = bytes(relative)
        const temporary = stagedFile(file, value)
        staged.push({ relative, file, temporary, previous, nextHash: hashBytes(Buffer.from(value)) })
      }
      if (expectedRevision !== revision()) throw fail('CETVIA_SETUP_CONFLICT')
      const journalFile = checked(journalName, journalLimit)
      if (fs.existsSync(journalFile)) throw fail('CETVIA_SETUP_RECOVERY_CONFLICT')
      const journal = JSON.stringify({ schema: 1, entries: staged.map(({ relative, previous, nextHash }) => ({ relative, previous: previous === null ? null : previous.toString('base64'), nextHash })) })
      const journalTemp = stagedFile(journalFile, journal)
      fs.renameSync(journalTemp, journalFile)
      journalWritten = true
      for (const entry of staged) {
        checked(entry.relative)
        fs.renameSync(entry.temporary, entry.file)
        committed.push(entry)
      }
      fs.unlinkSync(journalFile)
      journalWritten = false
    } catch (error) {
      for (const entry of committed.reverse()) {
        try {
          checked(entry.relative)
          if (entry.previous === null) fs.unlinkSync(entry.file)
          else {
            const restore = stagedFile(entry.file, entry.previous, '.setup-restore-')
            fs.renameSync(restore, entry.file)
          }
        } catch { restoreFailed = true }
      }
      if (journalWritten && !restoreFailed) { try { fs.unlinkSync(checked(journalName, journalLimit)) } catch { /* recover on next launch */ } }
      throw error.code?.startsWith('CETVIA_SETUP_') ? error : fail('CETVIA_SETUP_WRITE_FAILED')
    } finally {
      for (const entry of staged) { try { fs.unlinkSync(entry.temporary) } catch (error) { if (error.code !== 'ENOENT') {} } }
    }
  }
  const encode = value => JSON.stringify(value, null, 2) + '\n'
  function marker(mode, migrated = false) { return encode({ schema, completed: true, mode, migrated, completedAt: now() }) }
  function save(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !modeNames.includes(input.mode) || !account(input.ownerQQ) ||
        !account(input.botQQ ?? '', true) || !providers.includes(input.provider ?? 'napcat') ||
        (input.botQQ && input.botQQ === input.ownerQQ) || typeof input.revision !== 'string') throw fail('CETVIA_SETUP_INPUT_INVALID')
    const current = status()
    if (current.existingInstallation && input.replaceExisting !== true) throw fail('CETVIA_SETUP_EXISTING')
    const changes = {}
    if (input.mode === 'existing-bridge') {
      if (input.importPersona === true) throw fail('CETVIA_SETUP_PERSONA_EXISTING_BRIDGE')
      const target = bridgeFile(input.bridgeConfig)
      if (String(target.config.ownerQQ) !== input.ownerQQ) throw fail('CETVIA_SETUP_BRIDGE_INVALID')
      changes['cetvia-config.json'] = encode({ mode: 'existing-bridge', existingBridge: {
        origin: origin(input.bridgeOrigin), bridgeConfig: target.path, key: 'private:' + input.ownerQQ,
      } })
    } else {
      const config = json('cetviabridge/config.json', {})
      const next = { port: 3100, ownerQQ: '', whitelist: [], consoleToken: '', dsh: { baseUrl: '' },
        oneBot: { httpOrigin: 'http://127.0.0.1:3000', wsUrl: 'ws://127.0.0.1:3001', accessToken: '' }, ...config }
      next.ownerQQ = input.ownerQQ
      next.allow = { private: config.allow?.private ?? config.whitelist ?? [], groups: config.allow?.groups ?? config.messaging?.groupTargets ?? [] }
      next.whitelist = next.allow.private
      next.messaging = { ...config.messaging, enabled: false, botQQ: input.botQQ || '', provider: input.provider ?? 'napcat',
        toolsEnabled: false, sendingEnabled: false, selfHeal: config.messaging?.selfHeal !== false,
        groupTargets: next.allow.groups, groupAdminTargets: config.messaging?.groupAdminTargets ?? [] }
      changes['cetviabridge/config.json'] = encode(next)
      changes['cetvia-config.json'] = encode({ mode: 'bundled-dsh', dshPort: 3334, identity: null })
      changes['qq-connection.json'] = encode({ mode: 'bundled', cooldownUntil: 0 })
      if (input.importPersona === true) {
        if (typeof input.personaText !== 'string' || !input.personaText.trim() || !input.personaText.isWellFormed()) throw fail('CETVIA_SETUP_INPUT_INVALID')
        if (Buffer.byteLength(input.personaText) > maxText) throw fail('CETVIA_SETUP_PERSONA_TOO_LARGE')
        changes['persona.md'] = input.personaText
        changes['roles/默认角色.md'] = input.personaText
      } else {
        if (bytes('persona.md') === null) changes['persona.md'] = template
        if (bytes('roles/默认角色.md') === null) changes['roles/默认角色.md'] = template
      }
    }
    changes['onboarding.json'] = marker(input.mode)
    transaction(changes, input.revision)
    return { ok: true, ...status(), restartRequired: current.existingInstallation, message: current.existingInstallation
      ? '配置已保存。若聊天服务已启动，请从托盘退出后重新打开，让新模式生效。' : '初始设置已保存。现在可以进入聊天；内置模式需要登录你自己的 DeepSeek。' }
  }
  function keepExisting(input) {
    const current = status()
    if (!current.existingInstallation) throw fail('CETVIA_SETUP_INPUT_INVALID')
    transaction({ 'onboarding.json': marker(current.defaults.mode, true) }, input?.revision)
    return { ok: true, ...status(), message: '已保留现有配置与本机资料。' }
  }
  async function probe(input) {
    if (!input || !account(input.ownerQQ)) throw fail('CETVIA_SETUP_INPUT_INVALID')
    const destination = origin(input.bridgeOrigin)
    const target = bridgeFile(input.bridgeConfig)
    if (String(target.config.ownerQQ) !== input.ownerQQ) throw fail('CETVIA_SETUP_BRIDGE_INVALID')
    const pattern = /^[A-Za-z0-9_-]{16,128}$/
    let token = target.config.consoleToken
    if (typeof token !== 'string' || !pattern.test(token)) {
      try { token = text(plainBytes(path.join(path.dirname(target.path), 'state', 'console-token'), 512)).trim() }
      catch { throw fail('CETVIA_SETUP_BRIDGE_TOKEN') }
    }
    if (!pattern.test(token)) throw fail('CETVIA_SETUP_BRIDGE_TOKEN')
    let response
    try { response = await fetchImpl(destination + '/api/panel/conn', { method: 'GET', redirect: 'error',
      headers: { 'x-console-token': token, accept: 'application/json' }, signal: AbortSignal.timeout(2500) }) }
    catch { throw fail('CETVIA_SETUP_BRIDGE_DOWN') }
    if ([401, 403].includes(response.status)) { await response.body?.cancel(); throw fail('CETVIA_SETUP_BRIDGE_AUTH') }
    if (response.status !== 200 || !response.headers.get('content-type')?.startsWith('application/json') || !response.body) {
      await response.body?.cancel(); throw fail('CETVIA_SETUP_BRIDGE_DOWN')
    }
    const reader = response.body.getReader()
    let size = 0; const chunks = []
    try {
      for (;;) { const { value, done } = await reader.read(); if (done) break; size += value.length; if (size > 8192) throw fail('CETVIA_SETUP_BRIDGE_DOWN'); chunks.push(value) }
      const data = JSON.parse(Buffer.concat(chunks, size).toString('utf8'))
      if (data?.ok !== true || data.bridge !== true) throw fail('CETVIA_SETUP_BRIDGE_DOWN')
      return { ok: true, dshReady: data.dshReady === true, message: data.dshReady === true ? '桥接和 DSH 已就绪。' : '桥接可连接，DSH 尚未就绪。可保存后继续检查原桥接。' }
    } catch (error) { throw error.code?.startsWith('CETVIA_SETUP_') ? error : fail('CETVIA_SETUP_BRIDGE_DOWN') }
    finally { void reader.cancel().catch(() => {}); reader.releaseLock() }
  }
  try { recoverTransaction() } catch (error) { recoveryError = error }
  return { status, save, keepExisting, probe }
}

module.exports = { createCetviaOnboarding }
