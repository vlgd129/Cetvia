'use strict'
const fs = require('node:fs')
const path = require('node:path')
const dns = require('node:dns/promises')
const https = require('node:https')
const net = require('node:net')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { randomUUID } = require('node:crypto')
const { plain, dir, read, write, deviceName, error } = require('./catalog.cjs')
const exec = promisify((file, args, options, callback) => execFile(file, args, options, callback))
const windows = process.platform === 'win32'
const system = windows ? path.join(process.env.SystemRoot || 'C:\\Windows', 'System32') : ''
const desktopHelper = path.join(__dirname, 'windows-desktop.exe')

// Public HTTPS only. Pin resolution through the socket lookup, and don't
// follow redirects. Local and non-routable ranges are kept out of this grant.
function publicV4(ip) {
  if (net.isIP(ip) !== 4) return false
  const [a, b, c] = ip.split('.').map(Number)
  return a > 0 && a < 224 && ![10, 127].includes(a) &&
    !(a === 100 && b >= 64 && b <= 127) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b <= 31) && !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || b === 51 && c === 100)) && !(a === 203 && b === 0 && c === 113)
}
async function publicURL(raw) {
  const url = new URL(raw)
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || url.href.length > 2048) throw Error('仅支持公共 HTTPS 地址。')
  const addresses = await dns.resolve4(url.hostname).catch(() => net.isIP(url.hostname) === 4 ? [url.hostname] : [])
  if (!addresses.length || !addresses.every(publicV4)) throw Error('该地址不是公共 IPv4 服务。')
  return { url, address: addresses[0] }
}
async function getPublic(raw, signal) {
  const { url, address } = await publicURL(raw)
  return new Promise((resolve, reject) => {
    const req = https.get(url, { signal, agent: false, lookup: (_host, options, cb) => options.all ? cb(null, [{ address, family: 4 }]) : cb(null, address, 4) }, res => {
      const chunks = []
      let size = 0
      res.on('error', reject)
      res.on('data', chunk => {
        size += chunk.length
        if (size > 96 * 1024) return req.destroy(Error('响应内容过大。'))
        chunks.push(chunk)
      })
      res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
  })
}
function storeFile(folder, name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,58}\.(txt|json|md)$/.test(name) || deviceName.test(name)) throw Error('请使用模块目录内的文本文件名。')
  return path.join(dir(folder), name)
}
async function capability({ item, op, payload, granted, dataDir, signal, running }) {
  if (!plain(payload) || typeof op !== 'string') throw Error('无效的能力请求。')
  const m = item.manifest
  const storage = path.join(dataDir, 'module-data', item.source + '-' + m.id)
  signal.throwIfAborted()
  if (op === 'screenshot' && item.source === 'builtin' && m.id === 'screenshot' && windows) {
    const output = path.join(dir(storage), randomUUID() + '.png')
    try {
      await exec(desktopHelper, ['capture', output], { windowsHide: true, signal, maxBuffer: 8192 })
      signal.throwIfAborted()
      const captured = fs.statSync(output, { throwIfNoEntry: false })
      if (!captured?.isFile() || captured.size === 0) throw Error('截屏文件为空。')
      return { path: output }
    } catch (cause) {
      try { fs.unlinkSync(output) } catch { /* Capture may fail before creating a file. */ }
      signal.throwIfAborted()
      const detail = cause.code === 'ENOENT' ? '截屏组件缺失，请更新 Cetvia。' : '请在已解锁的 Windows 桌面中重试。'
      throw Error('截屏失败。' + detail, { cause })
    }
  }
  if (!m.permissions.includes(op) || !granted.includes(op)) throw error('forbidden', '模块未声明或未获此项权限。', 403)
  switch (op) {
    case 'fs:read': {
      const target = storeFile(storage, payload.name)
      try { return { text: read(target, 96 * 1024, { stripBom: false }) } } catch (e) { if (e.code === 'ENOENT') return { text: '' }; throw e }
    }
    case 'fs:write': {
      const target = storeFile(storage, payload.name)
      if (typeof payload.text !== 'string' || Buffer.byteLength(payload.text) > 96 * 1024) throw Error('文件超过 96 KB。')
      if (!fs.existsSync(target) && fs.readdirSync(storage).length >= 100) throw Error('模块文件数已达到 100。')
      write(target, payload.text)
      return { saved: true }
    }
    case 'fs:delete': {
      const target = storeFile(storage, payload.name)
      if (fs.existsSync(target)) { read(target, 96 * 1024); fs.unlinkSync(target) }
      return { deleted: true }
    }
    case 'net:public': return getPublic(payload.url, signal)
    case 'net:local': {
      if (payload.url !== 'http://127.0.0.1:3336/healthz') throw Error('可读取星图服务的本机健康状态。')
      const reply = await fetch(payload.url, { signal, redirect: 'error' })
      await reply.body?.cancel()
      return { status: reply.status, ok: reply.ok }
    }
    case 'proc:list': return [...running].map(([callId, job]) => ({ callId, module: job.id }))
    case 'proc:kill': {
      const job = running.get(payload.callId)
      if (!job || job.id !== m.id || job.source !== item.source) throw Error('只能停止本模块正在执行的调用。')
      job.cancel(); return { stopped: true }
    }
    case 'ui:open': {
      if (!windows) throw Error('此能力需要 Windows 桌面。')
      const { url } = await publicURL(payload.url)
      await exec(path.join(path.dirname(system), 'explorer.exe'), [url.href], { signal, windowsHide: true }).catch(e => { if (e.code !== 1) throw e })
      return { opened: true }
    }
    case 'ui:notify': {
      if (!windows || typeof payload.text !== 'string' || !payload.text.trim() || payload.text.length > 300) throw Error('请提供 1 至 300 字的 Windows 通知内容。')
      if (process.env.CETVIA_FULLSCREEN_QUIET_MARKER && fs.existsSync(process.env.CETVIA_FULLSCREEN_QUIET_MARKER)) {
        return { shown: false, reason: '全屏安静模式已暂时关闭桌面通知。' }
      }
      try {
        await exec(desktopHelper, ['notify'], {
          signal, windowsHide: true, env: { SystemRoot: process.env.SystemRoot, CETVIA_NOTIFICATION: payload.text, CETVIA_MODULE_NAME: m.name }, maxBuffer: 8192,
        })
      } catch (cause) {
        signal.throwIfAborted()
        const detail = cause.code === 'ENOENT' ? '通知组件缺失，请更新 Cetvia。' : '请在当前 Windows 会话中重试。'
        throw Error('发送桌面通知失败。' + detail, { cause })
      }
      return { shown: true }
    }
    default: throw Error('未知模块能力。')
  }
}
module.exports = { capability }
