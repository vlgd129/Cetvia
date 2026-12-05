const fs = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { randomUUID } = require('node:crypto')

const IMAGE_MAX = 10 * 1024 * 1024
const TEXT_MAX = 2000
const ID = /^[1-9]\d{0,15}$/
const MESSAGE_ID = /^-?[1-9]\d{0,31}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{8,128}$/
const TOKEN = /^[\x21-\x7e]{16,512}$/
const INPUT = 'CETVIA_EXTERNAL_INPUT_INVALID'
const CONFIG = 'CETVIA_EXTERNAL_NOT_CONFIGURED'
const INCOMPATIBLE = 'CETVIA_EXTERNAL_MEDIA_UNSUPPORTED'
const OUTBOX = 'CETVIA_EXTERNAL_MEDIA_STAGING_FAILED'
const IMAGE_EXTENSION = Object.freeze({
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
})

function fault(code) {
  return Object.assign(new Error(code), { code })
}
function rejected(code) {
  return { status: 'rejected', code, serverConfirmed: false }
}
function uncertain() {
  return { status: 'unknown', code: 'CETVIA_EXTERNAL_SEND_UNKNOWN', serverConfirmed: false }
}
function readId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value)
  return typeof value === 'string' && ID.test(value) && Number.isSafeInteger(Number(value)) ? value : null
}
function readMessageId(value) {
  if (typeof value === 'number' && Number.isSafeInteger(value)) value = String(value)
  return typeof value === 'string' && MESSAGE_ID.test(value) ? value : null
}
function originOf(value) {
  const matched = typeof value === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(value)
  if (!matched || Number(matched[1]) < 1024 || Number(matched[1]) > 65535) throw fault(CONFIG)
  return 'http://127.0.0.1:' + matched[1]
}
function normalFile(file) {
  return typeof file === 'string' && path.isAbsolute(file) && !/^[\\/]{2}/.test(file) &&
    !/[\x00-\x1f\x7f]/.test(file)
}

async function readFileBounded(file, limit, { optional = false, tooLarge = CONFIG } = {}) {
  if (!normalFile(file)) throw fault(CONFIG)
  const name = path.resolve(file)
  let before
  try { before = await fs.lstat(name, { bigint: true }) }
  catch (error) { if (optional && error.code === 'ENOENT') return null; throw fault(CONFIG) }
  if (!before.isFile() || before.nlink !== 1n || path.relative(name, await fs.realpath(name))) throw fault(CONFIG)
  if (before.size > limit) throw fault(tooLarge)
  const handle = await fs.open(name, 'r')
  try {
    const actual = await handle.stat({ bigint: true })
    if (!actual.isFile() || actual.nlink !== 1n || actual.dev !== before.dev || actual.ino !== before.ino ||
        actual.size !== before.size || actual.mtimeNs !== before.mtimeNs) throw fault(CONFIG)
    const result = Buffer.alloc(Number(actual.size) + 1)
    let offset = 0
    while (offset < result.length) {
      const { bytesRead } = await handle.read(result, offset, result.length - offset, offset)
      if (!bytesRead) break
      offset += bytesRead
    }
    const end = await handle.stat({ bigint: true })
    if (offset !== Number(actual.size) || end.size !== actual.size || end.mtimeNs !== actual.mtimeNs) throw fault(CONFIG)
    return result.subarray(0, offset)
  } finally {
    await handle.close()
  }
}

function decode(bytes) {
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\uFEFF/, '')
}

async function readJson(file, limit, optional = false) {
  const data = await readFileBounded(file, limit, { optional })
  if (data === null) return null
  const result = JSON.parse(decode(data))
  if (result === null || typeof result !== 'object' || Array.isArray(result)) throw fault(CONFIG)
  return result
}

async function readToken(file, optional = false) {
  if (file === undefined) return null
  const data = await readFileBounded(file, 1024, { optional })
  if (data === null) return null
  const token = decode(data).trim()
  if (!TOKEN.test(token)) throw fault(CONFIG)
  return token
}

function targets(values) {
  if (!Array.isArray(values) || values.length > 100 || !values.every(value => typeof value === 'string' && readId(value))) {
    throw fault(CONFIG)
  }
  return [...new Set(values)]
}

async function readExternalAccess({
  local, fallbackOrigin, fallbackTokenFile, fallbackConfigFile, configFile,
  consoleTokenFile, expectedSelf,
} = {}) {
  try {
    if (local !== undefined && (!normalFile(local) || path.basename(local).toLowerCase() !== 'local' ||
        !(await fs.lstat(local)).isDirectory() || path.relative(local, await fs.realpath(local)))) throw fault(CONFIG)
    const localSettings = local ? await readJson(path.join(local, 'cetvia-config.json'), 4096, true) : null
    const sendSettings = local ? await readJson(path.join(local, 'qq-external-send.json'), 8192, true) : null
    if (sendSettings && Object.keys(sendSettings).some(key => !['expectedSelf', 'privateTargets', 'groupTargets'].includes(key))) {
      throw fault(CONFIG)
    }
    const existing = localSettings?.mode === 'existing-bridge' ? localSettings.existingBridge : null
    if (localSettings?.mode !== 'existing-bridge' && !fallbackOrigin) throw fault(CONFIG)
    const origin = originOf(existing?.origin ?? fallbackOrigin)
    if (existing?.origin !== undefined && fallbackOrigin && originOf(fallbackOrigin) !== origin) throw fault(CONFIG)
    const bridgeFile = configFile ?? existing?.bridgeConfig ?? fallbackConfigFile
    if (bridgeFile !== undefined && (!normalFile(bridgeFile) || path.basename(bridgeFile).toLowerCase() !== 'config.json')) throw fault(CONFIG)
    const fallbackMatches = typeof fallbackOrigin === 'string' && originOf(fallbackOrigin) === origin
    let consoleToken
    if (consoleTokenFile) consoleToken = await readToken(consoleTokenFile)
    else if (bridgeFile) {
      const current = await readJson(bridgeFile, 1024 * 1024)
      if (current.consoleToken) {
        if (typeof current.consoleToken !== 'string' || !TOKEN.test(current.consoleToken.trim())) throw fault(CONFIG)
        consoleToken = current.consoleToken.trim()
      } else {
        consoleToken = await readToken(path.join(path.dirname(bridgeFile), 'state', 'console-token'), true)
      }
    }
    if (!consoleToken && fallbackMatches && fallbackTokenFile) consoleToken = await readToken(fallbackTokenFile)
    const self = expectedSelf ?? sendSettings?.expectedSelf
    if (expectedSelf !== undefined && sendSettings?.expectedSelf !== undefined && expectedSelf !== sendSettings.expectedSelf) throw fault(CONFIG)
    if (!consoleToken || typeof self !== 'string' || !readId(self)) throw fault(CONFIG)
    const privateFromKey = typeof existing?.key === 'string' && /^private:([1-9]\d{0,15})$/.exec(existing.key)
    return {
      origin, consoleToken, expectedSelf: self,
      privateTargets: targets(sendSettings?.privateTargets ?? (privateFromKey ? [privateFromKey[1]] : [])),
      groupTargets: targets(sendSettings?.groupTargets ?? []),
    }
  } catch {
    throw fault(CONFIG)
  }
}

function defaultMediaModule() {
  const root = path.basename(path.dirname(__dirname)) === 'app.asar' ? path.dirname(process.resourcesPath) : path.dirname(__dirname)
  return path.join(root, 'cetviabridge', 'media-library.mjs')
}

async function validateExternalImage(bytes, { mediaLibraryFile = defaultMediaModule() } = {}) {
  const { inspectImage } = await import(pathToFileURL(mediaLibraryFile).href)
  return inspectImage(bytes)
}

async function readExternalImage(file, options) {
  try {
    const bytes = await readFileBounded(file, IMAGE_MAX, { tooLarge: 'CETVIA_MEDIA_TOO_LARGE' })
    return { bytes, ...await validateExternalImage(bytes, options) }
  } catch (error) {
    throw fault(error.code === 'CETVIA_MEDIA_TOO_LARGE' ? error.code : 'CETVIA_MEDIA_INVALID')
  }
}

async function jsonResponse(response) {
  const reader = response.body?.getReader()
  if (!reader) return null
  const chunks = []
  let total = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > 128 * 1024) return null
      chunks.push(value)
    }
    return JSON.parse(decode(Buffer.concat(chunks, total)))
  } catch {
    return null
  } finally {
    void reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

function verifiedProvider(detail, { kind, targetId, messageId, expectedSelf, text, image, replyToMessageId }) {
  if (detail?.ok !== true || detail.found !== true || readMessageId(detail.messageId) !== messageId ||
      readId(detail.senderId) !== expectedSelf || !Array.isArray(detail.segments) || detail.segments.length > 16) return null
  const groupId = detail.groupId
  if (groupId != null && (kind !== 'group' || readId(groupId) !== targetId)) return null
  let actualText = ''
  let pictures = 0
  let replies = 0
  for (const item of detail.segments) {
    if (item?.type === 'text' && typeof item.text === 'string') actualText += item.text
    else if (item?.type === 'image' && typeof item.file === 'string' && item.file.trim()) pictures++
    else if (item?.type === 'reply' && replyToMessageId && replies === 0) replies++
    else return null
  }
  if (pictures !== Number(image) || actualText !== text) return null
  return groupId != null ? 'providerTarget' : 'scopedBySentReceipt'
}

function bridgeCaption(text) {
  if (text.startsWith('"')) {
    try { if (typeof JSON.parse(text) === 'string') return JSON.stringify(text) }
    catch { /* The bridge keeps ordinary text as supplied. */ }
  }
  return text
}

async function releaseStagedImage(file) {
  try {
    await fs.chmod(file, 0o600)
    await fs.unlink(file)
  } catch { /* Accepted results remain valid even if the local copy cannot be removed. */ }
}

async function stageImage(dir, bytes, metadata) {
  if (!normalFile(dir) || path.basename(dir) !== 'media-outbox' ||
      path.basename(path.dirname(dir)).toLowerCase() !== 'local' || !IMAGE_EXTENSION[metadata.mime]) throw fault(OUTBOX)
  const local = path.dirname(dir)
  if (!(await fs.lstat(local)).isDirectory() || path.relative(local, await fs.realpath(local))) throw fault(OUTBOX)
  try { await fs.mkdir(dir, { mode: 0o700 }) }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  if (!(await fs.lstat(dir)).isDirectory() || path.relative(dir, await fs.realpath(dir))) throw fault(OUTBOX)
  const file = path.join(dir, randomUUID() + '.' + IMAGE_EXTENSION[metadata.mime])
  const handle = await fs.open(file, 'wx', 0o600)
  try {
    try {
      await handle.writeFile(bytes)
      await handle.chmod(0o400)
    } finally {
      await handle.close()
    }
    const saved = await readFileBounded(file, IMAGE_MAX)
    if (!saved.equals(bytes)) throw fault(OUTBOX)
    return file
  } catch (error) {
    await releaseStagedImage(file)
    throw error
  }
}

function createExternalSender({ getAccess, fetchImpl = globalThis.fetch, mediaLibraryFile, localMediaDir, isEnabled = () => true } = {}) {
  if (typeof getAccess !== 'function' || typeof fetchImpl !== 'function') throw fault(CONFIG)
  const receipts = new Map()
  let inFlight = false

  async function call(origin, route, consoleToken, { payload, timeout } = {}) {
    const headers = { accept: 'application/json', 'x-console-token': consoleToken }
    if (payload) headers['content-type'] = 'application/json'
    const response = await fetchImpl(origin + route, {
      method: payload ? 'POST' : 'GET', redirect: 'error', cache: 'no-store', headers,
      signal: AbortSignal.timeout(timeout ?? 3500), ...(payload ? { body: JSON.stringify(payload) } : {}),
    })
    return { status: response.status, body: await jsonResponse(response) }
  }

  async function inspectBridge({ kind, targetId, bytes, expectedSelf }) {
    if (!isEnabled()) return rejected('CETVIA_QQ_TOOLS_DISABLED')
    let access, origin
    try {
      access = await getAccess()
      origin = originOf(access?.origin)
      if (!TOKEN.test(typeof access?.consoleToken === 'string' ? access.consoleToken : '') ||
          !readId(access.expectedSelf) ||
          (expectedSelf !== undefined && expectedSelf !== access.expectedSelf)) return rejected(CONFIG)
      if (!targets(kind === 'private' ? access.privateTargets : access.groupTargets).includes(targetId) ||
          targetId === access.expectedSelf) return rejected('CETVIA_EXTERNAL_TARGET_NOT_ALLOWED')
    } catch {
      return rejected(CONFIG)
    }

    let metadata
    if (bytes) {
      try { metadata = await validateExternalImage(bytes, { mediaLibraryFile }) }
      catch (error) { return rejected(error.code === 'CETVIA_MEDIA_TOO_LARGE' ? error.code : 'CETVIA_MEDIA_INVALID') }
    }
    let preflight
    try { preflight = await call(origin, '/api/panel/conn', access.consoleToken) }
    catch { return rejected('CETVIA_EXTERNAL_BRIDGE_UNAVAILABLE') }
    if ([401, 403].includes(preflight.status)) return rejected('CETVIA_EXTERNAL_AUTH_FAILED')
    if (preflight.status !== 200 || preflight.body?.ok !== true || preflight.body.bridge !== true) {
      return rejected('CETVIA_EXTERNAL_BRIDGE_UNAVAILABLE')
    }
    if (preflight.body.snowluma?.connected !== true ||
        readId(preflight.body.snowluma.selfUserId) !== access.expectedSelf) return rejected('CETVIA_EXTERNAL_ACCOUNT_UNVERIFIED')

    let probe
    try { probe = await call(origin, '/api/send/verify?messageId=0', access.consoleToken) }
    catch { return rejected('CETVIA_EXTERNAL_BRIDGE_UNAVAILABLE') }
    if ([401, 403].includes(probe.status)) return rejected('CETVIA_EXTERNAL_AUTH_FAILED')
    if (probe.status !== 400 || probe.body?.ok !== false || probe.body.error !== 'messageId 必须是整数') return rejected(INCOMPATIBLE)
    return { access, origin, metadata }
  }

  async function check({ kind, targetId, bytes, expectedSelf } = {}) {
    if ((kind !== 'private' && kind !== 'group') || typeof targetId !== 'string' || !readId(targetId) ||
        (bytes !== undefined && (!(bytes instanceof Uint8Array) || bytes.byteLength === 0))) return rejected(INPUT)
    const result = await inspectBridge({ kind, targetId, bytes, expectedSelf })
    if (result.status) return result
    return { status: 'ready', imageValidated: Boolean(result.metadata), profile: 'imagePath' }
  }

  async function transmit({ kind, targetId, text, bytes, expectedSelf, replyToMessageId }) {
    const inspection = await inspectBridge({ kind, targetId, bytes, expectedSelf })
    if (inspection.status) return inspection
    const { access, origin, metadata } = inspection
    const key = kind + ':' + targetId
    let staged
    if (metadata) {
      try { staged = await stageImage(localMediaDir, bytes, metadata) }
      catch { return rejected(OUTBOX) }
    }
    const payload = { [kind === 'private' ? 'userId' : 'groupId']: targetId,
      ...(text ? { message: bridgeCaption(text) } : {}), ...(staged ? { imagePath: staged } : {}),
      ...(replyToMessageId ? { replyToMessageId } : {}),
    }
    let sent
    if (!isEnabled()) {
      if (staged) await releaseStagedImage(staged)
      return rejected('CETVIA_QQ_TOOLS_DISABLED')
    }
    try { sent = await call(origin, '/api/send/' + kind, access.consoleToken, { payload, timeout: 30_000 }) }
    catch { return uncertain() }
    if ([401, 403, 400, 404, 409, 413, 415, 422, 429].includes(sent.status) && sent.body?.ok === false) {
      if (staged) await releaseStagedImage(staged)
      if ([401, 403].includes(sent.status)) return rejected('CETVIA_EXTERNAL_AUTH_OR_SCOPE')
      if (!text && staged && sent.status === 400 && sent.body.error === '目标 id 和 message 不能为空') {
        return rejected('CETVIA_EXTERNAL_IMAGE_CAPTION_REQUIRED')
      }
      return rejected('CETVIA_EXTERNAL_BRIDGE_REJECTED')
    }
    const messageId = readMessageId(sent.body?.messageId)
    if (sent.status !== 200 || sent.body?.ok !== true || sent.body.key !== key || !messageId ||
        sent.body.sent !== 1 || sent.body.failed !== 0) return uncertain()

    let proof
    if (Number.isSafeInteger(Number(messageId))) {
      const query = new URLSearchParams({ messageId })
      try {
        const detail = await call(origin, '/api/send/verify?' + query, access.consoleToken, { timeout: 16_000 })
        if (detail.status === 200) proof = verifiedProvider(detail.body, {
          kind, targetId, messageId, expectedSelf: access.expectedSelf, image: Boolean(metadata), replyToMessageId,
          text: text.replace(/\[CQ:/gi, '[CQ：'),
        })
      } catch { /* This write was already accepted, so do not send again. */ }
    }
    if (proof && staged) await releaseStagedImage(staged)
    return { status: 'confirmed', messageId, serverConfirmed: Boolean(proof), ...(proof ? { proof } : {}) }
  }

  async function send(input = {}) {
    const { kind, targetId, requestId, expectedSelf, replyToMessageId } = input ?? {}
    const text = typeof input?.text === 'string' && input.text.isWellFormed() ? input.text.trim() : ''
    const raw = input?.bytes
    if ((kind !== 'private' && kind !== 'group') || typeof targetId !== 'string' || !readId(targetId) ||
        typeof requestId !== 'string' || !REQUEST_ID.test(requestId) ||
        (replyToMessageId !== undefined && !readMessageId(replyToMessageId)) ||
        (input?.text !== undefined && (typeof input.text !== 'string' || !input.text.isWellFormed())) ||
        text.length > TEXT_MAX || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text) ||
        (raw !== undefined && (!(raw instanceof Uint8Array) || raw.byteLength === 0)) || (!text && !raw)) return rejected(INPUT)
    if (raw && raw.byteLength > IMAGE_MAX) return rejected('CETVIA_MEDIA_TOO_LARGE')
    if (receipts.has(requestId)) return { ...await receipts.get(requestId) }
    if (inFlight) return rejected('CETVIA_EXTERNAL_SEND_BUSY')
    if (receipts.size >= 1000) return rejected('CETVIA_EXTERNAL_RECEIPT_LIMIT')
    inFlight = true
    const work = transmit({ kind, targetId, text, bytes: raw && Buffer.from(raw), expectedSelf,
      replyToMessageId: readMessageId(replyToMessageId) })
      .finally(() => { inFlight = false })
    receipts.set(requestId, work)
    return { ...await work }
  }

  return Object.freeze({ send, check })
}

module.exports = { createExternalSender, readExternalAccess, readExternalImage, validateExternalImage, readJson, readFileBounded }
