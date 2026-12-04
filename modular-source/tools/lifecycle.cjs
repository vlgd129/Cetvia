'use strict'
const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { validId, plain, error, dir, write, json, parseManifest } = require('./catalog.cjs')
const { MAX_FILE, MAX_TOTAL, MAX_ARCHIVE, MAX_ENTRIES, entryParts, entryIndex, readZip } = require('./zipmini.cjs')

const metadataFile = 'checksums.json'
const sha256 = contents => createHash('sha256').update(contents).digest('hex')

function statDirect(target, directory) {
  const stat = fs.lstatSync(target)
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1) ||
    path.relative(target, fs.realpathSync.native(target))) throw error('unsafe_path', '请选择普通本地文件或目录。')
  return stat
}

function statOptional(target, directory) {
  try { return statDirect(target, directory) } catch (e) { if (e.code === 'ENOENT') return null; throw e }
}

function readBytes(file, max) {
  const before = statDirect(file, false)
  if (before.size > max) throw error('package_too_large', '模块文件超过允许的大小。')
  const fd = fs.openSync(file, 'r')
  try {
    const actual = fs.fstatSync(fd)
    if (actual.dev !== before.dev || actual.ino !== before.ino || actual.nlink !== 1 ||
      actual.size !== before.size || path.relative(file, fs.realpathSync.native(file))) throw error('unsafe_path', '模块文件在读取期间发生变化。')
    const data = Buffer.alloc(before.size + 1)
    if (fs.readSync(fd, data, 0, data.length, 0) !== before.size ||
      fs.fstatSync(fd).mtimeMs !== before.mtimeMs) throw error('unsafe_path', '模块文件在读取期间发生变化。')
    return data.subarray(0, before.size)
  } finally { fs.closeSync(fd) }
}

function readFolder(folder, { packing = false } = {}) {
  const files = new Map(), index = entryIndex()
  let total = 0, count = 0
  function walk(relative) {
    const parent = path.join(folder, relative)
    statDirect(parent, true)
    for (const item of fs.readdirSync(parent, { withFileTypes: true })) {
      const name = relative ? relative + '/' + item.name : item.name
      if (packing && (item.name === 'node_modules' || name === metadataFile)) continue
      index(name, item.isDirectory())
      if (++count > MAX_ENTRIES) throw error('package_too_large', '模块包文件数量过多。')
      if (item.isDirectory()) walk(name)
      else {
        const data = readBytes(path.join(folder, name), Math.min(MAX_FILE, MAX_TOTAL - total))
        total += data.length
        files.set(name, data)
      }
    }
  }
  walk('')
  return files
}

function checksums(files) {
  const pairs = [...files].filter(([name]) => name !== metadataFile).sort(([a], [b]) => a.localeCompare(b, 'en'))
  return Object.fromEntries(pairs.map(([name, data]) => [name, sha256(data)]))
}

function validatePackage(files) {
  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes || manifestBytes.length > 64 * 1024) throw error('invalid_manifest', '模块包根目录需要有效的 manifest.json。')
  let raw
  try { raw = JSON.parse(manifestBytes.toString('utf8').replace(/^\uFEFF/, '')) }
  catch { throw error('invalid_manifest', '模块描述文件不是有效的 JSON。') }
  if (!validId(raw?.id)) throw error('invalid_manifest', '模块 ID 须以小写字母开头，仅允许小写字母、数字、中划线和下划线，并使用非保留名称。')
  const manifest = parseManifest(raw, raw.id)
  if (manifest.apiVersion !== 1) throw error('invalid_manifest', '此模块需要 API ' + manifest.apiVersion + '，当前支持 API 1。')
  for (const name of [manifest.entry, manifest.ui].filter(Boolean)) {
    const bytes = files.get(name)
    if (!bytes || !bytes.length || bytes.length > 256 * 1024) throw error('invalid_manifest', '模块入口或页面缺失，或超过 256 KB。')
  }
  const hashes = checksums(files)
  if (files.has(metadataFile)) {
    let declared
    try { declared = JSON.parse(files.get(metadataFile).toString('utf8')) } catch {}
    if (!plain(declared) || Object.keys(declared).length !== Object.keys(hashes).length ||
      Object.entries(hashes).some(([name, hash]) => !Object.hasOwn(declared, name) || declared[name] !== hash)) {
      throw error('checksum_mismatch', '模块包的文件校验不符。')
    }
  }
  return { manifest, hashes }
}

function inspect({ file, dir: folder, sha256: expected } = {}) {
  const source = file ?? folder
  // On Windows keep device and UNC paths outside the local package picker.
  if ((file !== undefined && folder !== undefined) || typeof source !== 'string' || !path.isAbsolute(source) ||
    (process.platform === 'win32' && !/^[A-Za-z]:[\\/]/.test(source)) || source.includes('\0')) {
    throw error('invalid_source', '请选择本机的 .cetmod 文件或模块目录。')
  }
  const input = path.resolve(source)
  if (file !== undefined && path.extname(input).toLowerCase() !== '.cetmod') {
    throw error('invalid_source', '请选择 .cetmod 模块包。')
  }
  const archive = file === undefined ? null : readBytes(input, MAX_ARCHIVE)
  const files = archive ? readZip(archive) : readFolder(input)
  const { manifest, hashes } = validatePackage(files)
  // Include metadata separately in the folder preview digest so any reviewed
  // bytes are tied to the subsequent install.
  const hash = sha256(archive ?? JSON.stringify([hashes, files.has(metadataFile) ? sha256(files.get(metadataFile)) : null]))
  if (expected !== undefined && expected !== hash) throw error('stale_package', '模块包已更改，请重新选择。', 409)
  return { manifest, files, hash, from: path.basename(input) }
}

function fromTemplate({ id, name, description = '', template, text, entries }) {
  if (!validId(id)) throw error('invalid_id', '模块 ID 须以小写字母开头，只能包含小写字母、数字、中划线和下划线。')
  if (typeof name !== 'string' || !name.trim() || name.length > 100 || typeof description !== 'string' || description.length > 800) {
    throw error('invalid_template', '请填写 1 至 100 字的名称和最多 800 字的用途说明。')
  }
  let action, source
  if (template === 'lookup') {
    const pairs = plain(entries) ? Object.entries(entries) : []
    if (!pairs.length || pairs.length > 32 || pairs.some(([key, value]) => !key.trim() || key.length > 100 ||
        typeof value !== 'string' || !value.trim() || value.length > 800)) {
      throw error('invalid_template', '请填写 1 至 32 项查表内容，每项名称最多 100 字，结果最多 800 字。')
    }
    const normalized = pairs.map(([key, value]) => [key.trim(), value])
    if (new Set(normalized.map(([key]) => key)).size !== normalized.length) throw error('invalid_template', '查表名称不能重复。')
    action = { name: 'run', label: '查找条目', description: '按条目名称查找预先填写的内容。', args: { key: 'string' } }
    source = `const entries = new Map(${JSON.stringify(normalized)})
export function run({ key }) {
  if (!entries.has(key.trim())) return { found: false }
  return { found: true, text: entries.get(key.trim()) }
}
`
  } else {
    if (!['text', 'format'].includes(template)) throw error('invalid_template', '请选择一种可用的功能模板。')
    if (typeof text !== 'string' || !text.trim() || text.length > 8000) throw error('invalid_template', '请填写 1 至 8000 字的文本。')
    if (template === 'format') {
      if (!text.includes('{{text}}')) throw error('invalid_template', '文本中需要至少一个 {{text}} 占位符。')
      action = { name: 'run', label: '套用文本格式', description: '用输入文字替换模板中的 {{text}}，返回排版后的文字。', args: { text: 'string' } }
      source = `const parts = ${JSON.stringify(text)}.split('{{text}}')
const staticLength = parts.reduce((size, part) => size + part.length, 0)
export function run({ text }) {
  if (staticLength + text.length * (parts.length - 1) > 16000) throw Error('生成的文字超过 16000 字，请缩短输入。')
  return { text: parts.join(text) }
}
`
    } else {
      action = { name: 'run', label: '返回固定文本', description: '返回创建功能时填写的固定文本。', args: {} }
      source = `export function run() { return { text: ${JSON.stringify(text)} } }\n`
    }
  }
  const files = new Map([
    ['manifest.json', Buffer.from(JSON.stringify({ id, name: name.trim(), description: description.trim(), apiVersion: 1,
      kind: 'tool', version: '1.0.0', permissions: [], actions: [action] }, null, 2))],
    ['main.mjs', Buffer.from(source)],
  ])
  const { manifest, hashes } = validatePackage(files)
  files.set(metadataFile, Buffer.from(JSON.stringify(hashes, null, 2)))
  return { manifest, files, hash: sha256(JSON.stringify(hashes)), from: 'Cetvia' }
}

function writeFiles(folder, files) {
  for (const [name, data] of files) {
    const target = path.join(folder, ...entryParts(name))
    dir(path.dirname(target))
    fs.writeFileSync(target, data, { flag: 'wx', mode: 0o600 })
  }
}

function loadLifecycle(stateDir, userDir) {
  const recordPath = path.join(stateDir, 'module-state.json')
  const trashPath = () => dir(path.join(userDir, '.trash'))
  let record = json(recordPath, { version: 1, modules: {}, trash: [] })
  if (record.version !== 1 || !plain(record.modules) || !Array.isArray(record.trash)) throw Error('模块状态文件格式无效。')

  function save(next) {
    write(recordPath, JSON.stringify(next, null, 2))
    record = next
  }
  function moduleState(id) {
    return Object.hasOwn(record.modules, id) ? record.modules[id] : null
  }
  function trashEntry(item, reason) {
    const { id, name, version } = item.manifest
    return { trashId: randomUUID(), id, name, version, at: new Date().toISOString(), reason }
  }
  function trashFolder(entry) {
    if (!validId(entry.id) || !/^[0-9a-f-]{36}$/.test(entry.trashId)) throw error('invalid_trash', '回收站记录无效。')
    return path.join(trashPath(), entry.id + '-' + entry.trashId)
  }
  function checkTarget(id) {
    if (!validId(id)) throw error('invalid_id', '模块 ID 无效。')
    const target = path.join(userDir, id)
    return { target, exists: Boolean(statOptional(target, true)) }
  }
  return {
    state: moduleState,
    summary(registry) {
      return { modules: record.modules, trash: record.trash.map(entry => ({ ...entry,
        restorable: !registry.has(entry.id) && !fs.existsSync(path.join(userDir, entry.id)) })) }
    },
    preview(input, lookup) {
      const pkg = inspect(input)
      const { id, name, version, permissions } = pkg.manifest
      const existing = lookup(id)
      if (existing && existing.source !== 'user') throw error('id_conflict', '「' + id + '」是内置模块，保留该 ID，请更换模块 ID。', 409)
      const { exists } = checkTarget(id)
      if (exists && !existing) throw error('stale_module', '目标模块已有目录，请重新扫描后确认。', 409)
      return { pkg, info: { id, name, version, permissions, sha256: pkg.hash, replaced: exists, existingFingerprint: existing?.fingerprint ?? null } }
    },
    create(input, lookup) {
      const pkg = fromTemplate(input)
      const { id, name, version, permissions } = pkg.manifest
      if (lookup(id) || checkTarget(id).exists) throw error('id_conflict', '此模块 ID 已被占用，请使用另一个 ID。', 409)
      return { pkg, info: { id, name, version, permissions, replaced: false } }
    },
    install({ pkg, info }, existing, input, revoke) {
      if (info.replaced && input.expectedFingerprint !== info.existingFingerprint) throw error('replacement_confirmation_required', '更新将把旧版本移到回收站，请重新确认。', 409)
      if (input.expectedFingerprint != null && !info.replaced) throw error('stale_module', '目标模块已更改，请重新确认。', 409)
      const { id, version } = info
      const { target } = checkTarget(id)
      const old = info.replaced ? trashEntry(existing, 'replaced') : null
      const destination = old ? trashFolder(old) : null
      const stage = fs.mkdtempSync(path.join(userDir, '.stage-'))
      let oldMoved = false, installed = false, undo
      try {
        writeFiles(stage, pkg.files)
        if (old) { fs.renameSync(target, destination); oldMoved = true }
        fs.renameSync(stage, target)
        installed = true
        undo = old ? revoke(existing) : undefined
        save({ ...record, modules: { ...record.modules, [id]: { enabled: true, source: 'user', installedAt: new Date().toISOString(),
          from: pkg.from, sha256: pkg.hash, manifestSnapshot: { id, version } } },
        trash: old ? [...record.trash, old] : record.trash })
      } catch (e) {
        if (installed) fs.renameSync(target, stage)
        if (oldMoved) fs.renameSync(destination, target)
        undo?.()
        throw e
      } finally {
        // Only remove our uniquely owned staging directory on an aborted install.
        if (path.dirname(stage) === userDir && /^\.stage-[A-Za-z0-9]+$/.test(path.basename(stage))) {
          if (statOptional(stage, true)) fs.rmSync(stage, { recursive: true, force: true })
        }
      }
    },
    enable(item, enabled) {
      if (item.source === 'external') throw error('external_module', '请在来源网关管理此模块。', 409)
      if (typeof enabled !== 'boolean') throw error('invalid_state', '请选择启用或停用。')
      const id = item.manifest.id
      const module = { ...moduleState(id), source: item.source, enabled, disabledAt: enabled ? null : new Date().toISOString() }
      save({ ...record, modules: { ...record.modules, [id]: module } })
    },
    uninstall(item, input, revoke) {
      if (item.source === 'builtin') throw error('builtin_module', '随包内置模块只能停用。', 409)
      if (item.source === 'external') throw error('external_module', '请在来源网关管理此模块。', 409)
      const id = item.manifest.id
      const { target, exists } = checkTarget(id)
      if (!exists) throw error('stale_module', '模块目录已变更，请重新扫描。', 409)
      const entry = trashEntry(item, 'uninstalled')
      const destination = trashFolder(entry)
      fs.renameSync(target, destination)
      let undo
      try {
        undo = revoke(item, input.purgeConfig === true)
        const module = { ...moduleState(id), source: 'user', enabled: false, uninstalledAt: entry.at, manifestSnapshot: { id, name: entry.name, version: entry.version } }
        save({ ...record, modules: { ...record.modules, [id]: module }, trash: [...record.trash, entry] })
      } catch (e) {
        fs.renameSync(destination, target)
        undo?.()
        throw e
      }
      return entry
    },
    restore(trashId, lookup) {
      const entry = record.trash.find(row => row.trashId === trashId)
      if (!entry) throw error('not_found', '没有找到这条回收站记录。', 404)
      const { id } = entry
      const { target, exists } = checkTarget(id)
      if (exists || lookup(id)) throw error('id_conflict', '该 ID 已安装，无法覆盖恢复。', 409)
      const origin = trashFolder(entry)
      const { manifest } = validatePackage(readFolder(origin))
      if (manifest.id !== id) throw error('stale_module', '回收站模块已发生变化。', 409)
      fs.renameSync(origin, target)
      try {
        const module = { enabled: true, source: 'user', installedAt: new Date().toISOString(), manifestSnapshot: { id, version: manifest.version } }
        save({ ...record, modules: { ...record.modules, [id]: module }, trash: record.trash.filter(row => row.trashId !== trashId) })
      } catch (e) {
        fs.renameSync(target, origin)
        throw e
      }
      return id
    },
  }
}

module.exports = { loadLifecycle, readFolder, validatePackage, sha256, metadataFile }
