'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { requestPairing } = require('../electron/cetvia-channel-protocol.cjs')
const { createChannelPairing } = require('../electron/cetvia-channel-pairing.cjs')

async function fixture(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'cetvia-channel-pairing-'))
  const local = path.join(root, 'local')
  const home = path.join(root, 'home')
  const directory = path.join(local, 'cetviabridge', 'pairing')
  const decision = path.join(home, '.dsh', 'profiles', 'desktop', '.cetvia-pairing', 'decision.json')
  await fs.mkdir(path.dirname(decision), { recursive: true })
  await fs.mkdir(path.dirname(directory), { recursive: true })
  const reads = []
  let outcome
  let count = 1
  class Client {
    constructor(call) { this.call = call }
    async checkChat(ids) {
      reads.push(ids)
      if (outcome) throw Object.assign(Error('transport unavailable'), { code: outcome })
      if (!ids.includes('group-a')) throw Error('DSH_PAIRING_CHAT_REQUIRED')
      return count
    }
  }
  const pairing = createChannelPairing({ local, home,
    transport: { PairedSessionClient: Client, pairedCall: () => {}, requestPairing } })
  t.after(() => fs.rm(root, { recursive: true, force: true }))
  return {
    pairing, directory, decision, reads,
    setCount(value) { count = value },
    setError(value) { outcome = value },
    async authorize(sessionIds = ['group-a']) {
      const publicKey = crypto.createPublicKey(crypto.createPrivateKey(await fs.readFile(path.join(directory, 'identity.pem'), 'utf8')))
      const fingerprint = crypto.createHash('sha256').update(publicKey.export({ type: 'spki', format: 'der' })).digest('hex')
      await fs.writeFile(decision, JSON.stringify({ version: 1, grant: { fingerprint, sessionIds } }))
    },
  }
}

test('missing pairing metadata is reported without contacting DSH', async t => {
  const f = await fixture(t)
  assert.deepEqual(await f.pairing.inspect(['group-a']), { state: 'missing', allowed: 0, total: 1 })
  assert.deepEqual(f.reads, [])
})

test('checks only currently mapped sessions and distinguishes complete, partial and out-of-scope grants', async t => {
  const f = await fixture(t)
  await f.pairing.request()
  await f.authorize(['group-a'])
  assert.deepEqual(await f.pairing.inspect(['group-a', 'private-b']), { state: 'partial', allowed: 1, total: 2 })
  assert.deepEqual(await f.pairing.inspect(['private-b']), { state: 'scope', allowed: 0, total: 1 })
  assert.deepEqual(await f.pairing.inspect(['group-a']), { state: 'ready', allowed: 1, total: 1 })
  assert.deepEqual(f.reads, [['group-a', 'private-b'], ['private-b'], ['group-a']])
})

test('a live grant reports DSH timeout separately from other pairing errors', async t => {
  const f = await fixture(t)
  await f.pairing.request()
  await f.authorize()
  f.setError('DSH_PAIRING_TIMEOUT')
  assert.equal((await f.pairing.inspect(['group-a'])).state, 'offline')
  f.setError('DSH_PAIRING_DENIED')
  assert.equal((await f.pairing.inspect(['group-a'])).state, 'error')
})

test('creates an identity on first explicit request and reuses a valid pending request', async t => {
  const f = await fixture(t)
  const first = await f.pairing.request()
  const original = JSON.parse(await fs.readFile(path.join(f.directory, 'request.json'), 'utf8'))
  const second = await f.pairing.request()
  const reused = JSON.parse(await fs.readFile(path.join(f.directory, 'request.json'), 'utf8'))
  assert.equal(first.fingerprint, second.fingerprint)
  assert.equal(first.expiresAt, second.expiresAt)
  assert.equal(original.id, reused.id)
  assert.ok(first.expiresAt > Date.now())
  await fs.writeFile(f.decision, JSON.stringify({version: 1, lastId: original.id, grant: null}))
  await f.pairing.request()
  assert.notEqual(JSON.parse(await fs.readFile(path.join(f.directory, 'request.json'), 'utf8')).id, original.id)
})

test('never overwrites an unsafe pending request file', async t => {
  const f = await fixture(t)
  await f.pairing.request()
  await fs.rm(path.join(f.directory, 'request.json'))
  await fs.mkdir(path.join(f.directory, 'request.json'))
  await assert.rejects(f.pairing.request())
})
