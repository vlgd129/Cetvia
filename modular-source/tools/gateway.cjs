'use strict'
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { createHmac, timingSafeEqual, randomUUID } = require('node:crypto')
const { fork } = require('node:child_process')
const { plain, error, dir, read, write, json, digest, scan, matchesType, readOrCreateCredentials } = require('./catalog.cjs')
const { capability } = require('./capabilities.cjs')
const { externalClient } = require('./external.cjs')
const { loadLifecycle } = require('./lifecycle.cjs')

function secretEqual(left, right) {
  return typeof left === 'string' && typeof right === 'string' && Buffer.byteLength(left) === Buffer.byteLength(right) && timingSafeEqual(Buffer.from(left), Buffer.from(right))
}
function response(res, status, value) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' })
  res.end(JSON.stringify(value))
}
async function body(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    if ((size += chunk.length) > 128 * 1024) throw error('body_too_large', '请求体过大。', 413)
    chunks.push(chunk)
  }
  let data
  try { data = size ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {} } catch { throw error('invalid_json', '请求不是有效 JSON。') }
  if (!plain(data)) throw error('invalid_args', '请提交 JSON 对象。')
  return data
}
function boundedLog(file, message) {
  const max = 200 * 1024
  let existing = Buffer.alloc(0)
  try { existing = Buffer.from(read(file, max)) } catch (e) { if (e.code !== 'ENOENT') throw e }
  const combined = Buffer.concat([existing, Buffer.from(new Date().toISOString() + ' ' + String(message).slice(0, 4096) + '\n')])
  write(file, combined.subarray(Math.max(0, combined.length - max)))
}
function recentAudit(file, count) {
  if (!fs.existsSync(file)) return []
  const st = fs.lstatSync(file)
  if (!st.isFile() || st.nlink !== 1 || path.relative(file, fs.realpathSync.native(file))) throw Error('审计文件无效。')
  const len = Math.min(st.size, count * 2048 + 2048)
  const buf = Buffer.alloc(len)
  const fd = fs.openSync(file, 'r')
  try { fs.readSync(fd, buf, 0, len, st.size - len) } finally { fs.closeSync(fd) }
  const lines = buf.toString('utf8').split('\n')
  const entries = []
  for (let i = lines.length - 1; i >= 0 && entries.length < count; i--) {
    if (!lines[i]) continue
    try {
      const entry = JSON.parse(lines[i])
      if (plain(entry)) entries.push(entry)
    } catch { /* A partial record can remain after an interrupted write. */ }
  }
  return entries
}
function createGateway({ dataDir, mode = 'bundled', port = 3342, builtinDir = path.join(__dirname, 'modules'), upstream, upstreamTokenFile }) {
  if (!['bundled', 'external'].includes(mode)) throw Error('网关模式无效。')
  dataDir = dir(path.resolve(dataDir))
  const state = dir(path.join(dataDir, 'state'))
  const logs = dir(path.join(state, 'logs'))
  const users = dir(path.join(dataDir, 'modules'))
  const grantFile = path.join(dataDir, 'tool-permissions.json')
  const configFile = path.join(state, 'module-config.json')
  const activityFile = path.join(state, 'module-status.json')
  const registryFile = path.join(state, 'registry.json')
  const auditFile = path.join(state, 'audit.jsonl')
  const creds = readOrCreateCredentials(dataDir)
  const sign = (key, value) => createHmac('sha256', key).update(value).digest('hex')
  const modelToken = sign(creds.token, 'cetvia-model-tools-v1')
  const lifecycle = loadLifecycle(state, users)
  const upstreamAPI = mode === 'external' ? externalClient(upstream, upstreamTokenFile, port) : null
  const running = new Map()
  let grants = json(grantFile, {}), settings = json(configFile, {}), activity = json(activityFile, {})
  let entries = new Map(), externalError
  let changes = Promise.resolve()
  const reservedBuiltins = new Set(['notes', 'screenshot', 'starmap'])
  const key = item => item.source + '/' + item.manifest.id
  const logPath = item => path.join(logs, item.source + '-' + item.manifest.id.replace(':', '-') + '.log')
  const disabled = item => item.source === 'external' ? item.remoteStatus === 'disabled' :
    lifecycle.state(item.manifest.id)?.enabled === false
  const canPublish = item => item.source === 'user' && item.manifest.permissions.length === 0 &&
    !item.manifest.config.some(field => field.secret) && item.manifest.actions.length > 0
  function grant(item) {
    const rec = grants[key(item)]
    return rec?.fingerprint === item.fingerprint && Array.isArray(rec.permissions) && item.manifest.permissions.every(p => rec.permissions.includes(p)) ? rec : null
  }
  function config(item) {
    const values = {}, secrets = {}, visible = {}, missing = []
    const record = settings[key(item)] ?? {}
    for (const f of item.manifest.config) {
      // A field once saved as a secret can never become visible via a changed manifest.
      const stored = record[f.key]
      const value = stored?.secret === f.secret ? stored.value : f.default
      const present = value !== undefined && value !== null && value !== ''
      if (f.secret) { secrets[f.key] = present; visible[f.key] = { configured: present } }
      else if (value !== undefined) { values[f.key] = value; visible[f.key] = value }
      if (f.required && !present) missing.push(f.label)
    }
    return { values, secrets, visible, missing }
  }
  function card(item) {
    const { entry: _entry, timeoutMs: _timeout, ...m } = item.manifest
    const prev = activity[key(item)]
    const lastCall = prev?.fingerprint === item.fingerprint ? prev.call : null
    const missing = config(item).missing
    const configured = item.source === 'external' ? item.remoteConfigured : !missing.length
    let status = item.remoteStatus || 'ok', detail = item.remoteDetail || null
    const enabled = !disabled(item)
    if (!enabled) { status = 'disabled'; detail = '已停用，可在功能页重新启用。' }
    else if (item.problem) { status = item.broken; detail = item.problem }
    else if (!configured) { status = 'unconfigured'; detail = detail || '必填项：' + missing.join('、') }
    else if (lastCall?.statusError) { status = 'error'; detail = lastCall.statusError }
    return { ...m, source: item.source, fingerprint: item.fingerprint, status, statusDetail: detail, enabled, disabledAt: lifecycle.state(m.id)?.disabledAt ?? null,
      configured, authorized: Boolean(grant(item)), grantedPermissions: grant(item)?.permissions ?? [],
      lastCall: lastCall ? { ts: lastCall.ts, ok: lastCall.ok, ms: lastCall.ms } : null }
  }
  function registry() {
    return { generatedAt: new Date().toISOString(), apiVersion: 1, modules: Array.from(entries.values(), card), ...(externalError ? { externalError } : {}) }
  }
  function saveRegistry() { write(registryFile, JSON.stringify(registry(), null, 2)) }
  function serializeChange(operation) {
    const next = changes.then(operation)
    changes = next.catch(() => {})
    return next
  }
  function refreshLocal(externals = [...entries.values()].filter(item => item.source === 'external')) {
    const found = new Map()
    for (const item of scan(builtinDir, 'builtin')) {
      reservedBuiltins.add(item.manifest.id)
      found.set(item.manifest.id, item)
    }
    for (const item of scan(users, 'user')) {
      if (!reservedBuiltins.has(item.manifest.id) && !lifecycle.state(item.manifest.id)?.uninstalledAt) {
        found.set(item.manifest.id, item)
      }
    }
    for (const item of externals) found.set(item.manifest.id, item)
    const previous = entries
    entries = found
    for (const job of running.values()) {
      const current = entries.get(job.id)
      if (current?.fingerprint !== job.fingerprint || disabled(current) || !grant(current)) job.cancel()
    }
    const added = [...entries.keys()].filter(id => !previous.has(id))
    const removed = [...previous.keys()].filter(id => !entries.has(id))
    saveRegistry()
    return { added, removed, ...(externalError ? { externalError } : {}) }
  }
  async function rescan() {
    let externals = []
    externalError = null
    if (upstreamAPI) {
      try { externals = await upstreamAPI.list() }
      catch (e) { externalError = '外部模块源无法连接：' + String(e.message).slice(0, 180) }
    }
    return refreshLocal(externals)
  }
  function requireFingerprint(item, request) {
    if (request.fingerprint !== item.fingerprint) throw error('stale_module', '模块已更改，请重新扫描后再次确认。', 409)
  }
  function requireAdmin(req) {
    if (!secretEqual(req.headers['x-gateway-admin-token'], creds.adminToken)) throw error('human_approval_required', '此操作需要在 Cetvia 的模块设置中确认。', 403)
  }
  function requireGrant(item) {
    const g = grant(item)
    if (!g) throw error('permission_denied', '请先在功能页确认并授权此模块。', 403)
    return g
  }
  function requireEnabled(item) {
    if (disabled(item)) throw error('module_disabled', '「' + item.manifest.name + '」已停用，可在 Cetvia 功能页重新启用。', 409)
  }
  function requireItem(id) {
    const item = entries.get(id)
    if (item) return item
    const state = lifecycle.state(id)
    if (state?.uninstalledAt) throw error('module_uninstalled',
      '「' + (state.manifestSnapshot?.name || id) + '」已卸载，可在 Cetvia 功能页回收站恢复。', 409)
    throw error('not_found', '模块不存在。', 404)
  }
  function remote(item, action, method, input, signal, admin) {
    return upstreamAPI.request('/tools/' + encodeURIComponent(item.remoteId) + '/' + encodeURIComponent(action), method, input, signal, admin)
  }
  function storeGrant(item, input) {
    const g = { ...grants }
    if (input.revoke === true) delete g[key(item)]
    else g[key(item)] = { fingerprint: item.fingerprint, permissions: [...item.manifest.permissions], approvedAt: new Date().toISOString() }
    write(grantFile, JSON.stringify(g, null, 2)); grants = g
    if (input.revoke) for (const job of running.values()) { if (job.fingerprint === item.fingerprint) job.cancel() }
    saveRegistry()
  }
  function revokeForRemoval(item, purgeConfig) {
    const priorGrants = grants, priorSettings = settings
    const id = key(item)
    const nextGrants = { ...grants }, nextSettings = { ...settings }
    delete nextGrants[id]
    if (purgeConfig) delete nextSettings[id]
    const hadGrant = Object.hasOwn(priorGrants, id)
    const hadConfig = purgeConfig && Object.hasOwn(priorSettings, id)
    if (hadGrant) write(grantFile, JSON.stringify(nextGrants, null, 2))
    try {
      if (hadConfig) write(configFile, JSON.stringify(nextSettings))
    } catch (e) {
      if (hadGrant) write(grantFile, JSON.stringify(priorGrants, null, 2))
      throw e
    }
    grants = nextGrants
    if (hadConfig) settings = nextSettings
    return () => {
      if (hadGrant) write(grantFile, JSON.stringify(priorGrants, null, 2))
      if (hadConfig) write(configFile, JSON.stringify(priorSettings))
      grants = priorGrants
      settings = priorSettings
    }
  }
  function saveConfig(item, fields) {
    if (!plain(fields)) throw error('invalid_config', '配置内容无效。')
    const record = { ...settings[key(item)] }
    for (const [name, value] of Object.entries(fields)) {
      const f = item.manifest.config.find(field => field.key === name)
      if (!f || !matchesType(value, f.secret || f.type === 'text' ? 'string' : f.type) || (typeof value === 'string' && value.length > 8192)) throw error('invalid_config', '配置项类型或长度无效。')
      record[name] = { value, secret: f.secret }
    }
    const next = { ...settings, [key(item)]: record }
    write(configFile, JSON.stringify(next)); settings = next; saveRegistry()
  }
  function audit(record) {
    if (fs.existsSync(auditFile)) {
      const s = fs.lstatSync(auditFile)
      if (!s.isFile() || s.nlink !== 1 || path.relative(auditFile, fs.realpathSync.native(auditFile))) throw Error('审计文件位置无效。')
    }
    const fd = fs.openSync(auditFile, 'a+', 0o600)
    try {
      const { size } = fs.fstatSync(fd)
      const last = Buffer.alloc(1)
      const needsSeparator = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a
      fs.appendFileSync(fd, (needsSeparator ? '\n' : '') + JSON.stringify(record) + '\n')
    } finally { fs.closeSync(fd) }
  }
  function isolated(item, action, args, signal, deadline) {
    return new Promise((resolve, reject) => {
      const c = fork(path.join(__dirname, 'worker.cjs'), [], { execArgv: ['--max-old-space-size=96'], env: {}, stdio: ['ignore', 'pipe', 'pipe', 'ipc'], windowsHide: true })
      let finished = false
      function stop(err, value) {
        if (finished) return
        finished = true
        signal.removeEventListener('abort', aborted)
        c.kill()
        if (err) reject(err); else resolve(value)
      }
      const aborted = () => stop(signal.reason)
      signal.addEventListener('abort', aborted, { once: true })
      for (const stream of [c.stdout, c.stderr]) stream.on('data', b => { try { boundedLog(logPath(item), b.toString('utf8')) } catch (e) { stop(e) } })
      c.on('error', e => stop(error('module_error', e.message)))
      c.on('exit', (code) => { if (!finished) stop(error('module_error', '模块进程提前退出（' + code + '）。')) })
      c.on('message', async p => {
        if (finished) return
        try {
          if (p.type === 'done') return stop(p.ok ? null : error(p.code, p.message), p.data)
          if (p.type === 'log') return boundedLog(logPath(item), p.text)
          if (p.type !== 'capability') return
          let result
          try {
            if (entries.get(item.manifest.id)?.fingerprint !== item.fingerprint) throw Error('模块已发生变化。')
            requireEnabled(item)
            const granted = requireGrant(item).permissions
            const data = await capability({ item, op: p.op, payload: p.payload, granted, dataDir, signal, running })
            result = { ok: true, data }
          } catch (e) { result = { ok: false, message: String(e.message).slice(0, 300) } }
          if (!finished && c.connected) c.send({ seq: p.seq, result }, e => { if (e && !finished) stop(e) })
        } catch (e) { stop(e) }
      })
      c.send({ source: item.code, action, args, config: config(item).visible, timeoutMs: item.manifest.timeoutMs, deadline }, e => { if (e) stop(e) })
    })
  }
  async function invoke(id, action, args, caller, requestedFingerprint) {
    const start = Date.now(), ts = new Date(start).toISOString(), item = entries.get(id)
    let callError, started = false, timer, controller, callId
    try {
      requireItem(id)
      requireEnabled(item)
      if (caller === 'model') {
        if (!canPublish(item)) throw error('not_model_callable', '可调用的计算模块必须在沙盒内运行且无需权限。', 403)
        requireFingerprint(item, { fingerprint: requestedFingerprint })
      }
      if (item.problem) throw error(item.broken, item.problem, 409)
      requireGrant(item)
      if (!card(item).configured) throw error('unconfigured', '请补齐模块必填配置。', 409)
      const spec = item.manifest.actions.find(a => a.name === action)
      if (!spec) throw error('unknown_action', '未声明此动作。', 404)
      if (Object.keys(args).some(k => !Object.hasOwn(spec.args, k)) || Object.entries(spec.args).some(([k, type]) => !Object.hasOwn(args, k) || !matchesType(args[k], type))) throw error('invalid_args', '参数与模块声明不符。')
      if (running.size >= 8) throw error('busy', '当前已有八次模块调用，请稍后重试。', 429)
      started = true
      callId = randomUUID()
      controller = new AbortController()
      const deadline = Date.now() + item.manifest.timeoutMs
      timer = setTimeout(() => controller.abort(error('timeout', '超时：模块未在限定时间内完成。', 408)), item.manifest.timeoutMs)
      running.set(callId, { id, source: item.source, fingerprint: item.fingerprint, cancel: () => controller.abort(error('cancelled', '此次模块调用已经终止。')) })
      if (item.source === 'external') return await remote(item, action, 'POST', args, controller.signal)
      return await isolated(item, action, args, controller.signal, deadline)
    } catch (e) { callError = controller?.signal.aborted ? controller.signal.reason : e; throw callError }
    finally {
      clearTimeout(timer); running.delete(callId)
      controller?.abort()
      const record = { ts, id, action, argsHash: digest(args), ok: !callError, ms: Date.now() - start, exitCode: started ? (callError ? 1 : 0) : null, caller, ...(callError ? { code: callError.code ?? 'module_error' } : {}) }
      audit(record)
      if (item) {
        if (callError) boundedLog(logPath(item), action + ' · ' + String(callError.message))
        if (entries.get(id)?.fingerprint === item.fingerprint) {
          const prior = activity[key(item)]
          const statusError = started && callError ? (callError.code === 'timeout' ? '超时：' : '') + callError.message : !started && prior?.fingerprint === item.fingerprint ? prior.call?.statusError : null
          const next = { ...activity, [key(item)]: { fingerprint: item.fingerprint, call: { ts, ms: record.ms, ok: record.ok, statusError: statusError?.slice(0, 300) ?? null } } }
          write(activityFile, JSON.stringify(next)); activity = next; saveRegistry()
        }
      }
    }
  }
  function handleModelTool(route, method, req, res) {
    const challenge = req.headers['x-cetvia-challenge']
    if (method === 'GET' && route === '/model/health' && typeof challenge === 'string' && /^[a-f0-9]{32}$/.test(challenge)) {
      return response(res, 200, { ok: true, proof: sign(modelToken, 'cetvia-model-health:' + challenge) })
    }
    if (!secretEqual(req.headers['x-cetvia-model-token'], modelToken)) throw error('unauthorized', '模型工具令牌无效。', 401)
    if (method === 'GET' && route === '/model/tools') {
      const modules = []
      for (const item of entries.values()) {
        if (!canPublish(item) || item.problem || disabled(item) || !grant(item) || config(item).missing.length) continue
        const { id, name, description, actions } = item.manifest
        modules.push({ id, name, description, actions, fingerprint: item.fingerprint })
      }
      return response(res, 200, { ok: true, data: { modules } })
    }
    const match = /^\/model\/tools\/([a-z0-9_-]{1,48})\/([A-Za-z0-9_-]{1,48})$/.exec(route)
    if (!match || method !== 'POST') throw error('not_found', '接口不存在。', 404)
    return body(req).then(async ({ fingerprint, args }) => {
      if (!plain(args)) throw error('invalid_args', '请提交模块参数对象。')
      const data = await invoke(match[1], match[2], args, 'model', fingerprint)
      return response(res, 200, { ok: true, data })
    })
  }
  function auditManagement(id, action) {
    audit({ ts: new Date().toISOString(), id, action, ok: true, ms: 0, exitCode: null, caller: 'admin' })
  }
  function knownModule(id) {
    return entries.get(id) || (reservedBuiltins.has(id) ? { source: 'builtin' } : undefined)
  }
  async function route(req, res) {
    if (req.headers.origin || !/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host ?? '')) throw error('forbidden', '请通过本机 Cetvia 客户端访问。', 403)
    const url = new URL(req.url, 'http://127.0.0.1')
    const method = req.method
    if (url.pathname.startsWith('/model/')) return handleModelTool(url.pathname, method, req, res)
    const challenge = req.headers['x-cetvia-challenge']
    const challengeProbe = method === 'GET' && url.pathname === '/healthz' && typeof challenge === 'string' && /^[a-f0-9]{32}$/.test(challenge)
    if (!challengeProbe && !secretEqual(req.headers['x-gateway-token'], creds.token)) throw error('unauthorized', '网关令牌无效。', 401)
    if (method === 'GET' && url.pathname === '/healthz') {
      const payload = { ok: true, mode, tools: entries.size }
      if (challengeProbe) {
        payload.proof = sign(creds.adminToken, 'cetvia-health:' + challenge)
      }
      return response(res, 200, payload)
    }
    if (method === 'GET' && url.pathname === '/tools') return response(res, 200, registry())
    const done = data => response(res, 200, { ok: true, data })
    if (method === 'GET' && url.pathname === '/audit') return done(recentAudit(auditFile, Math.max(1, Math.min(100, parseInt(url.searchParams.get('limit'), 10) || 20))))
    if (method === 'POST' && url.pathname === '/tools/rescan') return done(await serializeChange(rescan))
    if (method === 'GET' && url.pathname === '/tools/lifecycle') {
      requireAdmin(req)
      return done(lifecycle.summary(entries))
    }
    if (method === 'POST' && ['/tools/create', '/tools/install', '/tools/install/preview', '/tools/trash/restore'].includes(url.pathname)) {
      requireAdmin(req)
      const request = await body(req)
      return done(await serializeChange(() => {
        if (url.pathname === '/tools/trash/restore') {
          const id = lifecycle.restore(request.trashId, knownModule)
          refreshLocal()
          auditManagement(id, 'restore')
          return { id, module: card(requireItem(id)) }
        }
        const creating = url.pathname === '/tools/create'
        const prepared = creating ? lifecycle.create(request, knownModule) : lifecycle.preview(request, knownModule)
        if (url.pathname === '/tools/install/preview') return prepared.info
        const { id, version, permissions, replaced } = prepared.info
        lifecycle.install(prepared, entries.get(id), creating ? {} : request, revokeForRemoval)
        refreshLocal()
        auditManagement(id, creating ? 'create' : 'install')
        return { id, version, permissions, replaced, module: card(requireItem(id)) }
      }))
    }
    const match = /^\/tools\/([^/]{1,160})\/([^/]{1,100})$/.exec(url.pathname)
    if (!match) throw error('not_found', '接口不存在。', 404)
    const id = decodeURIComponent(match[1]), action = decodeURIComponent(match[2])
    if (method === 'POST' && ['enable', 'uninstall'].includes(action)) {
      requireAdmin(req)
      const request = await body(req)
      return done(await serializeChange(() => {
        const item = requireItem(id)
        requireFingerprint(item, request)
        if (action === 'enable') {
          lifecycle.enable(item, request.enabled)
          if (disabled(item)) for (const job of running.values()) if (job.id === id) job.cancel()
          saveRegistry()
          auditManagement(id, request.enabled ? 'enable' : 'disable')
          return { id, module: card(item) }
        }
        const entry = lifecycle.uninstall(item, request, revokeForRemoval)
        refreshLocal()
        auditManagement(id, 'uninstall')
        return { id, trashId: entry.trashId }
      }))
    }
    const item = entries.get(id)
    const adminRoute = ['config', 'permissions'].includes(action)
    if (adminRoute) requireAdmin(req)
    if (method === 'POST' && !adminRoute) return done(await invoke(id, action, await body(req), 'gateway-client'))
    if (!item) throw error('not_found', '模块不存在。', 404)
    if (method === 'POST' && action === 'permissions') {
      const reqBody = await body(req)
      const current = requireItem(id)
      requireFingerprint(current, reqBody)
      if (reqBody.revoke !== true && (!Array.isArray(reqBody.permissions) || reqBody.permissions.length !== current.manifest.permissions.length || !current.manifest.permissions.every(p => reqBody.permissions.includes(p)))) throw error('invalid_permissions', '权限与当前模块声明不符。')
      if (current.source === 'external' && current.remoteFingerprint && reqBody.revoke !== true) {
        await remote(current, action, method, { ...reqBody, fingerprint: current.remoteFingerprint }, undefined, true)
        requireFingerprint(requireItem(id), reqBody)
      }
      storeGrant(current, reqBody); return done(card(current))
    }
    if (action === 'config') {
      if (method === 'POST') {
        const reqBody = await body(req)
        const current = requireItem(id)
        requireFingerprint(current, reqBody)
        if (current.source === 'external') {
          await remote(current, action, method, { ...reqBody, fingerprint: current.remoteFingerprint }, undefined, true)
          await serializeChange(rescan)
        } else saveConfig(current, reqBody.values)
        return done(card(requireItem(id)))
      }
      if (method === 'GET') {
        if (item.source === 'external') return done(await remote(item, action, method, undefined, undefined, true))
        const { values, secrets } = config(item); return done({ values, secrets })
      }
    }
    if (method === 'GET' && action === 'page') {
      requireEnabled(item)
      requireGrant(item)
      if (item.problem || !item.manifest.ui) throw error('unavailable', item.problem || '模块没有独立页面。', 409)
      if (item.source === 'external') return done(await remote(item, action, method))
      return done({ html: item.page })
    }
    if (method === 'GET' && action === 'log') return done({ text: fs.existsSync(logPath(item)) ? read(logPath(item), 200 * 1024) : '' })
    throw error('not_found', '接口不存在。', 404)
  }
  const server = http.createServer({ maxHeaderSize: 8192, requestTimeout: 15000 }, (req, res) => {
    route(req, res).catch(e => response(res, e.status ?? 500, { ok: false, error: { code: e.status ? e.code : 'gateway_error', message: String(e.message).slice(0, 300) } }))
  })
  return {
    async start() {
      await rescan()
      return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, '127.0.0.1', () => {
          server.removeListener('error', reject)
          const boundPort = server.address().port
          resolve(boundPort)
        })
      })
    },
    close() { for (const job of running.values()) job.cancel(); return new Promise(resolve => server.close(resolve)) },
  }
}
module.exports = { createGateway, readOrCreateCredentials }
if (require.main === module) {
  const args = process.argv.slice(2)
  const option = name => { const i = args.indexOf('--' + name); return i < 0 ? undefined : args[i + 1] }
  const gateway = createGateway({ dataDir: option('data-dir') || path.join(process.env.APPDATA || os.homedir(), 'Cetvia'), mode: option('mode') || 'bundled', port: Number(option('port') ?? 3342), upstream: option('upstream'), upstreamTokenFile: option('upstream-token-file') })
  gateway.start().then(port => {
    if (process.send) process.send({ type: 'ready', port })
    console.log('Cetvia tool gateway listening on 127.0.0.1:' + port)
  }).catch(e => { console.error(e.message); process.exit(1) })
  for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => gateway.close().then(() => process.exit(0)))
  if (process.send) {
    process.on('message', msg => { if (msg?.type === 'shutdown' || msg?.type === 'close') gateway.close().then(() => process.exit(0)) })
    process.once('disconnect', () => gateway.close().then(() => process.exit(0)))
  }
}
