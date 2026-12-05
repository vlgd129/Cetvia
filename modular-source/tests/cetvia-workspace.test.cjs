const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const { createCetviaWorkspace } = require('../electron/cetvia-workspace.cjs')

function fixture(t, services = {}) {
  const parent = path.resolve(process.env.CETVIA_TEST_TEMP || path.join(__dirname, '../../cetvia-isolated-tests'))
  fs.mkdirSync(parent, { recursive: true })
  assert.equal(path.relative(parent, fs.realpathSync.native(parent)), '')
  const root = fs.mkdtempSync(path.join(parent, 'workspace-026-'))
  const local = path.join(root, 'local')
  t.after(() => {
    assert.equal(path.dirname(root), parent)
    assert.equal(path.relative(root, fs.realpathSync.native(root)), '')
    fs.rmSync(root, { recursive: true, force: true })
  })
  const open = () => createCetviaWorkspace({ local, services, clock: () => new Date('2026-11-29T04:00:00Z').getTime() })
  return { root, local, open, workspace: open() }
}
const code = expected => error => error.code === expected
const configFile = local => path.join(local, 'cetviabridge', 'config.json')

function externalRoleFixture(t) {
  const f = fixture(t)
  const bridge = path.join(f.root, 'bridge')
  const roleFile = path.join(bridge, 'roles', '星河.md')
  const state = path.join(bridge, 'state', 'current-role.json')
  const cfg = path.join(bridge, 'config.json')
  fs.mkdirSync(path.dirname(roleFile), { recursive: true })
  fs.mkdirSync(path.dirname(state))
  const settings = { mode: 'existing-bridge', existingBridge: { origin: 'http://127.0.0.1:3100', bridgeConfig: cfg } }
  const configure = () => fs.writeFileSync(path.join(f.local, 'cetvia-config.json'), JSON.stringify(settings))
  configure()
  fs.writeFileSync(cfg, JSON.stringify({ ownerQQ: '12345', role: { maxInjectChars: 50 } }))
  fs.writeFileSync(state, JSON.stringify({ role: '星河' }))
  fs.writeFileSync(roleFile, '合成人格原文')
  return { ...f, settings, configure, state, roleFile, read: () => f.workspace.read('persona', { source: 'current' }) }
}

test('the persona panel reads the selected external file without creating or changing a local card', async t => {
  const f = externalRoleFixture(t)
  assert.deepEqual(await f.read(), { ok: true, page: 'persona', source: 'external', readOnly: true, roleName: '星河', text: '合成人格原文' })
  assert.equal(fs.existsSync(path.join(f.local, 'roles')), false)
  const local = await f.workspace.read('persona', { source: 'local' })
  assert.equal(local.readOnly, false)
  await assert.rejects(f.workspace.save('persona', { source: 'current', text: '不能写入桥接', revision: local.revision }), code('LOCAL_INPUT_INVALID'))
  await f.workspace.save('persona', { source: 'local', text: '本机草稿', revision: local.revision })
  assert.equal((await f.read()).text, '合成人格原文')
  fs.writeFileSync(f.roleFile, '更新后的原文')
  assert.equal((await f.read()).text, '更新后的原文')
  fs.writeFileSync(path.join(f.local, 'cetvia-config.json'), JSON.stringify({ mode: 'bundled-dsh' }))
  assert.equal((await f.read()).text, '本机草稿')
})

test('an unselected, missing, oversized or redirected external card reports the error without local fallback', async t => {
  const f = externalRoleFixture(t)
  for (const role of [null, '../secret', 'CON', '已移除']) {
    fs.writeFileSync(f.state, JSON.stringify({ role }))
    const snapshot = await f.read()
    assert.equal(snapshot.ok, false)
    assert.equal(snapshot.source, 'external')
    assert.equal(snapshot.text, undefined)
  }
  fs.writeFileSync(f.state, JSON.stringify({ role: '星河' }))
  fs.writeFileSync(f.roleFile, 'x'.repeat(65537))
  assert.equal((await f.read()).ok, false)
  fs.writeFileSync(f.roleFile, '原文')
  fs.linkSync(f.roleFile, path.join(f.root, 'linked.md'))
  assert.equal((await f.read()).ok, false)
  assert.equal(fs.existsSync(path.join(f.local, 'roles')), false)
})

test('reading an external card checks the configured loopback origin and the private chat key', async t => {
  const f = externalRoleFixture(t)
  f.settings.existingBridge.key = 'private:67890'
  f.configure()
  assert.equal((await f.read()).ok, false)
  f.settings.existingBridge.key = 'private:12345'
  f.settings.existingBridge.origin = 'http://127.0.0.1:3110'
  f.configure()
  assert.equal((await f.read()).ok, false)
  f.settings.existingBridge.origin = 'http://192.0.2.1:3100'
  f.configure()
  assert.equal((await f.read()).ok, false)
  f.settings.existingBridge.origin = 'http://127.0.0.1:3100'
  f.configure()
  assert.equal((await f.read()).ok, true)
})

test('a first-use personality is a blank local template, and text pages survive reopening', async t => {
  const f = fixture(t)
  const first = await f.workspace.read('persona')
  assert.match(first.text, /^# 人格卡/)
  assert.equal(first.text.split('\n').every(line => !line || /^#/.test(line)), true)
  assert.equal(fs.readFileSync(path.join(f.local, 'roles', '默认角色.md'), 'utf8'), first.text)
  const pages = [
    ['persona', undefined, '这是我的合成人格档案。'],
    ['memories', undefined, '合成笔记：下一次继续读这条。'],
    ['diary', '2026-11-29', '合成日记正文。'],
    ['letters', '给未来的自己.md', '合成信件正文。'],
  ]
  for (const [page, id, text] of pages) {
    const before = await f.workspace.read(page, { id })
    if (page !== 'persona') assert.equal(before.text, '')
    const saved = await f.workspace.save(page, { id, text, revision: before.revision })
    assert.equal(saved.text, text)
    assert.notEqual(saved.revision, before.revision)
    assert.equal((await f.open().read(page, { id })).text, text)
  }
  const letters = await f.workspace.read('letters')
  assert.deepEqual(letters.entries, ['给未来的自己.md'])
  assert.equal(letters.id, '给未来的自己.md')
  assert.equal(fs.existsSync(path.join(f.local, 'diary', '2026-11-29.md')), true)
  assert.equal(fs.readdirSync(f.local).some(name => name.startsWith('.workspace-')), false)
})

test('a stale revision cannot overwrite another editor or an external file change', async t => {
  const f = fixture(t)
  const first = await f.workspace.read('memories')
  const second = await f.open().read('memories')
  await f.workspace.save('memories', { text: '先完成的保存', revision: first.revision })
  await assert.rejects(f.open().save('memories', { text: '迟到的草稿', revision: second.revision }), code('LOCAL_CONFLICT'))
  assert.equal((await f.workspace.read('memories')).text, '先完成的保存')
  const current = await f.workspace.read('memories')
  fs.writeFileSync(path.join(f.local, 'memory-notes.md'), '外部编辑器修改')
  await assert.rejects(f.workspace.save('memories', { text: '旧草稿', revision: current.revision }), code('LOCAL_CONFLICT'))
  assert.equal(fs.readFileSync(path.join(f.local, 'memory-notes.md'), 'utf8'), '外部编辑器修改')
})

test('the first 200 valid letters stay sorted and later letters can still be opened by name', async t => {
  const f = fixture(t)
  const dir = path.join(f.local, 'letters')
  fs.mkdirSync(dir)
  fs.mkdirSync(path.join(dir, '000-dir.md'))
  fs.writeFileSync(path.join(dir, '000.tmp'), '')
  const names = Array.from({ length: 205 }, (_, i) => String(i + 1).padStart(3, '0') + '.md')
  for (const name of names.toReversed()) fs.writeFileSync(path.join(dir, name), name)
  const first = await f.workspace.read('letters')
  assert.equal(first.id, names[0])
  assert.deepEqual(first.entries, names.slice(0, 200))
  const later = await f.workspace.read('letters', { id: names[204] })
  assert.equal(later.text, names[204])
})

test('personality uses the first local Markdown role and preserves a legacy persona without writing external identities', async t => {
  const f = fixture(t)
  fs.mkdirSync(path.join(f.local, 'roles'))
  fs.writeFileSync(path.join(f.local, 'roles', 'b.md'), '第二个人格卡')
  fs.writeFileSync(path.join(f.local, 'roles', 'a.md'), '首个人格卡')
  fs.writeFileSync(path.join(f.local, 'persona.md'), '旧版人格卡不覆盖')
  const selected = await f.workspace.read('persona')
  assert.equal(selected.text, '首个人格卡'); assert.equal(selected.roleName, 'a')
  await f.workspace.save('persona', { text: '修改选中的人格卡', revision: selected.revision })
  assert.equal(fs.readFileSync(path.join(f.local, 'roles', 'a.md'), 'utf8'), '修改选中的人格卡')
  assert.equal(fs.readFileSync(path.join(f.local, 'roles', 'b.md'), 'utf8'), '第二个人格卡')
  assert.equal(fs.readFileSync(path.join(f.local, 'persona.md'), 'utf8'), '旧版人格卡不覆盖')
  const older = fixture(t)
  fs.writeFileSync(path.join(older.local, 'persona.md'), '旧实例自己的人格卡')
  assert.equal((await older.workspace.read('persona')).text, '旧实例自己的人格卡')
  assert.equal(fs.readFileSync(path.join(older.local, 'persona.md'), 'utf8'), '旧实例自己的人格卡')
})

test('unknown pages, unsafe names and impossible dates never create an outside file', async t => {
  const f = fixture(t)
  await assert.rejects(f.workspace.read('../persona'), code('LOCAL_INPUT_INVALID'))
  for (const id of ['../outside.md', '..\\outside.md', 'C:\\outside.md', 'con.md', 'foo:.md', 'bad .md', 'a/b.md', 'NUL.md', 'COM¹.md', 'COM².md', 'LPT³.md']) {
    await assert.rejects(f.workspace.read('letters', { id }), code('LOCAL_INPUT_INVALID'))
  }
  for (const id of ['2026-02-30', '2026-13-01', '2026-00-01', '../bad']) {
    await assert.rejects(f.workspace.read('diary', { id }), code('LOCAL_INPUT_INVALID'))
  }
  assert.equal(fs.existsSync(path.join(f.root, 'outside.md')), false)
  assert.equal(fs.existsSync(path.join(f.local, 'diary')), false)
})

test('UTF-8 text enforces the exact 256 KiB boundary for writes and existing reads', async t => {
  const f = fixture(t)
  const before = await f.workspace.read('memories')
  const atLimit = 'a'.repeat(256 * 1024)
  const saved = await f.workspace.save('memories', { text: atLimit, revision: before.revision })
  assert.equal(saved.text.length, 256 * 1024)
  await assert.rejects(f.workspace.save('memories', { text: atLimit + 'a', revision: saved.revision }), code('LOCAL_TOO_LARGE'))
  await assert.rejects(f.workspace.save('memories', { text: '字'.repeat(90_000), revision: saved.revision }), code('LOCAL_TOO_LARGE'))
  fs.writeFileSync(path.join(f.local, 'memory-notes.md'), atLimit + 'a')
  await assert.rejects(f.workspace.read('memories'), code('LOCAL_TOO_LARGE'))
})

test('a concurrent append after fstat is read fully and remains subject to the text limit', async t => {
  const f = fixture(t)
  const file = path.join(f.local, 'memory-notes.md')
  const stat = fs.fstatSync
  let suffix = '新的中文内容'
  t.mock.method(fs, 'fstatSync', function (fd) {
    const snapshot = stat(fd)
    fs.appendFileSync(file, suffix)
    return snapshot
  })
  fs.writeFileSync(file, 'a')
  assert.equal((await f.workspace.read('memories')).text, 'a' + suffix)
  suffix = 'a'.repeat(256 * 1024)
  await assert.rejects(f.workspace.read('memories'), code('LOCAL_TOO_LARGE'))
})

test('redirected directories, symbolic files and hard links cannot access another location', async t => {
  const f = fixture(t)
  const other = path.join(f.root, 'outside')
  fs.mkdirSync(other)
  fs.writeFileSync(path.join(other, 'protected.md'), 'outside must remain unchanged')
  fs.symlinkSync(other, path.join(f.local, 'diary'), 'junction')
  await assert.rejects(f.workspace.read('diary', { id: '2026-11-29' }), code('LOCAL_PATH_INVALID'))
  let fileSymlinkCreated = false
  try {
    fs.symlinkSync(path.join(other, 'protected.md'), path.join(f.local, 'persona.md'), 'file')
    fileSymlinkCreated = true
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error
    t.diagnostic('File symlink creation is unavailable (' + error.code + '); only that subcase was not run. Junction and hard-link checks still run.')
  }
  if (fileSymlinkCreated) await assert.rejects(f.workspace.read('persona'), code('LOCAL_PATH_INVALID'))
  fs.linkSync(path.join(other, 'protected.md'), path.join(f.local, 'memory-notes.md'))
  await assert.rejects(f.workspace.read('memories'), code('LOCAL_PATH_INVALID'))
  assert.equal(fs.readFileSync(path.join(other, 'protected.md'), 'utf8'), 'outside must remain unchanged')
})

test('a redirected local root is refused before any template is written', t => {
  const f = fixture(t)
  const other = path.join(f.root, 'outside')
  fs.mkdirSync(other)
  const redirectedRoot = path.join(f.root, 'redirected')
  fs.mkdirSync(redirectedRoot)
  fs.symlinkSync(other, path.join(redirectedRoot, 'local'), 'junction')
  assert.throws(() => createCetviaWorkspace({ local: path.join(redirectedRoot, 'local') }), /CETVIA_DATA_DIRECTORY_REDIRECTED|路径异常/)
  assert.deepEqual(fs.readdirSync(other), [])
})

test('configuration views hide secrets and saving allow lists preserves existing credentials', async t => {
  const f = fixture(t)
  const initial = await f.workspace.read('accounts')
  assert.deepEqual(initial.config.allow, { private: [], groups: [] })
  const original = JSON.parse(fs.readFileSync(configFile(f.local), 'utf8'))
  original.consoleToken = 'synthetic-console-secret-never-return'
  original.oneBot.accessToken = 'synthetic-onebot-secret-never-return'
  original.messaging.groupTargets = ['88011', '88012']
  original.messaging.groupAdminTargets = ['88011', '88012']
  fs.writeFileSync(configFile(f.local), JSON.stringify(original))
  const before = await f.workspace.read('accounts')
  assert.equal(JSON.stringify(before).includes('secret-never-return'), false)
  const saved = await f.workspace.save('accounts', { revision: before.revision, config: {
    ownerQQ: '88001', allow: { private: ['88002', '88002'], groups: ['88011'] },
  } })
  assert.deepEqual(saved.config.allow, { private: ['88002'], groups: ['88011'] })
  const raw = JSON.parse(fs.readFileSync(configFile(f.local), 'utf8'))
  assert.deepEqual(raw.allow, saved.config.allow)
  assert.deepEqual(raw.whitelist, ['88002'])
  assert.deepEqual(raw.messaging.groupTargets, ['88011'])
  assert.deepEqual(raw.messaging.groupAdminTargets, ['88011'])
  assert.equal(raw.consoleToken, original.consoleToken)
  assert.equal(raw.oneBot.accessToken, original.oneBot.accessToken)
  assert.equal(JSON.stringify(await f.workspace.read('params')).includes('secret-never-return'), false)
  assert.equal(JSON.stringify(await f.workspace.read('funcs')).includes('secret-never-return'), false)
})

test('parameter updates validate local URLs and reserved ports before changing the stored configuration', async t => {
  const f = fixture(t)
  let before = await f.workspace.read('params')
  const valid = { ...before.config, port: 34111, botQQ: '88002', dshBaseUrl: 'http://127.0.0.1:34112',
    httpOrigin: 'http://127.0.0.1:34113', wsUrl: 'ws://127.0.0.1:34114', provider: 'napcat' }
  const baseline = fs.readFileSync(configFile(f.local), 'utf8')
  for (const change of [
    { port: 3336 }, { port: 3000 }, { port: 65536 }, { port: 80 },
    { dshBaseUrl: 'https://example.invalid' }, { httpOrigin: 'http://192.0.2.1:3000' },
    { wsUrl: 'wss://127.0.0.1:3001' }, { botQQ: '../bad' }, { provider: 'arbitrary' },
    { dshBaseUrl: 'http://127.0.0.1:34111' }, { httpOrigin: 'http://127.0.0.1:34111' },
    { wsUrl: 'ws://127.0.0.1:34111' }, { dshBaseUrl: 'http://127.0.0.1:34113/' },
  ]) {
    await assert.rejects(f.workspace.save('params', { revision: before.revision, config: { ...valid, ...change } }), code('LOCAL_INPUT_INVALID'))
    assert.equal(fs.readFileSync(configFile(f.local), 'utf8'), baseline)
  }
  const saved = await f.workspace.save('params', { revision: before.revision, config: valid })
  assert.equal(saved.config.port, 34111)
  assert.equal(saved.config.provider, 'napcat')
  assert.equal(saved.config.dshBaseUrl, valid.dshBaseUrl)
  before = await f.workspace.read('accounts')
  await assert.rejects(f.workspace.save('accounts', { revision: before.revision, config: { ownerQQ: '0', allow: { private: [], groups: [] } } }), code('LOCAL_INPUT_INVALID'))
})

test('running owned services prevent configuration edits and feature enabling requires real account settings', async t => {
  let owned = false
  const f = fixture(t, { bridgeStatus: async () => ({ bridgeOwned: owned }) })
  const before = await f.workspace.read('funcs')
  await assert.rejects(f.workspace.save('funcs', { revision: before.revision, config: { ...before.config, forwarding: true } }), code('LOCAL_INPUT_INVALID'))
  owned = true
  for (const page of ['accounts', 'params', 'funcs']) {
    const snapshot = await f.workspace.read(page)
    await assert.rejects(f.workspace.save(page, { revision: snapshot.revision, config: snapshot.config }), code('LOCAL_SERVICE_RUNNING'))
  }
  owned = false
  let accounts = await f.workspace.read('accounts')
  await f.workspace.save('accounts', { revision: accounts.revision, config: { ownerQQ: '88001', allow: { private: [], groups: [] } } })
  let params = await f.workspace.read('params')
  await f.workspace.save('params', { revision: params.revision, config: { ...params.config, botQQ: '88002', dshBaseUrl: 'http://127.0.0.1:34112' } })
  const features = await f.workspace.read('funcs')
  const saved = await f.workspace.save('funcs', { revision: features.revision, config: { ...features.config, forwarding: true, toolsEnabled: true, sendingEnabled: true, selfHeal: false } })
  assert.equal(saved.config.forwarding, true)
  assert.equal(saved.config.toolsEnabled, true)
  assert.equal(saved.config.selfHeal, false)
  const unchanged = fs.readFileSync(configFile(f.local), 'utf8')
  accounts = await f.workspace.read('accounts')
  for (const change of [
    { ownerQQ: '88002', allow: { private: [], groups: [] } },
    { ownerQQ: '88001', allow: { private: ['88002'], groups: [] } },
  ]) {
    await assert.rejects(f.workspace.save('accounts', { revision: accounts.revision, config: change }), code('LOCAL_INPUT_INVALID'))
    assert.equal(fs.readFileSync(configFile(f.local), 'utf8'), unchanged)
  }
  params = await f.workspace.read('params')
  await assert.rejects(f.workspace.save('params', { revision: params.revision, config: { ...params.config, botQQ: '88001' } }), code('LOCAL_INPUT_INVALID'))
  assert.equal(fs.readFileSync(configFile(f.local), 'utf8'), unchanged)
})

test('service controls only invoke fixed owned hooks and unavailable pages return useful information', async t => {
  const called = []
  const f = fixture(t, {
    bridgeStart: async () => { called.push('bridge-start'); return { state: 'connected' } },
    bridgeStop: async () => { called.push('bridge-stop'); return true },
    starmapStart: async () => { called.push('starmap-start'); return { ok: true } },
    starmapStop: async () => { called.push('starmap-stop'); return true },
    bridgeStatus: async () => ({ bridgeOwned: false, bridgeHealthy: false }),
    starmapStatus: async () => ({ running: false, owned: false, port: 3336 }),
    chatStatus: () => ({ state: 'stopped' }),
    snowluma: async () => ({ source: 'missing', directory: '' }),
  })
  for (const name of ['bridge-start', 'bridge-stop', 'starmap-start', 'starmap-stop']) {
    assert.equal((await f.workspace.action(name)).ok, true)
  }
  await assert.rejects(f.workspace.action('shutdown'), code('LOCAL_INPUT_INVALID'))
  await assert.rejects(f.workspace.action('__proto__'), code('LOCAL_INPUT_INVALID'))
  assert.deepEqual(called, ['bridge-start', 'bridge-stop', 'starmap-start', 'starmap-stop'])
  assert.match((await f.workspace.read('see')).message, /需要本机桥接/)
  assert.match((await f.workspace.read('ashu')).message, /仅本机主人可用/)
  assert.equal((await f.workspace.read('snowluma')).snowluma.source, 'missing')
  assert.equal((await f.workspace.read('status')).starmap.port, 3336)
})

test('maintenance exposes only bounded logs and redacts credential-shaped values', async t => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.local, 'cetviabridge.log'), 'token=synthetic-token password:synthetic-password secret=synthetic-secret\n' +
    Array.from({ length: 120 }, (_, i) => 'synthetic-log-' + i).join('\n'))
  const long = await f.workspace.read('maint')
  assert.equal(long.logs.includes('synthetic-log-0\n'), false)
  assert.ok(long.logs.split('\n').length <= 100)
  fs.writeFileSync(path.join(f.local, 'cetviabridge.log'), 'token=synthetic-token password:synthetic-password secret=synthetic-secret\n')
  const result = await f.workspace.read('maint')
  assert.equal((await f.workspace.read('status')).logs, '')
  assert.equal(result.logs.includes('synthetic-token'), false)
  assert.equal(result.logs.includes('synthetic-password'), false)
  assert.equal(result.logs.includes('synthetic-secret'), false)
  assert.match(result.logs, /已隐藏/)
})
