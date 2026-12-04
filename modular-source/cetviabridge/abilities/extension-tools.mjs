import fs from 'node:fs/promises'
import path from 'node:path'
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

const identifier = /^[a-z][a-z0-9_-]{0,47}$/
const actionName = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/
const digest = /^[a-f0-9]{64}$/
const origin = 'http://127.0.0.1:3342'

export function createCetviaAbilityClient({
  credentialsFile = process.env.APPDATA && path.join(process.env.APPDATA, 'Cetvia', 'state', 'gateway-credentials.json'),
  base = origin, fetchImpl = fetch,
} = {}) {
  async function request(route, body) {
    if (!credentialsFile) throw Error('请打开 Cetvia，让本机能力服务启动。')
    let record
    try {
      const handle = await fs.open(credentialsFile, 'r')
      try {
        const stat = await handle.stat()
        if (!stat.isFile() || stat.size > 1024) throw Error('invalid credentials')
        const bytes = Buffer.alloc(1025)
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
        if (bytesRead > 1024) throw Error('invalid credentials')
        record = JSON.parse(bytes.toString('utf8', 0, bytesRead))
      } finally { await handle.close() }
      if (typeof record?.token !== 'string' || !digest.test(record.token)) throw Error('invalid credentials')
    } catch { throw Error('请打开 Cetvia，让本机能力服务启动。') }
    const token = createHmac('sha256', record.token).update('cetvia-model-tools-v1').digest('hex')
    const challenge = randomBytes(16).toString('hex')
    const expected = createHmac('sha256', token).update('cetvia-model-health:' + challenge).digest('hex')
    try {
      const response = await fetchImpl(base + '/model/health', {
        redirect: 'error', signal: AbortSignal.timeout(1500), headers: { 'x-cetvia-challenge': challenge },
      })
      const json = await response.json()
      if (!response.ok || json.ok !== true || typeof json.proof !== 'string' || !digest.test(json.proof) ||
          !timingSafeEqual(Buffer.from(expected), Buffer.from(json.proof))) throw Error('invalid proof')
    } catch { throw Error('Cetvia 本机能力服务未启动或版本不匹配。') }
    const headers = { 'x-cetvia-model-token': token }
    if (body !== undefined) headers['content-type'] = 'application/json'
    let response, json
    try {
      response = await fetchImpl(base + route, { headers, redirect: 'error',
        signal: AbortSignal.timeout(body === undefined ? 2500 : 125000),
        ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
      })
      json = await response.json()
    } catch { throw Error('Cetvia 本机能力服务未及时响应。') }
    if (!response.ok || json?.ok !== true) throw Error(String(json?.error?.message || '未能调用 Cetvia 能力。').slice(0, 300))
    return json.data
  }
  return {
    async list() {
      const data = await request('/model/tools')
      if (!Array.isArray(data?.modules)) throw Error('Cetvia 能力清单格式错误。')
      return data.modules
    },
    invoke(id, action, fingerprint, args) {
      if (!identifier.test(id) || !actionName.test(action) || !digest.test(fingerprint)) throw Error('Cetvia 能力标识无效。')
      return request('/model/tools/' + encodeURIComponent(id) + '/' + encodeURIComponent(action), { fingerprint, args })
    },
  }
}

function toolResult(value, isError = false) {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return { content: [{ type: 'text', text: text ?? '能力已运行。' }], ...(isError ? { isError: true } : {}) }
}

export function registerCetviaAbilities(server, z, client = createCetviaAbilityClient()) {
  async function invoke(module, action, args) {
    try { return toolResult(await client.invoke(module.id, action, module.fingerprint, args)) }
    catch (error) { return toolResult(error.message, true) }
  }
  // The stable tools also support DSH clients that retain their initial list of tools.
  server.registerTool('cetvia_list_abilities', {
    description: '查看主人在 Cetvia 功能页安装、授权且当前可用的本机能力，以及能力的动作和参数。',
  }, async () => {
    try {
      const modules = await client.list()
      return toolResult(modules.map(({ id, name, description, actions }) => ({ id, name, description, actions })))
    } catch (error) { return toolResult(error.message, true) }
  })
  server.registerTool('cetvia_use_ability', {
    description: '使用 Cetvia 功能页里已安装的本机能力。先通过 cetvia_list_abilities 取得能力 ID、动作名和参数。',
    inputSchema: {
      id: z.string().regex(identifier), action: z.string().regex(actionName),
      args: z.record(z.string(), z.unknown()).optional(),
    },
  }, async ({ id, action, args }) => {
    try {
      const module = (await client.list()).find(item => item.id === id)
      if (!module) return toolResult('这项能力当前不可用，请在 Cetvia 功能页检查安装、启用和授权状态。', true)
      if (!module.actions.some(item => item.name === action)) return toolResult('该能力未提供这个动作。', true)
      return invoke(module, action, args ?? {})
    } catch (error) { return toolResult(error.message, true) }
  })

  const registered = new Map()
  const types = { string: z.string(), boolean: z.boolean(), number: z.number(),
    integer: z.number().int(), object: z.record(z.string(), z.unknown()), array: z.array(z.unknown()) }
  let refreshPromise
  function refresh() {
    if (!refreshPromise) refreshPromise = (async () => {
      let modules
      try { modules = await client.list() } catch { return }
      const next = new Map()
      for (const module of modules.slice(0, 100)) {
        if (!identifier.test(module.id) || !digest.test(module.fingerprint) || !Array.isArray(module.actions)) continue
        for (const action of module.actions.slice(0, 32)) {
          if (next.size >= 100 || !actionName.test(action.name) || !action.args) continue
          const fields = Object.entries(action.args)
          if (fields.some(([key, type]) => !actionName.test(key) || !Object.hasOwn(types, type))) continue
          const suffix = createHmac('sha256', 'cetvia-action-name-v1').update(module.id + '/' + action.name).digest('hex').slice(0, 10)
          const name = 'cetvia_' + (module.id + '_' + action.name).slice(0, 42) + '_' + suffix
          next.set(name, { module, action, schema: Object.fromEntries(fields.map(([key, type]) => [key, types[type]])) })
        }
      }
      for (const [name, prior] of registered) {
        if (next.get(name)?.module.fingerprint === prior.fingerprint) continue
        prior.tool.remove()
        registered.delete(name)
      }
      for (const [name, entry] of next) {
        if (registered.has(name)) continue
        const { module, action, schema } = entry
        const description = String(module.name + ' · ' + (action.label || action.name)).slice(0, 200)
        registered.set(name, { fingerprint: module.fingerprint,
          tool: server.registerTool(name, { description, inputSchema: schema }, args => invoke(module, action.name, args)) })
      }
    })().finally(() => { refreshPromise = undefined })
    return refreshPromise
  }
  return {
    refresh,
    watch() {
      const interval = setInterval(() => { void refresh().catch(() => {}) }, 2000)
      interval.unref()
      return () => clearInterval(interval)
    },
  }
}
