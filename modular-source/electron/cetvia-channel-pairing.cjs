'use strict'

const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { PairedSessionClient, pairedCall, requestPairing } = require('./cetvia-channel-protocol.cjs')
const { readLocalJson } = require('./cetvia-qq-manager.cjs')

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,254}$/
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const ttl = 5 * 60_000

function regularFile(file, max) {
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > max ||
      path.relative(file, fs.realpathSync.native(file))) throw Error('INVALID_LOCAL_PAIRING_FILE')
  return stat
}

function keyAt(directory) {
  const file = path.join(directory, 'identity.pem')
  regularFile(file, 1024)
  const privateKey = crypto.createPrivateKey(fs.readFileSync(file, 'utf8'))
  if (privateKey.asymmetricKeyType !== 'ed25519') throw Error('INVALID_LOCAL_PAIRING_KEY')
  const publicKey = crypto.createPublicKey(privateKey)
  const fingerprint = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
  return { publicKey, fingerprint }
}

function localState(file) {
  try {
    return readLocalJson(file, 32 * 1024)
  } catch (error) {
    if (error.code === 'ENOENT') return null
    throw error
  }
}

function createChannelPairing({ local, home = process.env.USERPROFILE,
  transport = { PairedSessionClient, pairedCall, requestPairing } }) {
  const directory = path.join(local, 'cetviabridge', 'pairing')
  const decisionFile = path.join(home || '', '.dsh', 'profiles', 'desktop', '.cetvia-pairing', 'decision.json')

  async function inspect(mappedIds) {
    const ids = Array.isArray(mappedIds) ? [...new Set(mappedIds)] : []
    try {
      const decision = localState(decisionFile)
      if (decision && (decision.version !== 1 || !Object.hasOwn(decision, 'grant'))) throw Error('INVALID_LOCAL_DECISION')
      if (!decision?.grant) return { state: 'missing', allowed: 0, total: ids.length }
      const { fingerprint } = keyAt(directory)
      if (decision.grant.fingerprint !== fingerprint || !Array.isArray(decision.grant.sessionIds) ||
          !decision.grant.sessionIds.every(id => typeof id === 'string' && idPattern.test(id))) throw Error('INVALID_LOCAL_GRANT')
    } catch (error) {
      return { state: 'error', allowed: 0, total: ids.length }
    }
    try {
      // New probe on every click so a previous stream baseline cannot hide a broken follow.
      const client = new transport.PairedSessionClient((method, payload, options = {}) =>
        transport.pairedCall(method, payload, { ...options, directory }))
      const allowed = await client.checkChat(ids, AbortSignal.timeout(15_000))
      return { state: allowed === ids.length ? 'ready' : 'partial', allowed, total: ids.length }
    } catch (error) {
      const state = error.message === 'DSH_PAIRING_CHAT_REQUIRED' ? 'scope' :
        ['ENOENT', 'DSH_PAIRING_TIMEOUT', 'ABORT_ERR'].includes(error.code) ? 'offline' : 'error'
      return { state, allowed: 0, total: ids.length }
    }
  }

  async function request() {
    const decision = localState(decisionFile)
    if (decision && (decision.version !== 1 || decision.grant !== null)) throw Error('LOCAL_PAIRING_CHECK_DSH')
    let before
    try { before = keyAt(directory) } catch (error) {
      if (error.code !== 'ENOENT') throw error
      const fingerprint = await transport.requestPairing(directory)
      before = keyAt(directory)
      if (fingerprint !== before.fingerprint) throw Error('LOCAL_PAIRING_IDENTITY_CHANGED')
      const created = localState(path.join(directory, 'request.json'))
      return { fingerprint, expiresAt: created.createdAt + ttl }
    }
    const requestFile = path.join(directory, 'request.json')
    try {
      regularFile(requestFile, 2048)
      const request = JSON.parse(fs.readFileSync(requestFile, 'utf8'))
      if (request.version === 1 && uuidPattern.test(request.id) && request.id !== decision?.lastId &&
          Number.isSafeInteger(request.createdAt) && request.createdAt <= Date.now() &&
          request.createdAt + ttl > Date.now() &&
          request.publicKey === before.publicKey.export({ type: 'spki', format: 'pem' })) {
        return { fingerprint: before.fingerprint, expiresAt: request.createdAt + ttl }
      }
    } catch (error) {
      if (error.code !== 'ENOENT') throw error
    }
    const fingerprint = await transport.requestPairing(directory)
    if (fingerprint !== before.fingerprint) throw Error('LOCAL_PAIRING_IDENTITY_CHANGED')
    const created = localState(requestFile)
    if (!created || !uuidPattern.test(created.id) || created.publicKey !== before.publicKey.export({ type: 'spki', format: 'pem' })) {
      throw Error('LOCAL_PAIRING_REQUEST_UNAVAILABLE')
    }
    return { fingerprint, expiresAt: created.createdAt + ttl }
  }

  return { inspect, request }
}

module.exports = { createChannelPairing }
