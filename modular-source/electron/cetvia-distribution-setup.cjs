const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')

const steps = ['model', 'check', 'memory', 'persona', 'chat']
const defaultPersona = '以自然、清晰的中文和用户交流。'
const maximumSettings = 64 * 1024
const fail = message => Object.assign(new Error(message), { userMessage: message })
const text = (input, limit) => typeof input === 'string' ? input.trim().slice(0, limit) : ''
const safeRead = file => {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > maximumSettings || path.relative(file, fs.realpathSync.native(file))) {
    throw fail('无法读取本机设置文件。')
  }
  const value = JSON.parse(fs.readFileSync(file, 'utf8'))
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail('本机设置文件格式有误。')
  return value
}

function atomicWrite(file, value) {
  const folder = createOwnDirectory(path.dirname(file))
  const temp = path.join(folder, '.settings-' + randomUUID())
  const data = JSON.stringify(value, null, 2) + '\n'
  if (Buffer.byteLength(data) > maximumSettings) throw fail('本机设置超过大小限制。')
  try {
    fs.writeFileSync(temp, data, { flag: 'wx', flush: true, mode: 0o600 })
    fs.renameSync(temp, file)
  } finally {
    try { fs.unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

function providerSettings(input) {
  let endpoint
  try { endpoint = new URL(text(input?.baseUrl, 2048)) }
  catch { throw fail('请输入有效的模型服务地址。') }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)
  if (endpoint.username || endpoint.password || endpoint.hash || endpoint.search ||
      (endpoint.protocol !== 'https:' && !(loopback && endpoint.protocol === 'http:'))) {
    throw fail('模型服务需使用 HTTPS，或使用本机回环 HTTP 地址。')
  }
  const model = text(input?.model, 128)
  const apiKey = text(input?.apiKey, 4096)
  if (!model || /[\x00-\x1f\x7f]/.test(model)) throw fail('请输入模型名称。')
  if (/[\x00-\x20\x7f]/.test(apiKey)) throw fail('API Key 含有无效字符。')
  endpoint.pathname = endpoint.pathname.replace(/\/+$/, '')
  return { baseUrl: endpoint.href.replace(/\/$/, ''), model, apiKey }
}

async function ask(provider, messages, fetchImpl = fetch) {
  const request = new URL(provider.baseUrl)
  if (!request.pathname.endsWith('/chat/completions')) {
    request.pathname = request.pathname.replace(/\/$/, '') + '/chat/completions'
  }
  let response
  try {
    response = await fetchImpl(request, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { 'content-type': 'application/json', ...(provider.apiKey ? { authorization: 'Bearer ' + provider.apiKey } : {}) },
      body: JSON.stringify({ model: provider.model, messages, stream: false }),
    })
    if (!response.ok) {
      void response.body?.cancel().catch(() => {})
      throw fail('模型服务返回 HTTP ' + response.status + '。')
    }
    if (!response.body) throw fail('模型服务返回了空响应。')
    const reader = response.body.getReader()
    let bytes = 0
    const chunks = []
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 1024 * 1024) throw fail('模型服务返回的内容超过大小限制。')
        chunks.push(Buffer.from(value))
      }
    } finally {
      void reader.cancel().catch(() => {})
      reader.releaseLock()
    }
    const reply = text(JSON.parse(Buffer.concat(chunks).toString('utf8'))?.choices?.[0]?.message?.content, 32_768)
    if (!reply) throw fail('模型服务没有返回文字回复。')
    return reply
  } catch (error) {
    throw error.userMessage ? error : fail('无法连接模型服务，请检查服务地址、网络和模型名称。')
  }
}

function createDistributionSetup({ directory, safeStorage, getLegacy, getMemory, getGateway, fetchImpl, canWrite = atomicWrite }) {
  const file = path.join(directory, 'settings.json')
  let busy = false
  const draftFile = path.join(directory, 'setup-draft.json')

  function draft() {
    try { return safeRead(draftFile) } catch (error) { if (error.code !== 'ENOENT') throw error; return { done: {} } }
  }

  function sealProvider({ apiKey, ...provider }) {
    return { ...provider, encryptedKey: apiKey ? safeStorage.encryptString(apiKey).toString('base64') : '' }
  }

  function openProvider(provider) {
    try {
      const apiKey = provider.encryptedKey ? safeStorage.decryptString(Buffer.from(provider.encryptedKey, 'base64')).toString() : ''
      return providerSettings({ ...provider, apiKey })
    } catch { throw fail('无法读取模型地址或加密凭据，请重新测试连接。') }
  }

  function settings() {
    try { return safeRead(file) } catch (error) { if (error.code !== 'ENOENT') throw error; return {} }
  }

  function state() {
    const current = settings()
    const legacy = getLegacy()
    const external = current.toolsMode === 'external'
    const fresh = !legacy.existingInstallation && !legacy.completed && !external
    const progress = fresh && !current.onboarded ? draft() : {}
    const savedProvider = progress.modelProvider || current.modelProvider
    const savedPersona = progress.persona || current.persona
    return {
      ...legacy,
      completed: legacy.completed || current.onboarded === true || external,
      distributionSetup: fresh && current.onboarded !== true,
      setupSteps: progress.done || {},
      savedModel: savedProvider ? {
        baseUrl: savedProvider.baseUrl,
        model: savedProvider.model,
        hasApiKey: Boolean(savedProvider.encryptedKey),
      } : undefined,
      savedPersona: savedPersona ? {
        name: savedPersona.name,
        template: savedPersona.template || (savedPersona.instructions === defaultPersona ? 'friendly' : 'custom'),
        instructions: savedPersona.instructions,
      } : undefined,
      providerChat: !legacy.existingInstallation && !legacy.completed && current.onboarded === true && Boolean(current.modelProvider),
      partnerName: savedPersona?.name ?? '',
    }
  }

  function modelMessages(value, history = []) {
    const prompt = [value?.name ? '你的名字是' + value.name + '。' : '', value?.instructions || defaultPersona].filter(Boolean).join('\n')
    return [{ role: 'system', content: prompt }, ...history]
  }

  async function advance(input) {
    if (!state().distributionSetup) throw fail('此安装已完成配置。')
    if (busy) throw fail('上一项操作仍在进行。')
    const progress = draft()
    const index = steps.indexOf(input?.step)
    if (index === -1 || !steps.slice(0, index).every(step => progress.done[step])) throw fail('请先完成前面的设置。')
    busy = true
    try {
      let message = ''
      if (input.skip !== true) {
        switch (input.step) {
          case 'model': {
            const previous = progress.modelProvider || settings().modelProvider
            const candidate = providerSettings(input)
            if (!candidate.apiKey && previous?.encryptedKey && previous.baseUrl === candidate.baseUrl) {
              candidate.apiKey = openProvider(previous).apiKey
            }
            if (candidate.apiKey && !safeStorage.isEncryptionAvailable()) throw fail('系统无法加密 API Key。')
            await ask(candidate, [{ role: 'user', content: '请只回复：连接成功' }], fetchImpl)
            progress.modelProvider = sealProvider(candidate)
            message = '模型连接成功。'
            break
          }
          case 'check': {
            const storage = createOwnDirectory(directory)
            const probe = path.join(storage, '.probe-' + randomUUID())
            canWrite(probe, { ok: true })
            fs.unlinkSync(probe)
            const gateway = await getGateway()
            if (!gateway?.ok || gateway.mode !== 'bundled') throw fail(gateway?.message || '本机能力服务未就绪，请检查 3342 端口。')
            if (!Number.isSafeInteger(gateway.tools)) throw fail('能力服务没有返回模块数量。')
            message = '能力服务已启动，可用模块 ' + gateway.tools + ' 个，数据目录可写。'
            break
          }
          case 'memory': {
            const memory = await getMemory()
            if (!memory) throw fail('本机记忆库无法初始化。')
            const snapshot = memory.status()
            message = snapshot.count ? '已保留现有本机记忆。' : '本机记忆库已就绪。'
            break
          }
          case 'persona': {
            const name = text(input.name, 64)
            if (!name) throw fail('请输入伙伴的名字。')
            const template = input.template === 'friendly' ? 'friendly' : 'custom'
            progress.persona = { name, template, instructions: template === 'friendly' ? defaultPersona : text(input.instructions, 8192) }
            message = '人格已写入设置草稿。'
            break
          }
          case 'chat': {
            if (!progress.modelProvider) throw fail('请先测试模型连接，或跳过试聊。')
            const prompt = text(input.prompt, 2000)
            if (!prompt) throw fail('请输入一句话进行试聊。')
            message = await ask(openProvider(progress.modelProvider), modelMessages(progress.persona, [{ role: 'user', content: prompt }]), fetchImpl)
            break
          }
        }
      } else {
        if (input.step === 'model') delete progress.modelProvider
        if (input.step === 'persona') delete progress.persona
      }
      progress.done[input.step] = input.skip === true ? 'skipped' : 'done'
      if (['model', 'persona'].includes(input.step)) delete progress.done.chat
      atomicWrite(draftFile, progress)
      return { ok: true, message }
    } finally {
      busy = false
    }
  }

  function save() {
    const progress = draft()
    if (busy || !steps.every(step => progress.done[step]) || !state().distributionSetup) throw fail('请完成前面的设置后再保存。')
    const current = settings()
    const next = { ...current, toolsMode: current.toolsMode ?? 'bundled', onboarded: true, setupSteps: progress.done,
      ...(progress.persona ? { persona: progress.persona } : {}),
      ...(progress.modelProvider ? { modelProvider: progress.modelProvider } : {}) }
    atomicWrite(file, next)
    try { fs.unlinkSync(draftFile) } catch { /* The completed settings are authoritative. */ }
    return { ok: true, completed: true, providerChat: Boolean(next.modelProvider) }
  }

  async function chat(input) {
    const current = settings()
    const provider = current.onboarded === true && current.modelProvider
    if (!provider) throw fail('请先完成模型设置。')
    if (!Array.isArray(input) || !input.length || input.length > 24 ||
        input.at(-1)?.role !== 'user' || input.some((item, i) =>
          item?.role !== (i % 2 ? 'assistant' : 'user') || typeof item.content !== 'string' ||
          !item.content.trim() || item.content.length > 32_768)) {
      throw fail('这段对话过长或消息格式有误。')
    }
    const verified = openProvider(provider)
    const history = input.map(({ role, content }) => ({ role, content }))
    return { ok: true, message: await ask(verified, modelMessages(current.persona, history), fetchImpl) }
  }

  return { state, advance, save, chat }
}

module.exports = { createDistributionSetup, atomicWrite, safeRead }
