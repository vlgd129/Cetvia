const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { gzipSync, gunzipSync } = require('node:zlib')
const { DatabaseSync } = require('node:sqlite')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')
const { readBridgePersona } = require('./cetvia-bridge-persona.cjs')

const MB = 1024 * 1024
const LIMIT = 64 * MB
const MAGIC = Buffer.from('CETVIA-PARTNER-1\n')
const header = MAGIC.length + 32
const tables = ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']
const common = ['id', 'title', 'content', 'importance', 'keywords', 'status', 'source_session', 'hit_count', 'created_at', 'updated_at', 'last_accessed_at']
const extra = { soul: [], user: [], project: ['project', 'subcategory'], fact: ['project'], lesson: ['corrected', 'project'], topic: ['goal', 'project'], rules: ['project'] }
const folders = ['roles', 'diary', 'letters']
const special = ['persona.md', 'memory-notes.md', 'cetvia-profile.json', 'brand/avatar.png', 'avatar/cetvia.png']
const chatPersona = '@chat-persona'
const copiesDir = 'bridge-persona-copies'
const cardName = /^[\w\u4e00-\u9fff-]{1,40}$/u
const copyName = /^bridge-persona-copies\/[\w\u4e00-\u9fff-]{1,40}-[a-f0-9]{12}(?:-[a-f0-9-]{36})?\.md$/u
const digest = bytes => createHash('sha256').update(bytes).digest()
const fail = message => Object.assign(new Error(message), { userMessage: message })
const invalid = () => fail('备份内容损坏或与当前版本不兼容。')
const record = value => value && typeof value === 'object' && !Array.isArray(value)
const sameKeys = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const png = Buffer.from([137,80,78,71,13,10,26,10])
const ranges = { hour: [0,24], wave: [.2,2.2], speed: [.2,2.5], glow: [.2,2], glass: [.35,.98], glassBlur: [0,32] }
function appearance(value) {
  if (!record(value) || !['glass','transparent'].includes(value.surfaceMode) || !/^#[a-f0-9]{6}$/i.test(value.glassTint)) throw invalid()
  if (value.interfaceMotion !== undefined && typeof value.interfaceMotion !== 'boolean') throw invalid()
  const out = { surfaceMode: value.surfaceMode, glassTint: value.glassTint, interfaceMotion:value.interfaceMotion ?? true }
  if (value.fullscreenQuiet !== undefined) {
    if (typeof value.fullscreenQuiet !== 'boolean') throw invalid()
    out.fullscreenQuiet = value.fullscreenQuiet
  }
  for (const key of ['autoTime','cycle','powerSave']) {
    if (typeof value[key] !== 'boolean') throw invalid()
    out[key] = value[key]
  }
  for (const [key, [min, max]] of Object.entries(ranges)) {
    if (!Number.isFinite(value[key]) || value[key] < min || value[key] > max) throw invalid()
    out[key] = value[key]
  }
  return out
}
function allowedName(name) {
  if (special.includes(name) || name === chatPersona) return true
  if (typeof name !== 'string') return false
  const [folder, file, ...rest] = name.split('/')
  return folders.includes(folder) && !rest.length && typeof file === 'string' && file.length < 250 &&
    /^[^<>:"/\\|?*\x00-\x1f]+\.md$/iu.test(file) && !/^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(file) &&
    (folder !== 'diary' || /^\d{4}-\d\d-\d\d\.md$/.test(file))
}
function checked(file, maximum = LIMIT) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!st) return null
  if (!st.isFile() || st.nlink !== 1 || path.relative(file, fs.realpathSync.native(file)) || st.size > maximum) throw fail('文件超过限制或路径被重定向，已停止。')
  return st
}
function bytes(file, max = LIMIT) {
  const before = checked(file, max)
  if (!before) return null
  const handle = fs.openSync(file, 'r')
  try {
    const stat = fs.fstatSync(handle)
    if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size || stat.nlink !== 1) throw invalid()
    const result = Buffer.alloc(stat.size)
    let pos = 0
    while (pos < result.length) {
      const n = fs.readSync(handle, result, pos, result.length - pos, pos)
      if (!n) throw fail('资料刚刚发生了变化，请重新备份。')
      pos += n
    }
    const after = fs.fstatSync(handle)
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs) throw fail('资料刚刚发生了变化，请重新备份。')
    return result
  } finally { fs.closeSync(handle) }
}
function atomic(file, body, max = LIMIT) {
  createOwnDirectory(path.dirname(file))
  checked(file, max)
  const temp = path.join(path.dirname(file), '.cetvia-backup-' + randomUUID() + '.tmp')
  try {
    fs.writeFileSync(temp, body, { flag:'wx', mode:0o600, flush:true })
    fs.renameSync(temp, file)
  } finally { fs.rmSync(temp, { force:true }) }
}
function remove(file) {
  if (checked(file, LIMIT * 2)) fs.unlinkSync(file)
}
function portableProfile(raw, importing) {
  const value = JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, ''))
  const out = {}
  for (const [key, limit] of Object.entries({ name:160, subtitle:220, birthday:10 })) {
    const v = value?.[key] ?? ''
    if (typeof v !== 'string' || v.length > limit) throw invalid()
    out[key] = v
  }
  out.avatar = ['brand/avatar.png','avatar/cetvia.png'].includes(value.avatar) ? value.avatar : ''
  if (importing && (!sameKeys(value, Object.keys(out)) || value.avatar !== out.avatar)) throw invalid()
  return Buffer.from(JSON.stringify(out, null, 2) + '\n')
}
function validateDocument(name, data, importing) {
  if (!allowedName(name)) throw invalid()
  if (name === chatPersona) {
    const v = JSON.parse(data.toString('utf8'))
    if (!sameKeys(v, ['name','template','instructions']) || typeof v.name !== 'string' || v.name.length > 64 ||
        !['friendly','custom'].includes(v.template) || typeof v.instructions !== 'string' || v.instructions.length > 8192) throw invalid()
    return data
  }
  if (name.endsWith('.png')) {
    if (data.length > 2*MB || !data.subarray(0,8).equals(png)) throw invalid()
  } else {
    if (data.length > 256*1024) throw invalid()
    if (name === 'cetvia-profile.json') return portableProfile(data, importing)
    new TextDecoder('utf-8',{ fatal:true }).decode(data)
  }
  return data
}
function columns(table) { return [...common, ...extra[table]] }
function validateBridgeCard(card) {
  if (!sameKeys(card, ['name','text']) || typeof card.name !== 'string' || !cardName.test(card.name) ||
      typeof card.text !== 'string' || Buffer.byteLength(card.text) > 64 * 1024) throw invalid()
  return card
}
function summaryFor(names, memories) {
  const count = folder => names.filter(name => name.startsWith(folder + '/')).length
  return { memories, roles:count('roles') + Number(names.includes('persona.md')) + Number(names.includes(chatPersona)),
    diary:count('diary'), letters:count('letters'), notes:Number(names.includes('memory-notes.md')),
    profile:names.includes('cetvia-profile.json'), avatars:names.filter(name => name.endsWith('.png')).length, appearance:true }
}
function checkRows(memory) {
  if (!sameKeys(memory, ['enabled', 'levels']) || typeof memory.enabled !== 'boolean' || !sameKeys(memory.levels, tables)) throw invalid()
  let count = 0
  for (const table of tables) {
    const rows = memory.levels[table]
    if (!Array.isArray(rows)) throw invalid()
    count += rows.length
    if (count > 300000) throw fail('记忆条数超过当前备份格式的限制。')
    const seen = new Set()
    for (const row of rows) {
      if (!sameKeys(row, columns(table)) || typeof row.id !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(row.id) || seen.has(row.id) ||
          typeof row.content !== 'string' || !row.content.trim() || typeof row.status !== 'string' || !Number.isSafeInteger(row.importance) ||
          !Number.isSafeInteger(row.created_at) || !Number.isSafeInteger(row.updated_at)) throw invalid()
      for (const value of Object.values(row)) {
        if (value !== null && !Number.isSafeInteger(value) && !(typeof value === 'string' && value.length <= 65536)) throw invalid()
      }
      seen.add(row.id)
    }
  }
  return count
}
function connectMemory(file, readOnly) {
  if (!checked(file, Number.MAX_SAFE_INTEGER)) throw fail('未找到本机记忆库，请先打开一次本机记忆页。')
  for (const suffix of ['-wal','-shm','-journal']) checked(file + suffix, Number.MAX_SAFE_INTEGER)
  const db = new DatabaseSync(file, {readOnly, allowExtension:false})
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000')
    if (db.prepare('PRAGMA application_id').get().application_id !== 0x4354564d || db.prepare('PRAGMA user_version').get().user_version !== 1) throw invalid()
    return db
  } catch (error) { db.close(); throw error }
}
function collectMemory(file, accountBytes) {
  const db = connectMemory(file, true)
  try {
    db.exec('BEGIN')
    const enabled = db.prepare('SELECT enabled FROM cetvia_memory_settings WHERE id=1').get()?.enabled === 1
    const levels = {}
    for (const table of tables) {
      const rows = []
      for (const row of db.prepare('SELECT ' + columns(table).join(',') + ' FROM ' + table + ' ORDER BY id').iterate()) {
        accountBytes(Buffer.byteLength(JSON.stringify(row))+1)
        rows.push(row)
      }
      levels[table] = rows
    }
    return { enabled, levels }
  } finally { db.close() }
}
function encode(value) {
  const plain = Buffer.from(JSON.stringify(value))
  if (plain.length > LIMIT - header) throw fail('本机伙伴资料超过 64 MB，无法写入此格式。')
  const compressed = gzipSync(plain)
  if (compressed.length + header > LIMIT) throw fail('备份包超过 64 MB。')
  return Buffer.concat([MAGIC, digest(compressed), compressed])
}
function decode(buffer) {
  if (!buffer || buffer.length > LIMIT || !buffer.subarray(0,MAGIC.length).equals(MAGIC) ||
      !digest(buffer.subarray(header)).equals(buffer.subarray(MAGIC.length,header))) throw invalid()
  const data = JSON.parse(gunzipSync(buffer.subarray(header), {maxOutputLength:LIMIT}).toString('utf8'))
  const fields = ['createdAt','memory','files','appearance']
  if (record(data) && Object.hasOwn(data,'bridgePersona')) { validateBridgeCard(data.bridgePersona); fields.push('bridgePersona') }
  if (!sameKeys(data,fields) || !Number.isSafeInteger(data.createdAt) || data.createdAt < 0 || data.createdAt > 8640000000000000 ||
      !Array.isArray(data.files) || data.files.length > 32768) throw invalid()
  data.appearance = appearance(data.appearance)
  const count = checkRows(data.memory)
  const seen = new Set()
  for (const item of data.files) {
    if (!sameKeys(item,['name','body']) || !allowedName(item.name) || seen.has(item.name.toLowerCase()) ||
        typeof item.body !== 'string' || item.body.length > 3*MB) throw invalid()
    const raw = Buffer.from(item.body,'base64')
    if (raw.toString('base64') !== item.body) throw invalid()
    validateDocument(item.name, raw, true)
    seen.add(item.name.toLowerCase())
  }
  return { data, summary: { createdAt:data.createdAt, ...summaryFor(data.files.map(item => item.name),count),
    bridgePersonaName:data.bridgePersona?.name } }
}
function createPartnerBackup({ local, memoryFile, settingsPath }) {
  const state = path.join(local,'desktop','partner-restore')
  const pending = path.join(state,'pending.cetbackup')
  const journal = path.join(state,'journal.json')
  const appliedAppearance = path.join(state,'appearance.json')
  const commitTable = 'cetvia_partner_restore_commit'
  // The model settings file also contains credentials. Only the persona fields cross the backup boundary.
  function settings() {
    const data = settingsPath && bytes(settingsPath,64*1024)
    const stored = data ? JSON.parse(data.toString('utf8')) : {}
    if (!record(stored)) throw invalid()
    return stored
  }
  function currentFile(name) {
    if (name === chatPersona) {
      const value = settings().persona
      if (!value) return null
      const persona = {name:value.name || '',template:value.template === 'friendly' ? 'friendly' : 'custom',instructions:value.instructions || ''}
      return validateDocument(name,Buffer.from(JSON.stringify(persona)),false)
    }
    return bytes(target(name),name.endsWith('.png') ? 2*MB : 256*1024)
  }
  function applyFile(name, body) {
    if (name === chatPersona) {
      if (!settingsPath) throw fail('无法确定本机聊天人格配置位置。')
      const stored = settings()
      if (body === null) delete stored.persona
      else stored.persona = JSON.parse(validateDocument(name,Buffer.from(body,'base64'),true).toString('utf8'))
      const text = JSON.stringify(stored,null,2) + '\n'
      if (Buffer.byteLength(text) > 64*1024) throw fail('恢复后的人格设置超过应用限制。')
      atomic(settingsPath,text,64*1024)
      return
    }
    if (body === null) remove(target(name))
    else atomic(target(name),Buffer.from(body,'base64'))
  }
  function documentNames() {
    const names = [...special,chatPersona]
    for (const folder of folders) {
      const dir = path.join(local,folder)
      if (!fs.existsSync(dir)) continue
      if (!fs.lstatSync(dir).isDirectory() || path.relative(dir,fs.realpathSync.native(dir))) throw invalid()
      for (const item of fs.readdirSync(dir,{withFileTypes:true})) {
        const name = folder + '/' + item.name
        if (allowedName(name)) names.push(name)
      }
    }
    return names
  }
  async function scope() {
    const names = documentNames().filter(name => name === chatPersona ? Boolean(currentFile(name)) :
      checked(target(name), name.endsWith('.png') ? 2*MB : 256*1024))
    const db = connectMemory(memoryFile, true)
    let memories
    try {
      memories = db.prepare('SELECT ' + tables.map(table => '(SELECT COUNT(*) FROM ' + table + ')').join('+') + ' AS n').get().n
    } finally { db.close() }
    const card = await readBridgePersona(local)
    const bridge = card?.ok ? { name:card.roleName, revision:digest(card.text).toString('hex') } :
      card ? { error:card.error } : null
    return { ...summaryFor(names,memories), localRoles:names.filter(name => name.startsWith('roles/')).map(name => name.slice(6,-3)),
      legacyPersona:names.includes('persona.md'), chatPersona:names.includes(chatPersona), bridge }
  }
  async function exportWithSelection(ocean, selection) {
    if (selection == null) return snapshot(ocean)
    const card = await readBridgePersona(local)
    if (!card?.ok || card.roleName !== selection.name || digest(card.text).toString('hex') !== selection.revision) {
      throw fail('桥接人格卡已变更或暂时无法读取，请刷新导出范围后重新选择。')
    }
    return snapshot(ocean,{name:card.roleName,text:card.text})
  }
  function snapshot(ocean, bridgePersona) {
    let used = 0
    const account = length => { used += length; if (used > LIMIT) throw fail('本机伙伴资料超过 64 MB。') }
    const memory = collectMemory(memoryFile, account)
    const files = []
    for (const name of documentNames()) {
      const file = currentFile(name)
      if (!file) continue
      const body = validateDocument(name,file,false).toString('base64')
      account(body.length + name.length)
      files.push({name,body})
    }
    const value = { createdAt:Date.now(), memory, files, appearance:appearance(ocean) }
    if (bridgePersona) value.bridgePersona = validateBridgeCard(bridgePersona)
    const buffer = encode(value)
    return { buffer, summary:decode(buffer).summary }
  }
  function stage(buffer) {
    decode(buffer)
    if (checked(pending) || checked(journal, LIMIT * 2)) throw fail('已经有一份待恢复备份，请先重启 Cetvia。')
    atomic(pending,buffer)
  }
  // A journal exists before the first file replacement. Its ID is committed with
  // the SQLite changes, so interruption on either side of COMMIT is recoverable.
  function target(name) {
    if (name === '@appearance') return appliedAppearance
    if (!allowedName(name) && !copyName.test(name)) throw invalid()
    return path.join(local,name)
  }
  function restoredCopy(card) {
    const body = Buffer.from(card.text)
    const stem = copiesDir + '/' + card.name + '-' + digest(body).toString('hex').slice(0,12)
    let name = stem + '.md'
    const existing = checked(target(name), Number.MAX_SAFE_INTEGER)
    if (existing) {
      if (existing.size === body.length && bytes(target(name),64*1024)?.equals(body)) return null
      const variants = fs.readdirSync(copiesDirectory()).map(file => copiesDir + '/' + file)
        .filter(file => file.startsWith(stem + '-') && copyName.test(file))
      for (const variant of variants) {
        if (checked(target(variant),Number.MAX_SAFE_INTEGER)?.size === body.length && bytes(target(variant),64*1024)?.equals(body)) return null
      }
      name = stem + '-' + randomUUID() + '.md'
      if (checked(target(name))) throw fail('未能为人格卡副本选择文件名，请重试。')
    }
    return {name,body:body.toString('base64')}
  }
  function copiesDirectory() {
    const dir = path.join(local,copiesDir)
    const stat = fs.lstatSync(dir, { throwIfNoEntry:false })
    return stat?.isDirectory() && !path.relative(dir,fs.realpathSync.native(dir)) ? dir : null
  }
  function rollbackFiles(prior) {
    for (const row of prior.files) applyFile(row.name,row.body)
  }
  function restoreQueued() {
    if (!checked(pending) && !checked(journal,LIMIT*2)) return null
    const db = connectMemory(memoryFile, false)
    try {
      db.exec('CREATE TABLE IF NOT EXISTS ' + commitTable + ' (slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL)')
      const existing = bytes(journal, LIMIT * 2)
      if (existing) {
        const prior = JSON.parse(existing.toString('utf8'))
        if (!sameKeys(prior,['id','files']) || !Array.isArray(prior.files)) throw invalid()
        if (db.prepare('SELECT id FROM ' + commitTable + ' WHERE slot=1').get()?.id === prior.id) {
          remove(pending); remove(journal)
          return 'restored'
        }
        rollbackFiles(prior)
        remove(journal)
      }
      const buffer = bytes(pending)
      if (!buffer) return null
      const {data} = decode(buffer)
      const id = randomUUID()
      const changes = [...data.files, {name:'@appearance', body:Buffer.from(JSON.stringify({id, settings:data.appearance})).toString('base64')}]
      if (data.bridgePersona) {
        const copy = restoredCopy(data.bridgePersona)
        if (copy) changes.push(copy)
      }
      const prior = {id, files:[]}
      let rollbackSize = 0
      for (const row of changes) {
        const old = currentFile(row.name)
        const body = old?.toString('base64') ?? null
        rollbackSize += body?.length || 0
        if (rollbackSize > LIMIT) throw fail('目标资料过大，无法安全创建恢复撤销记录。')
        prior.files.push({name:row.name, body})
      }
      db.exec('BEGIN IMMEDIATE')
      let written = false
      try {
        for (const table of tables) {
          const fields = columns(table)
          const statement = db.prepare('INSERT OR REPLACE INTO ' + table + ' (' + fields.join(',') + ') VALUES (' + fields.map(()=>'?').join(',') + ')')
          for (const row of data.memory.levels[table]) statement.run(...fields.map(key=>row[key]))
        }
        db.prepare('UPDATE cetvia_memory_settings SET enabled=? WHERE id=1').run(Number(data.memory.enabled))
        atomic(journal,JSON.stringify(prior),LIMIT*2)
        written = true
        for (const row of changes) applyFile(row.name,row.body)
        db.prepare('INSERT OR REPLACE INTO ' + commitTable + ' VALUES (1,?)').run(id)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        if (written) { rollbackFiles(prior); remove(journal) }
        throw error
      }
      remove(pending); remove(journal)
      return 'restored'
    } finally { db.close() }
  }
  function restoredAppearance(ack) {
    const raw = bytes(appliedAppearance,4096)
    if (!raw) return null
    const value = JSON.parse(raw.toString('utf8'))
    if (ack === value.id) { remove(appliedAppearance); return null }
    return {id:value.id,settings:appearance(value.settings)}
  }
  return {snapshot, scope, exportWithSelection, stage, restoreQueued, restoredAppearance, copiesDirectory,
    needsRecovery:()=>fs.existsSync(journal),
    status:()=>({pending:Boolean(checked(pending)), hasCopies:Boolean(copiesDirectory())}),
    cancel:()=>{ if (checked(journal,LIMIT*2)) throw fail('恢复尚在处理中，请先重启 Cetvia。'); remove(pending) } }
}
module.exports = { createPartnerBackup, decode, checked, bytes, atomic, encode }
