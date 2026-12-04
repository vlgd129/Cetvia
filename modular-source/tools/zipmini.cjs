'use strict'
const { crc32, deflateRawSync, inflateRawSync } = require('node:zlib')
const { error, deviceName } = require('./catalog.cjs')

const MAX_FILE = 5 * 1024 * 1024
const MAX_TOTAL = 20 * 1024 * 1024
const MAX_ARCHIVE = MAX_TOTAL + 1024 * 1024
const MAX_ENTRIES = 1024
const UTF8 = 0x800
const DESCRIPTOR = 8
const decoder = new TextDecoder('utf-8', { fatal: true })

function bad(message = '模块包 ZIP 的结构不受支持或数据损坏。') {
  throw error('invalid_archive', message)
}

function entryParts(name) {
  if (typeof name !== 'string' || Buffer.byteLength(name) > 500) bad('模块包内文件名太长。')
  const parts = name.split('/')
  if (parts.length > 12 || parts.some(part => !part || part.startsWith('.') ||
    /[\x00-\x1f\x7f<>:"\\|?*]|[. ]$/.test(part) || deviceName.test(part) ||
    part.toLowerCase() === 'node_modules' || Buffer.byteLength(part) > 200)) {
    bad('模块包包含不安全的路径或依赖目录。')
  }
  return parts
}

function entryIndex() {
  const names = new Map()
  return (name, folder) => {
    const parts = entryParts(name)
    for (let i = 1; i <= parts.length; i++) {
      const relative = parts.slice(0, i).join('/')
      const key = relative.normalize('NFC').toLowerCase()
      const directory = i < parts.length || folder
      const found = names.get(key)
      if (found && (found.name !== relative || !found.directory || !directory ||
        (i === parts.length && found.explicit))) bad('模块包包含重复或冲突的路径。')
      if (!found) names.set(key, { name: relative, directory, explicit: i === parts.length })
      else if (i === parts.length) found.explicit = true
    }
  }
}

function endOfDirectory(buffer) {
  for (let offset = buffer.length - 22; offset >= Math.max(0, buffer.length - 65557); offset--) {
    if (buffer.readUInt32LE(offset) === 0x06054b50 &&
      offset + 22 + buffer.readUInt16LE(offset + 20) === buffer.length) return offset
  }
  bad()
}

function readZip(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length > MAX_ARCHIVE) bad('模块包超过可安装的大小。')
  const end = endOfDirectory(buffer)
  const count = buffer.readUInt16LE(end + 10)
  const start = buffer.readUInt32LE(end + 16)
  if (count < 1 || count > MAX_ENTRIES || buffer.readUInt32LE(end + 4) !== 0 ||
    buffer.readUInt16LE(end + 8) !== count || start + buffer.readUInt32LE(end + 12) !== end) bad()
  const index = entryIndex()
  const files = new Map(), segments = []
  let total = 0, cursor = start
  for (let i = 0; i < count; i++) {
    if (cursor + 46 > end || buffer.readUInt32LE(cursor) !== 0x02014b50) bad()
    const flags = buffer.readUInt16LE(cursor + 8), method = buffer.readUInt16LE(cursor + 10)
    const crc = buffer.readUInt32LE(cursor + 16), compressed = buffer.readUInt32LE(cursor + 20), size = buffer.readUInt32LE(cursor + 24)
    const nameSize = buffer.readUInt16LE(cursor + 28), attributes = buffer.readUInt32LE(cursor + 38)
    const local = buffer.readUInt32LE(cursor + 42), unixType = (attributes >>> 16) & 0o170000
    const disk = buffer.readUInt16LE(cursor + 34)
    const nameStart = cursor + 46
    cursor = nameStart + nameSize + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32)
    if (!nameSize || cursor > end || disk || (flags & ~(UTF8 | DESCRIPTOR | 6)) ||
      ![0, 8].includes(method) || (attributes & 0x400) || ![0, 0o040000, 0o100000].includes(unixType)) bad()
    const nameBytes = buffer.subarray(nameStart, nameStart + nameSize)
    let raw
    try { raw = decoder.decode(nameBytes) } catch { bad('模块包内文件名不是 UTF-8。') }
    const folder = raw.endsWith('/')
    if ((unixType === 0o040000 && !folder) || (unixType === 0o100000 && folder)) bad()
    const name = folder ? raw.slice(0, -1) : raw
    index(name, folder)
    if (size > MAX_FILE || (total += size) > MAX_TOTAL || (folder && size) || (method === 0 && compressed !== size)) {
      bad('模块包展开后超过大小限制，或条目长度不正确。')
    }
    if (local + 30 > start || buffer.readUInt32LE(local) !== 0x04034b50 ||
      buffer.readUInt16LE(local + 6) !== flags || buffer.readUInt16LE(local + 8) !== method ||
      buffer.readUInt16LE(local + 26) !== nameSize ||
      !buffer.subarray(local + 30, local + 30 + nameSize).equals(nameBytes)) bad()
    const contentStart = local + 30 + nameSize + buffer.readUInt16LE(local + 28)
    const contentEnd = contentStart + compressed
    let segmentEnd = contentEnd
    if (contentEnd > start) bad()
    if (flags & DESCRIPTOR) {
      const hasSignature = segmentEnd + 16 <= start && buffer.readUInt32LE(segmentEnd) === 0x08074b50
      if (hasSignature) segmentEnd += 4
      if (segmentEnd + 12 > start || buffer.readUInt32LE(segmentEnd) !== crc ||
        buffer.readUInt32LE(segmentEnd + 4) !== compressed || buffer.readUInt32LE(segmentEnd + 8) !== size) bad()
      segmentEnd += 12
    } else if (buffer.readUInt32LE(local + 14) !== crc ||
      buffer.readUInt32LE(local + 18) !== compressed || buffer.readUInt32LE(local + 22) !== size) bad()
    segments.push([local, segmentEnd])
    const bytes = buffer.subarray(contentStart, contentEnd)
    let output
    try { output = method === 0 ? Buffer.from(bytes) : inflateRawSync(bytes, { maxOutputLength: size || 1 }) }
    catch { bad('模块包压缩数据损坏。') }
    if (output.length !== size || crc32(output) !== crc) bad('模块包里的文件校验失败。')
    if (!folder) files.set(name, output)
  }
  if (cursor !== end) bad()
  segments.sort((a, b) => a[0] - b[0])
  let covered = 0
  for (const [from, to] of segments) {
    if (from !== covered) bad()
    covered = to
  }
  if (covered !== start) bad()
  return files
}

function makeZip(files) {
  const index = entryIndex(), entries = [], directories = []
  if (files.size > MAX_ENTRIES || !files.size) bad('模块包文件数量不符合要求。')
  let offset = 0, total = 0
  for (const [relative, bytes] of files) {
    index(relative, false)
    if (bytes.length > MAX_FILE || (total += bytes.length) > MAX_TOTAL) bad('模块包文件超过大小限制。')
    const name = Buffer.from(relative)
    const compressed = deflateRawSync(bytes)
    const useDeflate = compressed.length < bytes.length
    const content = useDeflate ? compressed : bytes
    const method = useDeflate ? 8 : 0, checksum = crc32(bytes)
    const header = Buffer.alloc(30), central = Buffer.alloc(46)
    header.writeUInt32LE(0x04034b50)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(UTF8, 6)
    header.writeUInt16LE(method, 8)
    header.writeUInt16LE(0x21, 12)
    header.writeUInt32LE(checksum, 14)
    header.writeUInt32LE(content.length, 18)
    header.writeUInt32LE(bytes.length, 22)
    header.writeUInt16LE(name.length, 26)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(20, 4)
    header.copy(central, 6, 4, 28)
    central.writeUInt32LE(offset, 42)
    entries.push(header, name, content)
    directories.push(central, name)
    offset += header.length + name.length + content.length
  }
  const directory = Buffer.concat(directories), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(files.size, 8)
  end.writeUInt16LE(files.size, 10)
  end.writeUInt32LE(directory.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...entries, directory, end])
}

module.exports = { MAX_FILE, MAX_TOTAL, MAX_ARCHIVE, MAX_ENTRIES, entryParts, entryIndex, readZip, makeZip }
