const fs = require('node:fs')
const path = require('node:path')
const { randomUUID, createHash } = require('node:crypto')
const { createOwnDirectory } = require('./cetvia-local-paths.cjs')
const { readLocalJson } = require('./cetvia-qq-manager.cjs')

const account = value => typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value))
const targets = value => Array.isArray(value) && value.length <= 50 && value.every(account)
const fail = error => ({ ok: false, error })
const rejected = code => ({ status: 'rejected', serverConfirmed: false, code })

function createExternalController({ local, sender, selectFile, readImage, isEnabled = () => true }) {
  const file = path.join(local, 'qq-external-send.json')
  const journal = path.join(local, 'qq-external-receipts')
  let image
  let selectionGeneration = 0
  let busy = false

  function read() {
    try { return readLocalJson(file, 8192) } catch (error) { if (error.code !== 'ENOENT') throw error }
    let privateTargets = []
    try {
      const cfg = readLocalJson(path.join(local, 'cetvia-config.json'), 4096)
      const key = cfg.mode === 'existing-bridge' && cfg.existingBridge?.key
      const match = typeof key === 'string' && /^private:([1-9]\d{0,15})$/.exec(key)
      if (match && account(match[1])) privateTargets = [match[1]]
    } catch { /* First launch has no configured bridge. */ }
    return { expectedSelf: '', privateTargets, groupTargets: [] }
  }

  function external() {
    if (!isEnabled()) return false
    try {
      if (readLocalJson(path.join(local, 'cetvia-config.json'), 4096).mode === 'existing-bridge') return true
    } catch (error) { if (error.code !== 'ENOENT') return false }
    try { return readLocalJson(path.join(local, 'qq-connection.json'), 4096).mode === 'external' }
    catch (error) { return error.code === 'ENOENT' }
  }

  function write(settings) {
    createOwnDirectory(local)
    // Validate existing file against redirects before atomically replacing it.
    if (fs.existsSync(file)) readLocalJson(file, 8192)
    const temporary = path.join(local, '.qq-external-' + randomUUID() + '.tmp')
    fs.writeFileSync(temporary, JSON.stringify(settings, null, 2) + '\n', { flag: 'wx', mode: 0o600 })
    try { fs.renameSync(temporary, file) } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary) }
  }

  function settings() {
    const value = read()
    return { expectedSelf: value.expectedSelf ?? '', privateTargets: value.privateTargets ?? [],
      groupTargets: value.groupTargets ?? [] }
  }

  function configure(value) {
    if (busy || !external()) return fail('CETVIA_EXTERNAL_MODE_REQUIRED')
    if (!value || Object.keys(value).some(key => !['expectedSelf', 'privateTargets', 'groupTargets'].includes(key)) ||
        !account(value.expectedSelf) || !targets(value.privateTargets) || !targets(value.groupTargets)) {
      return fail('CETVIA_EXTERNAL_CONFIG_INVALID')
    }
    write({ ...read(), expectedSelf: value.expectedSelf,
      privateTargets: [...new Set(value.privateTargets)], groupTargets: [...new Set(value.groupTargets)] })
    return { ok: true }
  }

  async function pickImage() {
    if (busy || !external()) return fail('CETVIA_EXTERNAL_MODE_REQUIRED')
    const generation = selectionGeneration
    const selected = await selectFile('image')
    if (!selected) return fail('CETVIA_EXTERNAL_CANCELLED')
    if (busy || !external()) return fail('CETVIA_EXTERNAL_MODE_REQUIRED')
    const loaded = await readImage(selected)
    if (generation !== selectionGeneration || !isEnabled()) {
      loaded.bytes.fill(0)
      return fail('CETVIA_EXTERNAL_CANCELLED')
    }
    image?.bytes.fill(0)
    image = { id: randomUUID(), name: path.basename(selected), bytes: loaded.bytes }
    return { ok: true, result: { id: image.id, name: image.name, bytes: image.bytes.length } }
  }

  async function send(input) {
    if (busy) return rejected('CETVIA_EXTERNAL_BUSY')
    if (!external()) return rejected('CETVIA_EXTERNAL_MODE_REQUIRED')
    if (!input || !/^[a-zA-Z0-9_-]{8,128}$/.test(input.requestId ?? '') ||
        !['private', 'group'].includes(input.kind) || !account(input.targetId) ||
        typeof input.text !== 'string' || input.text.length > 500) return rejected('CETVIA_EXTERNAL_CONFIG_INVALID')
    createOwnDirectory(journal)
    const receiptFile = path.join(journal, input.requestId + '.json')
    if (fs.existsSync(receiptFile)) {
      const record = readLocalJson(receiptFile, 4096)
      if (record.kind !== input.kind || record.targetId !== input.targetId ||
          record.textSha256 !== createHash('sha256').update(input.text.trim()).digest('hex') ||
          (image?.id === input.imageId && record.imageSha256 !== createHash('sha256').update(image.bytes).digest('hex'))) {
        return rejected('CETVIA_EXTERNAL_REQUEST_CONFLICT')
      }
      return record.receipt ?? { status: 'unknown', serverConfirmed: false, code: 'CETVIA_EXTERNAL_ALREADY_SUBMITTED' }
    }
    const selected = image
    if (!selected || selected.id !== input.imageId) return rejected('CETVIA_EXTERNAL_MEDIA_REQUIRED')
    const config = read()
    const allowed = input.kind === 'private' ? config.privateTargets : config.groupTargets
    if (!account(config.expectedSelf) || !Array.isArray(allowed) || !allowed.includes(input.targetId)) return rejected('CETVIA_EXTERNAL_CONFIG_INVALID')
    const record = { requestId: input.requestId, kind: input.kind, targetId: input.targetId,
      expectedSelf: config.expectedSelf, textSha256: createHash('sha256').update(input.text.trim()).digest('hex'),
      imageSha256: createHash('sha256').update(selected.bytes).digest('hex'), at: Date.now() }
    const priorFiles = fs.readdirSync(journal).filter(name => /^[a-zA-Z0-9_-]{8,128}\.json$/.test(name))
    if (priorFiles.length >= 1000) return rejected('CETVIA_EXTERNAL_RECEIPT_LIMIT')
    for (const name of priorFiles) {
      const prior = readLocalJson(path.join(journal, name), 4096)
      if (prior.kind === record.kind && prior.targetId === record.targetId && prior.expectedSelf === record.expectedSelf &&
          prior.imageSha256 === record.imageSha256 && prior.textSha256 === record.textSha256 &&
          prior.receipt?.serverConfirmed !== true && prior.receipt?.status !== 'rejected') {
        return { status: 'unknown', serverConfirmed: false, messageId: prior.receipt?.messageId,
          code: 'CETVIA_EXTERNAL_UNRESOLVED_PREVIOUS' }
      }
    }
    busy = true
    image = null
    let dispatched = false
    try {
      const intent = fs.openSync(receiptFile, 'wx', 0o600)
      try { fs.writeFileSync(intent, JSON.stringify(record) + '\n'); fs.fsyncSync(intent) }
      finally { fs.closeSync(intent) }
      dispatched = true
      const receipt = await sender.send({ ...input, bytes: selected.bytes, expectedSelf: config.expectedSelf })
      const safe = { status: receipt.status, serverConfirmed: receipt.serverConfirmed === true,
        ...(receipt.messageId ? { messageId: String(receipt.messageId) } : {}), ...(receipt.code ? { code: receipt.code } : {}) }
      // Never delete the intent if result storage fails: subsequent attempts stay unknown, never resent.
      const temp = path.join(journal, randomUUID() + '.tmp')
      fs.writeFileSync(temp, JSON.stringify({ ...record, receipt: safe }) + '\n', { flag: 'wx', mode: 0o600 })
      try { fs.renameSync(temp, receiptFile) } finally { if (fs.existsSync(temp)) fs.unlinkSync(temp) }
      return safe
    } catch {
      return dispatched ? { status: 'unknown', serverConfirmed: false, code: 'CETVIA_EXTERNAL_SEND_UNKNOWN' }
        : rejected('CETVIA_EXTERNAL_OUTBOX_INVALID')
    } finally { selected.bytes.fill(0); busy = false }
  }
  function clearSelection() {
    selectionGeneration++
    image?.bytes.fill(0)
    image = null
  }
  return { settings, configure, pickImage, send, clearSelection }
}
module.exports = { createExternalController }
