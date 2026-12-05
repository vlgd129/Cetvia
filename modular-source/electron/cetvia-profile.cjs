const fs = require('node:fs')
const path = require('node:path')
const { createHash, randomUUID } = require('node:crypto')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')
const { setTimeout: wait } = require('node:timers/promises')

const DEFAULT = Object.freeze({ name: '', subtitle: '', birthday: '', avatar: '' })
const MAX_TEXT = 16 * 1024
const MAX_AVATAR = 2 * 1024 * 1024
const PNG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const JPEG_START = Buffer.from([0xff, 0xd8, 0xff])
const JPEG_END = Buffer.from([0xff, 0xd9])
const fail = message => Object.assign(new Error(message), { code: 'CETVIA_PROFILE_INVALID' })

function selectedImageType(bytes) {
  if (bytes.length > 33 && bytes.subarray(0, 8).equals(PNG) && bytes.toString('latin1', 12, 16) === 'IHDR') return 'image/png'
  if (bytes.subarray(0, 3).equals(JPEG_START) && bytes.lastIndexOf(JPEG_END) > 3) return 'image/jpeg'
  if (bytes.length > 20 && bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP') {
    const end = 8 + bytes.readUInt32LE(4)
    const firstChunkEnd = 20 + bytes.readUInt32LE(16)
    if (end <= bytes.length && firstChunkEnd <= end && firstChunkEnd > 20 &&
        ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('latin1', 12, 16))) return 'image/webp'
  }
  throw fail('头像文件损坏或格式不支持，请选择 PNG、JPG 或 WebP 图片。')
}

function text(value, maximum) {
  return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maximum) : ''
}
function birthday(value) {
  if (value === '' || value === undefined || value === null) return ''
  if (typeof value !== 'string' || !/^(?:\d{2}-\d{2}|\d{4}-\d{2}-\d{2})$/.test(value)) throw fail('生日格式请使用 MM-DD 或 YYYY-MM-DD。')
  const parts = value.split('-').map(Number)
  const year = parts.length === 2 ? 2000 : parts[0]
  const month = parts.at(-2), day = parts.at(-1)
  const date = new Date(0); date.setUTCFullYear(year, month - 1, day); date.setUTCHours(0, 0, 0, 0)
  if (year < 1 || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw fail('生日日期不存在，请检查月份和日期。')
  return value
}
function avatarValue(local, value) {
  if (typeof value !== 'string' || !value || value.length > 1024 || /^[\\/]{2}|^(?:https?|file|data):|[\u0000-\u001f]/i.test(value)) return ''
  if (path.isAbsolute(value)) return path.resolve(value)
  const relative = path.relative(local, path.resolve(local, value))
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative) ? relative.split(path.sep).join('/') : ''
}
function regular(file, maximum) {
  const info = fs.lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > maximum || path.relative(file, fs.realpathSync.native(file))) throw fail('本机文件路径异常或超过大小限制，已停止读取。')
  return info
}
function readBytes(file, maximum) {
  const before = regular(file, maximum)
  const fd = fs.openSync(file, 'r')
  try {
    const opened = fs.fstatSync(fd)
    if (opened.dev !== before.dev || opened.ino !== before.ino || opened.nlink !== 1 || opened.size > maximum) throw fail('文件已发生变化，请重新选择。')
    const bytes = Buffer.alloc(opened.size + 1); let offset = 0
    while (offset < bytes.length) { const n = fs.readSync(fd, bytes, offset, bytes.length - offset, offset); if (!n) break; offset += n }
    if (offset !== opened.size || fs.fstatSync(fd).mtimeMs !== opened.mtimeMs) throw fail('文件已发生变化，请重新选择。')
    return bytes.subarray(0, offset)
  } finally { fs.closeSync(fd) }
}
function firstRole(local) {
  const directory = path.join(local, 'roles')
  try {
    if (!fs.lstatSync(directory).isDirectory() || path.relative(directory, fs.realpathSync.native(directory))) return ''
    return fs.readdirSync(directory).filter(name => { try { return /\.md$/i.test(name) && !!regular(path.join(directory, name), 256 * 1024) } catch { return false } }).sort()[0] || ''
  } catch { return '' }
}

function createCetviaProfile({ local, nativeImage, selectAvatar }) {
  if (!path.isAbsolute(local) || path.basename(local).toLowerCase() !== 'local') throw fail('本机资料目录异常。')
  const root = path.resolve(local)
  createOwnDirectory(root)
  const file = path.join(root, 'cetvia-profile.json')
  const avatarFile = path.join(root, 'brand', 'avatar.png')
  const listeners = new Set()
  let saving = false

  function normalize(raw) {
    const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}
    let born = ''; try { born = birthday(value.birthday) } catch { /* Legacy invalid values are unset. */ }
    return { name: text(value.name, 160), subtitle: text(value.subtitle, 220), birthday: born, avatar: avatarValue(root, value.avatar) }
  }
  function ensure() {
    try { return normalize(JSON.parse(readBytes(file, MAX_TEXT).toString('utf8').replace(/^\uFEFF/, ''))) }
    catch (error) {
      if (error.code === 'ENOENT') {
        try { fs.writeFileSync(file, JSON.stringify(DEFAULT, null, 2) + '\n', { flag: 'wx', mode: 0o600 }) }
        catch (other) { if (other.code !== 'EEXIST') throw other }
      } else if (error.code !== 'CETVIA_PROFILE_INVALID' && !(error instanceof SyntaxError)) throw error
      return { ...DEFAULT }
    }
  }
  function normalizedPng(body) {
    if (!nativeImage) throw fail('当前环境无法处理头像。')
    if (body.length > MAX_AVATAR) throw fail('头像不能超过 2MB。')
    const image = nativeImage.createFromBuffer(body)
    if (image.isEmpty()) throw fail('头像文件损坏或不可读取，请选择 PNG、JPG 或 WebP 图片。')
    const size = image.getSize(); const ratio = Math.min(1, 512 / size.width, 512 / size.height)
    const normalized = ratio < 1 ? image.resize({ width: Math.max(1, Math.round(size.width * ratio)), height: Math.max(1, Math.round(size.height * ratio)) }) : image
    const png = normalized.toPNG()
    if (!png.subarray(0, 8).equals(PNG) || png.length > MAX_AVATAR) throw fail('头像不能超过 2MB。')
    return png
  }
  function avatarData(profile) {
    const candidates = [profile.avatar ? path.resolve(root, profile.avatar) : '', path.join(root, 'avatar', 'cetvia.png')]
    for (const candidate of candidates.filter(Boolean)) {
      try { return normalizedPng(readBytes(candidate, MAX_AVATAR)) } catch { /* Invalid overrides use the bundled fallback. */ }
    }
    return null
  }
  function output() {
    const profile = ensure(); const avatar = avatarData(profile)
    const name = firstRole(root)
    return { ok: true, profile, displayName: profile.name || '伙伴', roleName: name ? path.basename(name, path.extname(name)) : '',
      revision: createHash('sha256').update(JSON.stringify(profile)).update(avatar || '').digest('hex'),
      avatarUrl: avatar ? 'data:image/png;base64,' + avatar.toString('base64') : null }
  }
  async function write(filePath, bytes, maximum) {
    createOwnDirectory(path.dirname(filePath))
    if (fs.existsSync(filePath)) regular(filePath, maximum)
    const temp = path.join(path.dirname(filePath), '.profile-' + randomUUID() + '.tmp')
    try {
      fs.writeFileSync(temp, bytes, { flag: 'wx', mode: 0o600 })
      const pauses = [20, 60, 120, 250, 400]
      for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(temp, filePath); break }
        catch (error) {
          if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt >= pauses.length) throw error
          await wait(pauses[attempt])
          // Retry only the same atomic rename, never replay the save or accept
          // a redirected destination introduced while Windows held the file.
          createOwnDirectory(path.dirname(filePath))
          if (fs.existsSync(filePath)) regular(filePath, maximum)
        }
      }
    }
    finally { try { fs.unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') throw error } }
  }
  async function persist(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('个性化资料格式不正确。')
    const current = ensure()
    if (input.revision !== undefined && input.revision !== output().revision) throw fail('资料已被其他窗口修改，请重新读取后保存。')
    const profile = { name: text(input.name, 160), subtitle: text(input.subtitle, 220), birthday: birthday(input.birthday), avatar: current.avatar }
    let png
    if (input.avatarDataUrl !== undefined && input.avatarDataUrl !== null) {
      if (typeof input.avatarDataUrl !== 'string' || input.avatarDataUrl.length > Math.ceil(MAX_AVATAR / 3) * 4 + 64 ||
          !/^data:image\/png;base64,[A-Za-z0-9+/]+={0,2}$/.test(input.avatarDataUrl)) throw fail('请选择不超过 2MB 的有效头像图片。')
      const body = Buffer.from(input.avatarDataUrl.slice(input.avatarDataUrl.indexOf(',') + 1), 'base64')
      if (!body.subarray(0, 8).equals(PNG)) throw fail('请选择不超过 2MB 的有效 PNG 头像。')
      png = normalizedPng(body)
      profile.avatar = 'brand/avatar.png'
    } else if (input.avatarDataUrl === null) profile.avatar = ''
    const previousAvatar = (() => { try { return readBytes(avatarFile, MAX_AVATAR) } catch (error) { if (error.code !== 'ENOENT') throw error; return null } })()
    try {
      if (png) await write(avatarFile, png, MAX_AVATAR)
      await write(file, Buffer.from(JSON.stringify(profile, null, 2) + '\n'), MAX_TEXT)
    } catch (error) {
      if (png) { if (previousAvatar) await write(avatarFile, previousAvatar, MAX_AVATAR); else { try { fs.unlinkSync(avatarFile) } catch {} } }
      throw error
    }
    if (input.avatarDataUrl === null && previousAvatar) fs.unlinkSync(avatarFile)
    const result = output()
    for (const listener of listeners) { try { listener(result) } catch {} }
    return result
  }
  async function save(input) {
    if (saving) throw fail('正在保存个性化资料，请稍候。')
    saving = true
    try { return await persist(input) } finally { saving = false }
  }
  async function pick() {
    const selected = await selectAvatar?.()
    if (!selected) return { ok: false, canceled: true }
    const bytes = readBytes(selected, MAX_AVATAR)
    // Chromium decodes the original for cropping, including WebP and EXIF orientation.
    const type = selectedImageType(bytes)
    return { ok: true, avatarDataUrl: 'data:' + type + ';base64,' + bytes.toString('base64') }
  }
  function onChanged(listener) { listeners.add(listener); return () => listeners.delete(listener) }
  ensure()
  return { read: async () => output(), save, pick, onChanged, output }
}

module.exports = { createCetviaProfile, DEFAULT, birthday, firstRole }

