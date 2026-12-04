const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const test = require('node:test')
const { createCetviaConsoleAccess } = require('../electron/cetvia-console-access.cjs')

const token = 'fixture_console_token_123456789'
const origin = 'http://127.0.0.1:3100'

async function fixture(t, options = {}) {
  const temp = path.resolve(process.env.CETVIA_TEST_TEMP || path.join(__dirname, '../.test-temp'))
  await fs.mkdir(temp, { recursive: true })
  assert.equal(path.relative(temp, await fs.realpath(temp)), '')
  const parent = await fs.mkdtemp(path.join(temp, 'cetvia-console-access-'))
  const local = path.join(parent, 'local')
  await fs.mkdir(local)
  const config = path.join(parent, 'qq-bridge', 'config.json')
  await fs.mkdir(path.dirname(config))
  await fs.writeFile(config, JSON.stringify({ consoleToken: 'config-token-must-not-win' }))
  const tokenFile = path.join(path.dirname(config), 'state', 'console-token')
  const settings = { mode: 'existing-bridge', existingBridge: { origin, bridgeConfig: config } }
  const access = createCetviaConsoleAccess({ local, readSettings: async () => settings,
    bridgeOrigin: value => value === origin ? origin : '', ...options })
  t.after(() => fs.rm(parent, { recursive: true, force: true }))
  return { local, config, tokenFile, settings, access }
}

test('reads the sibling bridge console-token first, never writes it, and never returns it in error text', async t => {
  const f = await fixture(t)
  await fs.mkdir(path.dirname(f.tokenFile))
  await fs.writeFile(f.tokenFile, token)
  const before = await fs.readFile(f.tokenFile, 'utf8')
  const loaded = await f.access.load()
  assert.deepEqual(loaded, { ok: true, origin, token, source: 'bridge-config' })
  assert.equal(await fs.readFile(f.tokenFile, 'utf8'), before)
  assert.doesNotMatch(JSON.stringify({ ...loaded, token: undefined }), new RegExp(token))
});

test('missing sibling token gives a human reason, manual token is saved only under local and restores', async t => {
  const f = await fixture(t)
  const missing = await f.access.load()
  assert.equal(missing.ok, false)
  assert.match(missing.reason, /找不到桥接令牌文件/)
  const saved = await f.access.remember({ origin, token })
  assert.equal(saved.ok, true)
  const file = path.join(f.local, 'console-access.json')
  const data = JSON.parse(await fs.readFile(file, 'utf8'))
  assert.deepEqual(data, { origin, token })
  assert.deepEqual(await f.access.load(), { ok: true, origin, token, source: 'local' })
  await fs.unlink(file)
  await fs.mkdir(path.dirname(f.tokenFile), { recursive: true })
  await fs.writeFile(f.tokenFile, 'fresh-sibling-token_1234567890')
  const sibling = await f.access.load()
  assert.equal(sibling.source, 'bridge-config')
  assert.equal(sibling.token, 'fresh-sibling-token_1234567890')
});

test('rejects mismatched origins, invalid tokens, external bridge mode and redirected token files', async t => {
  const f = await fixture(t)
  assert.equal((await f.access.remember({ origin: 'http://127.0.0.1:3999', token })).ok, false)
  assert.equal((await f.access.remember({ origin, token: 'short' })).ok, false)
  f.settings.mode = 'bundled-dsh'
  assert.match((await f.access.load()).reason, /不是本机桥接模式/)
});

test('restores a manually saved token even when the bridge config path is missing', async t => {
  const f = await fixture(t)
  delete f.settings.existingBridge.bridgeConfig
  assert.match((await f.access.load()).reason, /找不到本机桥接配置文件/)
  assert.equal((await f.access.remember({ origin, token })).ok, true)
  assert.deepEqual(await f.access.load(), { ok: true, origin, token, source: 'local' })
});

test('allows a saved manual fallback after rejecting the preferred sibling token', async t => {
  const f = await fixture(t)
  assert.equal((await f.access.remember({ origin, token })).ok, true)
  await fs.mkdir(path.dirname(f.tokenFile))
  await fs.writeFile(f.tokenFile, 'rotated_bridge_token_123456789')
  assert.equal((await f.access.load()).source, 'bridge-config')
  assert.deepEqual(await f.access.load({ preferLocal: true }), { ok: true, origin, token, source: 'local' })
});
