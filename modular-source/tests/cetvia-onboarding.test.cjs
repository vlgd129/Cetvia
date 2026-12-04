const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { createHash } = require('node:crypto')
const { createCetviaOnboarding } = require('../electron/cetvia-onboarding.cjs')

function fixture(t, options = {}) {
  const parent = path.resolve(process.env.CETVIA_TEST_TEMP || path.join(__dirname, '../../cetvia-isolated-tests'))
  fs.mkdirSync(parent, { recursive: true })
  assert.equal(path.relative(parent, fs.realpathSync.native(parent)), '')
  const root = fs.mkdtempSync(path.join(parent, 'onboarding-027-'))
  const local = path.join(root, 'local')
  t.after(() => {
    assert.equal(path.dirname(root), parent)
    assert.equal(path.relative(root, fs.realpathSync.native(root)), '')
    fs.rmSync(root, { recursive: true, force: true })
  })
  const open = () => createCetviaOnboarding({ local, ...options })
  const setup = open()
  return { root, local, setup, open }
}
const json = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(value)) }
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const code = expected => error => error.code === expected
function input(setup, value = {}) {
  return { revision: setup.status().revision, mode: 'bundled-dsh', ownerQQ: '810001', botQQ: '', provider: 'napcat', importPersona: false, ...value }
}
function bridgeFixture(f, extra = {}) {
  const directory = path.join(f.root, 'external-bridge')
  const file = path.join(directory, 'config.json')
  const token = 'synthetic_console_token_not_a_real_secret'
  json(file, { ownerQQ: 810001, ...extra })
  fs.mkdirSync(path.join(directory, 'state'))
  fs.writeFileSync(path.join(directory, 'state/console-token'), token)
  return { file, directory, token }
}

test('new installation requires setup, creates no configuration just by checking status, and has safe defaults', t => {
  const f = fixture(t)
  const before = f.setup.status()
  assert.equal(before.ok, true)
  assert.equal(before.completed, false)
  assert.equal(before.existingInstallation, false)
  assert.deepEqual(before.defaults, { mode: 'bundled-dsh', ownerQQ: '', botQQ: '', provider: 'napcat', bridgeOrigin: 'http://127.0.0.1:3100', bridgeConfig: '' })
  assert.deepEqual(fs.readdirSync(f.local), [])
  assert.equal(before.revision, f.setup.status().revision)
})

test('blank bundled setup persists owner and provider without enabling QQ sends or replacing the account model', t => {
  const f = fixture(t)
  const saved = f.setup.save(input(f.setup, { botQQ: '810002', provider: 'llonebot' }))
  assert.equal(saved.completed, true)
  assert.equal(f.open().status().completed, true)
  const settings = read(path.join(f.local, 'cetvia-config.json'))
  assert.deepEqual(settings, { mode: 'bundled-dsh', dshPort: 3334, identity: null })
  const qq = read(path.join(f.local, 'cetviabridge/config.json'))
  assert.equal(qq.ownerQQ, '810001')
  assert.equal(qq.messaging.botQQ, '810002')
  assert.equal(qq.messaging.provider, 'llonebot')
  assert.equal(qq.messaging.enabled, false)
  assert.equal(qq.messaging.sendingEnabled, false)
  assert.equal(qq.messaging.toolsEnabled, false)
  assert.equal(qq.oneBot.accessToken, '')
  assert.deepEqual(read(path.join(f.local, 'qq-connection.json')), { mode: 'bundled', cooldownUntil: 0 })
  const persona = fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8')
  assert.equal(persona.split('\n').every(line => !line || line.startsWith('#')), true)
  assert.equal(fs.readdirSync(f.local).some(name => name.startsWith('.setup-')), false)
})

test('a selected synthetic personality imports only into the two fixed local text files', t => {
  const f = fixture(t)
  const body = '# 合成角色\n只用于本机初始引导验收。\n'
  f.setup.save(input(f.setup, { importPersona: true, personaText: body }))
  assert.equal(fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8'), body)
  assert.equal(fs.readFileSync(path.join(f.local, 'roles/默认角色.md'), 'utf8'), body)
  assert.equal(fs.existsSync(path.join(f.local, 'memory.db')), false)
  assert.equal(fs.existsSync(path.join(f.local, 'dsh-home')), false)
})

test('existing-bridge mode stores only the connection and never copies credentials, personality or memory', t => {
  const f = fixture(t)
  const external = bridgeFixture(f, { consoleToken: 'synthetic_direct_token_not_a_real_secret', privatePersona: 'must not copy' })
  const before = fs.readFileSync(external.file)
  const saved = f.setup.save(input(f.setup, { mode: 'existing-bridge', bridgeOrigin: 'http://127.0.0.1:3127/', bridgeConfig: external.file }))
  assert.equal(saved.completed, true)
  assert.equal(fs.readFileSync(external.file).equals(before), true)
  assert.deepEqual(read(path.join(f.local, 'cetvia-config.json')), { mode: 'existing-bridge', existingBridge: { origin: 'http://127.0.0.1:3127', bridgeConfig: external.file, key: 'private:810001' } })
  assert.equal(fs.existsSync(path.join(f.local, 'persona.md')), false)
  assert.equal(fs.existsSync(path.join(f.local, 'cetviabridge/config.json')), false)
  assert.doesNotMatch(JSON.stringify(saved), /synthetic_direct_token|must not copy|synthetic_console_token/)
})

test('existing installation may be adopted without altering any of its original files', t => {
  const f = fixture(t)
  const settings = { mode: 'existing-bridge', existingBridge: { origin: 'http://127.0.0.1:3127', bridgeConfig: 'D:\\synthetic-unread\\config.json' } }
  json(path.join(f.local, 'cetvia-config.json'), settings)
  fs.writeFileSync(path.join(f.local, 'persona.md'), 'existing local personality')
  const before = fs.readFileSync(path.join(f.local, 'cetvia-config.json'))
  const state = f.setup.status()
  assert.equal(state.completed, false)
  assert.equal(state.existingInstallation, true)
  assert.throws(() => f.setup.save(input(f.setup)), code('CETVIA_SETUP_EXISTING'))
  const saved = f.setup.keepExisting({ revision: state.revision })
  assert.equal(saved.completed, true)
  assert.equal(read(path.join(f.local, 'onboarding.json')).migrated, true)
  assert.equal(fs.readFileSync(path.join(f.local, 'cetvia-config.json')).equals(before), true)
  assert.equal(fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8'), 'existing local personality')
})

test('stale setup revisions cannot overwrite changes made by another editor or setup instance', t => {
  const f = fixture(t)
  const stale = input(f.setup)
  fs.writeFileSync(path.join(f.local, 'persona.md'), 'typed elsewhere')
  assert.throws(() => f.setup.save(stale), code('CETVIA_SETUP_CONFLICT'))
  assert.equal(fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8'), 'typed elsewhere')
  assert.equal(fs.existsSync(path.join(f.local, 'onboarding.json')), false)
  const first = f.setup.status()
  f.setup.save({ ...input(f.setup), importPersona: false })
  assert.throws(() => f.open().keepExisting({ revision: first.revision }), code('CETVIA_SETUP_CONFLICT'))
})

test('a failure while writing the final marker restores earlier configuration and leaves setup incomplete', t => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.local, 'persona.md'), 'existing unfinished draft')
  const payload = input(f.setup, { importPersona: true, personaText: 'new synthetic persona' })
  const originalRename = fs.renameSync
  let rejected = false
  fs.renameSync = (from, to) => {
    if (!rejected && to === path.join(f.local, 'onboarding.json')) { rejected = true; throw Object.assign(Error('simulated disk failure'), { code: 'EIO' }) }
    return originalRename(from, to)
  }
  try { assert.throws(() => f.setup.save(payload), code('CETVIA_SETUP_WRITE_FAILED')) }
  finally { fs.renameSync = originalRename }
  assert.equal(fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8'), 'existing unfinished draft')
  assert.equal(fs.existsSync(path.join(f.local, 'cetvia-config.json')), false)
  assert.equal(fs.existsSync(path.join(f.local, 'cetviabridge/config.json')), false)
  assert.equal(fs.existsSync(path.join(f.local, 'qq-connection.json')), false)
  assert.equal(fs.existsSync(path.join(f.local, 'roles/默认角色.md')), false)
  assert.equal(f.setup.status().completed, false)
  assert.equal(f.setup.status().revision, payload.revision)
  for (const directory of [f.local, path.join(f.local, 'roles'), path.join(f.local, 'cetviabridge')]) {
    assert.equal(fs.readdirSync(directory).some(name => name.startsWith('.setup-')), false)
  }
})

test('an interrupted multi-file setup restores previous values on the next launch', t => {
  const f = fixture(t)
  const digest = value => createHash('sha256').update(value).digest('hex')
  const previous = Buffer.from('previous local draft')
  const next = Buffer.from('new imported draft')
  fs.writeFileSync(path.join(f.local, 'persona.md'), next)
  fs.writeFileSync(path.join(f.local, '.onboarding-transaction.json'), JSON.stringify({ schema: 1, entries: [
    { relative: 'persona.md', previous: previous.toString('base64'), nextHash: digest(next) },
    { relative: 'onboarding.json', previous: null, nextHash: digest('{"completed":true}') },
  ] }))
  const recovered = f.open()
  assert.equal(fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8'), previous.toString())
  assert.equal(recovered.status().completed, false)
  assert.equal(fs.existsSync(path.join(f.local, '.onboarding-transaction.json')), false)
})

test('a completed setup interrupted only during journal cleanup is retained on restart', t => {
  const f = fixture(t)
  const digest = value => createHash('sha256').update(value).digest('hex')
  f.setup.save(input(f.setup))
  const content = fs.readFileSync(path.join(f.local, 'onboarding.json'))
  fs.writeFileSync(path.join(f.local, '.onboarding-transaction.json'), JSON.stringify({ schema: 1, entries: [
    { relative: 'onboarding.json', previous: null, nextHash: digest(content) },
  ] }))
  assert.equal(f.open().status().completed, true)
  assert.equal(fs.existsSync(path.join(f.local, '.onboarding-transaction.json')), false)
})

test('crash recovery never overwrites content subsequently edited outside Cetvia', t => {
  const f = fixture(t)
  const digest = value => createHash('sha256').update(value).digest('hex')
  fs.writeFileSync(path.join(f.local, 'persona.md'), 'external new document')
  fs.writeFileSync(path.join(f.local, '.onboarding-transaction.json'), JSON.stringify({ schema: 1, entries: [
    { relative: 'persona.md', previous: Buffer.from('old').toString('base64'), nextHash: digest('saved before crash') },
  ] }))
  assert.throws(() => f.open().status(), code('CETVIA_SETUP_RECOVERY_CONFLICT'))
  assert.equal(fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8'), 'external new document')
})

test('reconfiguration preserves existing credentials and user documents unless a new import is explicitly selected', t => {
  const f = fixture(t)
  json(path.join(f.local, 'cetvia-config.json'), { mode: 'bundled-dsh', dshPort: 3334, identity: null })
  json(path.join(f.local, 'cetviabridge/config.json'), { port: 3127, consoleToken: 'local_synthetic_console_token', oneBot: { httpOrigin: 'http://127.0.0.1:3000', wsUrl: 'ws://127.0.0.1:3001', accessToken: 'local-onebot-secret' }, messaging: { enabled: true, sendingEnabled: true } })
  fs.writeFileSync(path.join(f.local, 'persona.md'), 'preserve this persona')
  f.setup.save(input(f.setup, { replaceExisting: true, provider: 'lagrange' }))
  const qq = read(path.join(f.local, 'cetviabridge/config.json'))
  assert.equal(qq.consoleToken, 'local_synthetic_console_token')
  assert.equal(qq.oneBot.accessToken, 'local-onebot-secret')
  assert.equal(qq.port, 3127)
  assert.equal(qq.messaging.enabled, false)
  assert.equal(fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8'), 'preserve this persona')
  assert.doesNotMatch(JSON.stringify(f.setup.status()), /local-onebot-secret|local_synthetic_console_token|preserve this persona/)
})

test('invalid owners, loopback addresses and mismatched bridge accounts are refused before a completion marker is written', t => {
  const f = fixture(t)
  const external = bridgeFixture(f)
  for (const ownerQQ of ['', '0', '810001x', '9999999999999999']) assert.throws(() => f.setup.save(input(f.setup, { ownerQQ })), code('CETVIA_SETUP_INPUT_INVALID'))
  assert.throws(() => f.setup.save(input(f.setup, { botQQ: '810001' })), code('CETVIA_SETUP_INPUT_INVALID'))
  for (const bridgeOrigin of ['https://127.0.0.1:3100', 'http://example.com:3100', 'http://127.0.0.1:3335', 'http://127.0.0.1:3100/a', 'http://u:p@127.0.0.1:3100', 'http://127.0.0.1:65536']) {
    assert.throws(() => f.setup.save(input(f.setup, { mode: 'existing-bridge', bridgeConfig: external.file, bridgeOrigin })), code('CETVIA_SETUP_INPUT_INVALID'))
  }
  assert.throws(() => f.setup.save(input(f.setup, { mode: 'existing-bridge', ownerQQ: '810003', bridgeConfig: external.file, bridgeOrigin: 'http://127.0.0.1:3100' })), code('CETVIA_SETUP_BRIDGE_INVALID'))
  assert.throws(() => f.setup.save(input(f.setup, { mode: 'existing-bridge', bridgeConfig: external.file, bridgeOrigin: 'http://127.0.0.1:3100', importPersona: true, personaText: 'no clones' })), code('CETVIA_SETUP_PERSONA_EXISTING_BRIDGE'))
  assert.equal(fs.existsSync(path.join(f.local, 'onboarding.json')), false)
})

test('oversized and malformed personality text is rejected while an exact byte limit is accepted', t => {
  const f = fixture(t)
  assert.throws(() => f.setup.save(input(f.setup, { importPersona: true, personaText: 'a'.repeat(maxBytes + 1) })), code('CETVIA_SETUP_PERSONA_TOO_LARGE'))
  assert.throws(() => f.setup.save(input(f.setup, { importPersona: true, personaText: '\ud800' })), code('CETVIA_SETUP_INPUT_INVALID'))
  f.setup.save(input(f.setup, { importPersona: true, personaText: 'a'.repeat(maxBytes) }))
  assert.equal(fs.statSync(path.join(f.local, 'persona.md')).size, maxBytes)
})
const maxBytes = 256 * 1024

test('file hardlinks and redirected local directories cannot overwrite an outside document', t => {
  const f = fixture(t)
  const outside = path.join(f.root, 'outside.md')
  fs.writeFileSync(outside, 'outside stays intact')
  fs.linkSync(outside, path.join(f.local, 'persona.md'))
  assert.throws(() => f.setup.status(), code('CETVIA_SETUP_PATH_INVALID'))
  assert.equal(fs.readFileSync(outside, 'utf8'), 'outside stays intact')
  fs.unlinkSync(path.join(f.local, 'persona.md'))
  const elsewhere = path.join(f.root, 'elsewhere'); fs.mkdirSync(elsewhere)
  fs.symlinkSync(elsewhere, path.join(f.local, 'roles'), 'junction')
  assert.throws(() => f.setup.save(input(f.setup)), code('CETVIA_SETUP_PATH_INVALID'))
  assert.deepEqual(fs.readdirSync(elsewhere), [])
})

test('bridge probe is read-only, transmits credentials only as a header and exposes a safe summary', async t => {
  let request
  const f = fixture(t, { fetchImpl: async (url, init) => { request = { url, init }; return Response.json({ ok: true, bridge: true, dshReady: true, ignored: 'must not expose' }) } })
  const external = bridgeFixture(f)
  const result = await f.setup.probe({ ownerQQ: '810001', bridgeOrigin: 'http://127.0.0.1:3127', bridgeConfig: external.file })
  assert.equal(result.ok, true)
  assert.equal(result.dshReady, true)
  assert.equal(request.url, 'http://127.0.0.1:3127/api/panel/conn')
  assert.equal(request.init.method, 'GET')
  assert.equal(request.init.redirect, 'error')
  assert.equal(request.init.headers['x-console-token'], external.token)
  assert.doesNotMatch(JSON.stringify(result), /synthetic|ignored|must not expose/)
  assert.deepEqual(fs.readdirSync(f.local), [])
})

test('probe distinguishes failed authentication and disconnected service without exposing upstream text or retrying', async t => {
  for (const [kind, fetchImpl, expected] of [
    ['unauthorized', async () => new Response('upstream secret text', { status: 401 }), 'CETVIA_SETUP_BRIDGE_AUTH'],
    ['offline', async () => { throw Error('upstream private URL token'); }, 'CETVIA_SETUP_BRIDGE_DOWN'],
    ['oversized', async () => new Response('x'.repeat(9000), { headers: { 'content-type': 'application/json' } }), 'CETVIA_SETUP_BRIDGE_DOWN'],
  ]) {
    let calls = 0
    const f = fixture(t, { fetchImpl: (...args) => { calls++; return fetchImpl(...args) } })
    const external = bridgeFixture(f)
    await assert.rejects(f.setup.probe({ ownerQQ: '810001', bridgeOrigin: 'http://127.0.0.1:3127', bridgeConfig: external.file }), error => { assert.doesNotMatch(error.message, /upstream|secret|private URL/); return error.code === expected })
    assert.equal(calls, 1, kind)
  }
})
