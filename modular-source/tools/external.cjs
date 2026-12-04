'use strict'
const { read, parseManifest, digest, error } = require('./catalog.cjs')

function externalClient(raw, file, ownPort) {
  if (!raw) return null
  const origin = new URL(raw)
  if (origin.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(origin.hostname) || origin.username || origin.password || origin.pathname !== '/' || origin.search || origin.hash || Number(origin.port || 80) === ownPort) {
    throw Error('外部模块源必须是另一个本机回环 HTTP 端口。')
  }
  let creds = { token: '' }
  if (file) {
    const supplied = read(file, 4096).trim()
    creds = supplied.startsWith('{') ? JSON.parse(supplied) : { token: supplied }
  }
  async function request(route, method = 'GET', body, signal, admin = false) {
    const headers = { 'content-type': 'application/json' }
    if (creds.token) headers['x-gateway-token'] = creds.token
    if (admin && creds.adminToken) headers['x-gateway-admin-token'] = creds.adminToken
    const response = await fetch(new URL(route, origin), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: signal || AbortSignal.timeout(4000), redirect: 'error' })
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      if ((size += chunk.length) > 1024 * 1024) throw Error('外部网关返回超过大小限制。')
      chunks.push(chunk)
    }
    const result = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!response.ok || result.ok === false) throw error(result.error?.code || 'external_error', String(result.error?.message ?? '外部服务调用失败。').slice(0, 300), response.ok ? 502 : response.status)
    return Object.hasOwn(result, 'data') ? result.data : result
  }
  async function list() {
    const catalog = await request('/tools')
    if (!Array.isArray(catalog.modules) || catalog.modules.length > 512) throw Error('外部注册表格式无效。')
    return catalog.modules.filter(c => c.source !== 'external').map(card => {
      const manifest = parseManifest({ ...card, ui: card.ui ? 'page.html' : null }, card.id)
      const remoteId = manifest.id
      manifest.id = 'ext:' + remoteId
      const status = ['ok', 'unconfigured', 'missing_deps', 'error', 'disabled'].includes(card.status) ? card.status : 'error'
      return { manifest, remoteId, remoteFingerprint: card.fingerprint, source: 'external', fingerprint: digest(origin.origin, manifest, card.fingerprint ?? ''),
        remoteConfigured: card.configured !== false, remoteStatus: status, remoteDetail: card.statusDetail || null,
        problem: manifest.apiVersion === 1 ? null : '待更新：外部模块 API 版本不兼容。', broken: 'error' }
    })
  }
  return { request, list }
}
module.exports = { externalClient }
