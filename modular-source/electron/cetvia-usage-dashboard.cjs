const fs = require('node:fs')
const path = require('node:path')

const MAX_BYTES = 1024 * 1024
const text = (value, size = 90) => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, size) : ''
const number = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null
const originOf = value => {
  const match = typeof value === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(value)
  return match && Number(match[1]) <= 65535 ? 'http://127.0.0.1:' + Number(match[1]) : null
}
const safeWallet = value => value && ['CNY', 'USD'].includes(value.currency) &&
  typeof value.balance === 'string' && value.balance.length <= 80 &&
  /^-?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d{1,3})?$/i.test(value.balance) && Number.isFinite(Number(value.balance))
  ? { currency: value.currency, balance: value.balance } : null

function bucketsOf(row = {}) {
  const b = row.buckets ?? row
  return { cacheMiss: count(b.cacheMiss), cacheHit: count(b.cacheHit), cacheWrite: count(b.cacheWrite), output: count(b.output) }
}
function totalOf(row = {}) {
  const buckets=bucketsOf(row)
  const input=[buckets.cacheMiss,buckets.cacheHit,buckets.cacheWrite].every(v=>v!==null)
    ? buckets.cacheMiss+buckets.cacheHit+buckets.cacheWrite : null
  return { tokens: count(row.totalTokens ?? row.tokens) ?? (input!==null&&buckets.output!==null?count(input+buckets.output):null), input: count(row.inputTokens)??input, ...buckets,
    cost: number(row.cost), turns: count(row.turns), steps: count(row.steps) }
}
function normalizeSummary(body) {
  if (body?.ok !== true || !body.totals || count(body.totals.totalTokens) === null) throw Error('INVALID')
  return { generatedAt: count(body.generatedAt), currency: ['CNY', 'USD'].includes(body.currency) ? body.currency : null,
    totals: totalOf(body.totals), estimated: body.totals.estimated === true,
    conversations: Array.isArray(body.conversations) ? body.conversations.slice(0, 100).map(row => ({
      key: text(row.key), models: Array.isArray(row.models) ? row.models.slice(0, 8).map(v => text(v, 60)) : [],
      ...totalOf(row),
    })) : [] }
}
function normalizeSeries(body) {
  if (body?.ok !== true || !Array.isArray(body.buckets)) throw Error('INVALID')
  return { from: count(body.from), to: count(body.to), bucketMs: count(body.bucketMs),
    totals: totalOf(body.totals), offChartTokens: count(body.offChartTokens),
    buckets: body.buckets.slice(0, 120).map(row => ({ at: count(row.t), ...totalOf(row) })) }
}
function normalizeRecent(body) {
  if (body?.ok !== true || !Array.isArray(body.entries)) throw Error('INVALID')
  return body.entries.slice(0, 30).map(row => ({ at: count(row.time), key: text(row.key), model: text(row.model, 60),
    turn: count(row.turn), step: count(row.step), retry: count(row.retry), ...totalOf(row) }))
}
function normalizeBalance(body) {
  const value = body?.balance ?? body
  if (value?.status !== 'ready') return { status: value === null || value?.status === 'signed-out' ? 'signed-out' : 'unavailable',
    wallets: [], bonusWallets: [], message: value?.status === 'signed-out' ? 'DSH 账号尚未登录。' : 'DSH 暂未返回真实余额，请稍后刷新。' }
  const wallets = Array.isArray(value.value) ? value.value.map(safeWallet) : null
  const bonusWallets = Array.isArray(value.bonusWallets) ? value.bonusWallets.map(safeWallet) : null
  if (!wallets || !bonusWallets || wallets.length > 20 || bonusWallets.length > 20 ||
      wallets.some(v => !v) || bonusWallets.some(v => !v)) throw Error('INVALID')
  return { status: 'ready', wallets, bonusWallets, message: '' }
}

function createUsageDashboard({ getAccess, getDshBalance, local, fetchImpl = fetch, now = Date.now } = {}) {
  if (typeof getAccess !== 'function' || typeof local !== 'string' || !path.isAbsolute(local)) throw TypeError('Invalid dashboard configuration')
  let identity = ''; let epoch = 0
  const cached = new Map(); const pending = new Map()
  async function access() {
    const access = await getAccess()
    const origin = originOf(access?.origin)
    const token = typeof access?.token === 'string' && /^[\x21-\x7e]{16,512}$/.test(access.token) ? access.token : ''
    const next = origin && token ? origin + '\n' + token : 'local'
    if (next !== identity) { identity = next; epoch++; cached.clear(); pending.clear() }
    return { origin, token, generation: epoch }
  }
  async function json(access, route) {
    const response = await fetchImpl(access.origin + route, { method: 'GET',
      headers: { 'x-console-token': access.token, accept: 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(10000) })
    if (!response.ok || Number(response.headers.get('content-length')) > MAX_BYTES) {
      void response.body?.cancel().catch(() => {})
      if (!response.ok) throw Object.assign(Error('HTTP'), { status: response.status })
      throw Error('OVERSIZED')
    }
    const reader = response.body?.getReader()
    if (!reader) throw Error('INVALID')
    const chunks = []; let bytes = 0
    try {
      for (;;) { const { done, value } = await reader.read(); if (done) break
        bytes += value.byteLength
        if (bytes > MAX_BYTES) throw Error('OVERSIZED')
        chunks.push(Buffer.from(value))
      }
    } finally {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  }
  const failure = error => error?.message === 'DSH_LOGIN_EXPIRED' ? 'DSH 账号登录已失效，请在原 DSH 中重新登录。' :
    error?.message === 'DSH_BALANCE_FAILED' ? 'DSH 账号余额暂时查询失败，请检查网络后稍候刷新。' :
    error?.message === 'DSH_ACCESS_UNAVAILABLE' ? '当前 DSH 的登录信息不可读取，请检查账号登录与连接配置。' :
    error?.status === 401 || error?.status === 403 ? '桥接访问令牌已失效，请重新连接本机桥接。' :
    error?.status === 404 ? '当前桥接尚未提供此统计接口，请升级桥接。' : '无法读取本机桥接，请检查桥接是否运行或稍后刷新。'
  async function request(kind, ttl, loader) {
    const a = await access(); const key = kind + ':' + a.generation
    const previous = cached.get(key)
    if (previous && now() - previous.at < ttl) return previous.value
    if (pending.has(key)) return pending.get(key)
    const task = Promise.resolve().then(() => loader(a)).then(value => {
      if (epoch !== a.generation) return { ok: false, message: '连接已切换，请刷新。' }
      cached.set(key, { at: now(), value }); return value
    }).catch(error => {
      if (epoch !== a.generation) return { ok: false, message: '连接已切换，请刷新。' }
      const previousValue = previous?.value
      const stale = previousValue?.ok === true || previousValue?.stale === true
      const value = { ...previousValue, ok: false, stale, message: failure(error) }
      cached.set(key, { at: now(), value }); return value
    }).finally(() => pending.delete(key))
    pending.set(key, task); return task
  }
  function readLocal(hours) {
    const file = path.join(local, 'cetvia-usage.db')
    try {
      const stat = fs.lstatSync(file)
      if (!stat.isFile() || stat.nlink !== 1 || path.relative(file, fs.realpathSync.native(file))) throw Error('PATH')
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
      return { ok: true, source: 'local', updatedAt: now(), empty: true, currency: null, totals: null,
        series: null, recent: [], conversations: [], message: '本实例尚无实测用量。连接现有桥接后可查看伙伴全部通道的用量。' }
    }
    const { DatabaseSync } = require('node:sqlite')
    const db = new DatabaseSync(file, { readOnly: true, allowExtension: false })
    try {
      if (db.prepare('PRAGMA application_id').get().application_id !== 1129598293) throw Error('DB')
      const sum = db.prepare('SELECT SUM(input) AS input, SUM(output) AS output, COUNT(*) AS steps FROM cetvia_dsh_usage').get()
      const rows = db.prepare('SELECT at,input,output FROM cetvia_dsh_usage ORDER BY at DESC LIMIT 30').all()
      const totals = { tokens: sum.steps ? sum.input + sum.output : 0, input: sum.input ?? 0, output: sum.output ?? 0,
        cacheMiss: null, cacheHit: null, cacheWrite: null, cost: null, steps: sum.steps, turns: null }
      const end = now(), start = end - hours * 3600000, width = Math.ceil(hours * 3600000 / 48)
      const groups = db.prepare('SELECT CAST((at-?)/? AS INTEGER) AS bucket,SUM(input) AS input,SUM(output) AS output,COUNT(*) AS steps FROM cetvia_dsh_usage WHERE at>=? AND at<=? GROUP BY bucket').all(start, width, start, end)
      const buckets = Array.from({ length: 48 }, (_, i) => ({ at: start+i*width, tokens: 0, input: 0, output: 0, cost: null, steps: 0, turns: null, cacheHit: null, cacheMiss: null, cacheWrite: null }))
      for (const row of groups) { const bucket = buckets[Math.min(47,row.bucket)]; if (bucket) Object.assign(bucket, { input: row.input, output: row.output, tokens: row.input+row.output, steps: row.steps }) }
      return { ok: true, source: 'local', updatedAt: end, empty: !sum.steps, currency: null, totals,
        series: { from: start, to: end, bucketMs: width, buckets, totals: { tokens: groups.reduce((s,r)=>s+r.input+r.output,0), cost: null, steps: groups.reduce((s,r)=>s+r.steps,0), turns: null } },
        recent: rows.map(r=>({ at:r.at, tokens:r.input+r.output, input:r.input, output:r.output, model:'', key:'本机桌面聊天', cost:null })), conversations: [],
        message: '仅统计本实例已记账的桌面聊天；未提供缓存明细和计价时不估造费用。' }
    } finally { db.close() }
  }
  async function read(input = {}) {
    const hours = [1,24,168,720].includes(input?.hours) ? input.hours : 24
    return request('usage:'+hours, 2500, async a => {
      if (!a.origin || !a.token) return readLocal(hours)
      const [summary, series, recent] = await Promise.all([
        json(a,'/api/tokens/summary?limit=100').then(normalizeSummary),
        json(a,'/api/tokens/series?hours='+hours+'&buckets=48').then(normalizeSeries),
        json(a,'/api/tokens/recent?limit=30').then(normalizeRecent),
      ])
      return { ok:true, source:'bridge', updatedAt:now(), ...summary, series, recent, empty:false,
        message:'Token 来自 DSH 实测；花费按桥接价目表估算，真实余额单独查询。时间段统计仅含可定位时间的记录。' }
    })
  }
  async function balance() {
    return request('balance', 60000, async a => {
      if (!a.origin || !a.token) {
        if(typeof getDshBalance==='function')return {ok:true,...normalizeBalance(await getDshBalance()),updatedAt:now()}
        return { ok:true, status:'unavailable', wallets:[], bonusWallets:[], updatedAt:now(), message:'请连接当前实例的桥接以查询同一 DSH 账号。' }
      }
      let body
      try { body = await json(a,'/api/tokens/balance') }
      catch (error) {
        if (error?.status !== 404 || typeof getDshBalance !== 'function') throw error
        body = await getDshBalance()
      }
      const balance=normalizeBalance(body)
      if(balance.status==='unavailable')throw Error('DSH_BALANCE_FAILED')
      return { ok:true, ...balance, updatedAt:now() }
    })
  }
  return Object.freeze({ read, balance })
}
module.exports = { createUsageDashboard, normalizeSummary, normalizeSeries, normalizeRecent, normalizeBalance }
