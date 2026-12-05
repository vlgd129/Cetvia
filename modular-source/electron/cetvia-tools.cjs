const fs = require('node:fs')
const path = require('node:path')
const { randomBytes, createHmac, timingSafeEqual } = require('node:crypto')
const { createNodeChild } = require('./cetvia-node-child.cjs')
const { atomicWrite, safeRead } = require('./cetvia-distribution-setup.cjs')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')

const permissionLabels = {
  'fs:read': '读取文件', 'fs:write': '写入文件', 'fs:delete': '删除文件',
  'proc:list': '列出进程', 'proc:kill': '结束进程',
  'net:public': '连接互联网', 'net:local': '连接本机服务',
  'ui:open': '打开窗口', 'ui:notify': '显示通知',
}
const idPattern = /^(?:ext:)?[a-z0-9][a-z0-9._-]{0,95}$/i
const defaultOrigin = 'http://127.0.0.1:3342'

function createModuleClient({ toolsDir, dataDir, nodePath, openPath, confirm, selectModule, confirmReplace, openStarmap, quietMarker, fetchImpl = fetch, defaultMode = 'bundled', port = 3342 }) {
  let startup
  let child
  let boundPort = port
  let generation = 0
  let closed = false
  const gatewayFile = path.join(toolsDir, 'gateway.cjs')
  const settingsFile = path.join(dataDir, 'settings.json')
  function loopback(value) {
    const match = typeof value === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(value)
    if (!match || Number(match[1]) > 65535) throw Error('请输入 127.0.0.1 上的 HTTP 端口地址。')
    return 'http://127.0.0.1:' + Number(match[1])
  }
  function stored() {
    try { return safeRead(settingsFile) }
    catch (e) { if (e.code === 'ENOENT') return {}; throw Error('能力服务设置文件无法读取。') }
  }
  function settings() {
    const value = stored()
    const mode = value.toolsMode ?? defaultMode
    if (!['bundled', 'external'].includes(mode)) throw Error('能力服务模式设置无效。')
    const externalGateway = loopback(value.externalGateway || defaultOrigin)
    const origin = mode === 'bundled' ? 'http://127.0.0.1:' + boundPort : externalGateway
    return { mode, origin, externalGateway }
  }
  function credentials() {
    return require(path.join(toolsDir, 'catalog.cjs')).readOrCreateCredentials(dataDir)
  }
  async function health(target = settings(), creds = credentials()) {
    const challenge = randomBytes(16).toString('hex')
    let value
    try {
      const res = await fetchImpl(target.origin + '/healthz', { redirect: 'error', signal: AbortSignal.timeout(1800),
        headers: { 'x-cetvia-challenge': challenge } })
      if (!res.ok) throw Error()
      value = await res.json()
    } catch { throw Error('能力服务未启动或无法连接。') }
    const expected = createHmac('sha256', creds.adminToken).update('cetvia-health:' + challenge).digest('hex')
    if (value?.ok !== true || value.mode !== target.mode || !Number.isSafeInteger(value.tools) ||
        !/^[a-f0-9]{64}$/.test(value.proof) || !timingSafeEqual(Buffer.from(value.proof), Buffer.from(expected))) {
      throw Error('本机端口的服务身份或运行模式不匹配。')
    }
    return { ok: true, mode: value.mode, tools: value.tools }
  }
  async function request(route, { method = 'GET', body, admin = false, timeout = 5000 } = {}) {
    const target = settings()
    const { origin } = target
    const { token, adminToken } = credentials()
    await health(target, { adminToken })
    const headers = { 'x-gateway-token': token }
    if (admin) headers['x-gateway-admin-token'] = adminToken
    if (body !== undefined) headers['content-type'] = 'application/json'
    let response
    try {
      response = await fetchImpl(origin + route, { method, headers, redirect: 'error', signal: AbortSignal.timeout(timeout),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}) })
    } catch (error) {
      throw Error(error.name === 'TimeoutError' ? '能力服务未及时响应。' : '能力服务未启动或无法连接。')
    }
    let value
    try { value = await response.json() } catch { throw Error('本机端口未返回模块网关数据。') }
    if (!response.ok || value?.ok === false) {
      if (response.status === 404 && /^\/tools\/(lifecycle|install|trash\/restore)/.test(route)) {
        throw Error('当前能力网关版本不支持安装与卸载，请更新网关。')
      }
      if (response.status === 404 && route === '/tools/create') throw Error('当前能力网关版本不支持创建功能，请更新网关。')
      throw Error(String(value?.error?.message || '能力服务请求失败。').slice(0, 300))
    }
    return Object.hasOwn(value || {}, 'data') ? value.data : value
  }
  async function stopOwned() {
    const active = child
    if (!active || active.exitCode !== null || active.signalCode) return true
    return new Promise(resolve => {
      const deadline = setTimeout(() => active.kill(), 1800)
      const timeout = setTimeout(() => finish(false), 4000)
      function finish(ok) {
        clearTimeout(deadline)
        clearTimeout(timeout)
        active.off('close', onClose)
        resolve(ok)
      }
      function onClose() { finish(true) }
      active.once('close', onClose)
      if (active.connected) active.send({ type: 'close' }, () => {})
    })
  }
  async function launch() {
    if (closed) throw Error('应用正在退出。')
    const initial = generation
    const target = settings()
    if (target.mode === 'external') return health(target)
    if (boundPort) {
      try { return await health(target) } catch (e) { if (child) throw e }
    }
    if (closed || generation !== initial) throw Error('能力服务设置已改变。')
    const active = createNodeChild(gatewayFile, ['--mode', 'bundled', '--data-dir', dataDir, '--port', String(port)], {
      execPath: nodePath, cwd: toolsDir, stdio: ['ignore','ignore','ignore','ipc'],
      env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', ...(quietMarker && { CETVIA_FULLSCREEN_QUIET_MARKER: quietMarker }) },
    })
    child = active
    active.once('close', () => { if (child === active) { child = undefined; boundPort = port } })
    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(failed, 7000)
        function finished() { clearTimeout(timer); active.off('message', ready); active.off('close', failed); active.off('error', failed) }
        function failed() { finished(); reject(Error('能力服务启动失败，请检查网关文件和监听端口。')) }
        function ready(msg) {
          if (msg?.type !== 'ready' || !Number.isInteger(msg.port) || msg.port < 1 || msg.port > 65535) return
          boundPort = msg.port
          finished()
          resolve()
        }
        active.once('error', failed)
        active.once('close', failed)
        active.on('message', ready)
      })
      return await health()
    } catch (error) { await stopOwned(); throw error }
  }
  function start() {
    if (!startup) startup = launch().finally(() => { startup = undefined })
    return startup
  }
  async function close() { closed = true; generation++; return stopOwned() }
  async function registry() {
    const result = await request('/tools')
    if (result?.apiVersion !== 1 || !Array.isArray(result.modules)) throw Error('能力服务注册表格式不兼容。')
    return { ...result, mode: settings().mode }
  }
  async function perform(operation, input = {}, stillActive = () => true) {
    if (operation === 'settings') { const { mode, externalGateway } = settings(); return { toolsMode: mode, externalGateway } }
    if (operation === 'mode') {
      if (!['bundled', 'external'].includes(input?.toolsMode)) throw Error('能力服务模式无效。')
      const origin = loopback(input.externalGateway || defaultOrigin)
      const revision = ++generation
      await stopOwned()
      await startup?.catch(() => {})
      if (!stillActive() || revision !== generation || closed) throw Error('操作已取消。')
      atomicWrite(settingsFile, { ...stored(), toolsMode: input.toolsMode, externalGateway: origin })
      await start()
      return registry()
    }
    if (operation === 'registry') { await startup?.catch(() => {}); return registry() }
    if (operation === 'start') { await start(); return registry() }
    if (operation === 'rescan') { await request('/tools/rescan', { method: 'POST', body: {} }); return registry() }
    if (operation === 'lifecycle') return request('/tools/lifecycle', { admin: true })
    if (operation === 'create') {
      if (!stillActive()) return false
      return request('/tools/create', { method: 'POST', body: input, admin: true })
    }
    if (operation === 'install') {
      if (!['file', 'directory'].includes(input.source)) throw Error('请选择模块包或模块目录。')
      const filename = await selectModule(input.source)
      if (!filename || !stillActive()) return false
      const selection = input.source === 'file' ? { file: filename } : { dir: filename }
      const preview = await request('/tools/install/preview', { method: 'POST', admin: true, body: selection })
      if (!stillActive() || (preview.replaced && !await confirmReplace(preview)) || !stillActive()) return false
      const result = await request('/tools/install', { method: 'POST', admin: true, body: {
        ...selection, sha256: preview.sha256, ...(preview.replaced ? { expectedFingerprint: preview.existingFingerprint } : {}),
      } })
      const module = result.module
      if (stillActive() && module && !module.authorized) {
        const labels = module.permissions.map(key => permissionLabels[key] || key)
        const forWhale = module.permissions.length === 0 && !module.config?.some(field => field.secret) && module.actions?.length
        const detail = labels.length ? labels.join('、') : forWhale
          ? '此模块在本机沙箱运行。授权并完成必填配置后，伙伴可以立即使用。'
          : '允许在功能页执行此模块声明的动作。'
        try {
          if (await confirm({ module, detail }) && stillActive()) {
            await request('/tools/' + encodeURIComponent(module.id) + '/permissions', { method: 'POST', admin: true,
              body: { fingerprint: module.fingerprint, permissions: module.permissions } })
            result.module = { ...module, authorized: true }
          }
        } catch (error) { result.authorizationError = error.message }
      }
      return result
    }
    if (operation === 'restore') {
      if (typeof input.trashId !== 'string' || input.trashId.length > 128 || !stillActive()) throw Error('回收站条目无效。')
      return request('/tools/trash/restore', { method: 'POST', body: { trashId: input.trashId }, admin: true })
    }
    if (operation === 'directory') {
      const message = await openPath(createOwnDirectory(path.join(dataDir, 'modules')))
      if (message) throw Error('无法打开用户模块目录。')
      return true
    }
    if (!input || typeof input.id !== 'string' || !idPattern.test(input.id)) throw Error('无效模块标识。')
    const module = (await registry()).modules.find(item => item.id === input.id)
    if (!module) throw Error('模块已移除，请重新扫描。')
    const base = '/tools/' + encodeURIComponent(module.id) + '/'
    if (operation === 'detail') {
      const config = module.config?.length ? await request(base + 'config', { admin: true }) : {}
      return { module, values: config.values || {}, secretConfigured: config.secrets || {} }
    }
    if (operation === 'log') return (await request(base + 'log')).text
    if (input.fingerprint !== module.fingerprint || !stillActive()) throw Error('模块已改变，请重新打开。')
    if (operation === 'enable' || operation === 'uninstall') return request(base + operation, {
      method: 'POST', admin: true, body: { fingerprint: module.fingerprint,
        ...(operation === 'enable' ? { enabled: input.enabled } : { purgeConfig: input.purgeConfig === true }) },
    })
    if (module.apiVersion !== 1) throw Error('模块接口版本不兼容，请更新模块。')
    if (operation === 'grant' || operation === 'revoke') {
      const revoke = operation === 'revoke'
      const labels = (module.permissions || []).map(key => permissionLabels[key] || key)
      const detail = revoke ? '该模块将失去已有授权。' : labels.length ? labels.join('、') : '允许执行该模块声明的动作。'
      if (!await confirm({ module, revoke, detail }) || !stillActive()) return false
      return request(base + 'permissions', { method: 'POST', admin: true,
        body: { fingerprint: module.fingerprint, ...(revoke ? { revoke: true } : { permissions: module.permissions || [] }) } })
    }
    if (operation === 'config') return request(base + 'config', { method: 'POST', admin: true,
      body: { values: input.values, fingerprint: input.fingerprint } })
    if ((operation === 'page' || operation === 'invoke') && module.status === 'disabled') {
      throw Error('「' + module.name + '」已停用，请在功能页启用。')
    }
    if (operation === 'page') {
      const { html } = await request(base + 'page')
      if (module.id === 'starmap' && module.source === 'builtin' && module.authorized && stillActive()) {
        const map = await openStarmap()
        if (!map?.ok) throw Error(map?.message || '本机记忆星图未能启动。')
        const url = new URL(map.url)
        if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port ||
            url.pathname !== '/starmap/galaxy' || url.username || url.password || url.search || url.hash) {
          throw Error('本机记忆星图返回了无效地址。')
        }
        return { url: url.href }
      }
      return html
    }
    if (operation === 'invoke' && typeof input.action === 'string' &&
        !['permissions', 'config', 'page', 'log', 'rescan'].includes(input.action) &&
        module.actions?.some(action => action.name === input.action)) {
      return request(base + encodeURIComponent(input.action), { method: 'POST', body: input.args || {}, timeout: 305000 })
    }
    throw Error('该模块未声明此操作。')
  }
  return { start, health, perform, settings, close }
}

module.exports = { createModuleClient }
