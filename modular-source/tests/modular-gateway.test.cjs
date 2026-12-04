'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHmac, randomBytes } = require('node:crypto')
const { createGateway, readOrCreateCredentials } = require('../tools/gateway.cjs')
const { makeZip, readZip } = require('../tools/zipmini.cjs')
const { sha256 } = require('../tools/lifecycle.cjs')

async function fixture(t, options = {}) {
  const base = fs.realpathSync.native(os.tmpdir())
  const dataDir = fs.mkdtempSync(path.join(base, 'cetvia-gateway-test-'))
  assert.match(path.relative(base, dataDir), /^cetvia-gateway-test-[a-zA-Z0-9]+$/)
  let gateway, origin
  const credentials = readOrCreateCredentials(dataDir)
  async function boot() {
    gateway = createGateway({ dataDir, port: 0, ...options })
    origin = 'http://127.0.0.1:' + await gateway.start()
  }
  await boot()
  t.after(async () => {
    await gateway.close()
    assert.equal(path.dirname(fs.realpathSync.native(dataDir)), base)
    fs.rmSync(dataDir, { recursive: true })
  })
  async function request(route, method = 'GET', data, admin = false, override = {}) {
    const reply = await fetch(origin + route, { method, headers: { 'x-gateway-token': credentials.token, ...(admin ? { 'x-gateway-admin-token': credentials.adminToken } : {}), ...override },
      body: data === undefined ? undefined : JSON.stringify(data) })
    return reply.json()
  }
  const list = async () => (await request('/tools')).modules
  async function item(id) { return (await list()).find(c => c.id === id) }
  async function allow(id) {
    const card = await item(id)
    const r = await request('/tools/' + id + '/permissions', 'POST', { fingerprint: card.fingerprint, permissions: card.permissions }, true)
    assert.equal(r.ok, true, JSON.stringify(r.error))
    return card
  }
  const rescan = () => request('/tools/rescan', 'POST', {})
  function add(id, source, overrides) {
    const loc = path.join(dataDir, 'modules', id)
    fs.mkdirSync(loc, { recursive: true })
    fs.writeFileSync(path.join(loc, 'manifest.json'), JSON.stringify({ id, name: id, apiVersion: 1, actions: [{ name: 'run', args: {} }], ...overrides }))
    fs.writeFileSync(path.join(loc, 'main.mjs'), source)
    return loc
  }
  return { request, list, item, allow, rescan, add, credentials, dataDir, get origin() { return origin }, async restart() { await gateway.close(); await boot() } }
}

test('builtins, independent admin credential, host identity, and bounded module storage', async t => {
  const f = await fixture(t)
  assert.deepEqual((await f.list()).map(c => c.id).sort(), ['notes', 'screenshot', 'starmap'])
  assert.equal((await f.request('/tools', 'GET', undefined, false, { 'x-gateway-token': '' })).error.code, 'unauthorized')
  const challenge = randomBytes(16).toString('hex')
  const proof = await fetch(f.origin + '/healthz', { headers: { 'x-cetvia-challenge': challenge } }).then(r => r.json())
  assert.equal(proof.proof, createHmac('sha256', f.credentials.adminToken).update('cetvia-health:' + challenge).digest('hex'))
  const initial = await f.item('notes')
  assert.equal((await f.request('/tools/notes/permissions', 'POST', { permissions: initial.permissions, fingerprint: initial.fingerprint })).error.code, 'human_approval_required')
  assert.equal((await f.request('/tools/notes/read', 'POST', {})).error.code, 'permission_denied')
  assert.equal((await f.request('/audit')).data[0].exitCode, null)
  await f.allow('notes')
  assert.match((await f.request('/tools/notes/page')).data.html, /textarea/)
  const note = { text: '\uFEFF一颗星\n🌟' }
  assert.equal((await f.request('/tools/notes/save', 'POST', note)).data?.saved, true)
  assert.deepEqual((await f.request('/tools/notes/read', 'POST', {})).data, note)
  assert.equal((await f.request('/tools/notes/save', 'POST', { text: 123 })).error.code, 'invalid_args')
  await f.restart()
  assert.deepEqual((await f.request('/tools/notes/read', 'POST', {})).data, note)
  assert.equal((await f.request('/tools/notes/permissions', 'POST', { revoke: true, fingerprint: initial.fingerprint }, true)).ok, true)
  assert.equal((await f.request('/tools/notes/read', 'POST', {})).error.code, 'permission_denied')
})

test('large tool requests return a structured error and leave the saved note intact', async t => {
  const f = await fixture(t)
  await f.allow('notes')
  const note = { text: '保留这条便签' }
  assert.equal((await f.request('/tools/notes/save', 'POST', note)).ok, true)
  const oversized = { text: '星'.repeat(50000) }
  assert.equal((await f.request('/tools/notes/save', 'POST', oversized)).error.code, 'body_too_large')
  const response = await fetch(f.origin + '/tools/notes/save', {
    method: 'POST', headers: { 'x-gateway-token': f.credentials.token }, duplex: 'half',
    body: new ReadableStream({ start(controller) {
      controller.enqueue(Buffer.from('{"text":"'))
      controller.enqueue(Buffer.from(oversized.text))
      controller.enqueue(Buffer.from('"}'))
      controller.close()
    } }),
  })
  assert.equal(response.status, 413)
  assert.equal((await response.json()).error.code, 'body_too_large')
  assert.deepEqual((await f.request('/tools/notes/read', 'POST', {})).data, note)
})

test('audit history remains readable after an interrupted append', async t => {
  const f = await fixture(t)
  await f.allow('notes')
  assert.equal((await f.request('/tools/notes/save', 'POST', { text: '测试' })).ok, true)
  fs.appendFileSync(path.join(f.dataDir, 'state', 'audit.jsonl'), '{"ts":"interrupted')
  assert.deepEqual((await f.request('/audit?limit=2')).data.map(entry => entry.action), ['save'])
  assert.equal((await f.request('/tools/notes/read', 'POST', {})).ok, true)
  assert.deepEqual((await f.request('/audit?limit=2')).data.map(entry => entry.action), ['read', 'save'])
})

test('Windows desktop capture cleans up failed output and notifications pass text as data', { skip: process.platform !== 'win32' }, async t => {
  const f = await fixture(t)
  const signal = new AbortController().signal
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0eYAAAAASUVORK5CYII=', 'base64')
  const notification = '新便签，保留 "引号" 和\n换行'
  let fail = true
  const capture = t.mock.method(require('node:child_process'), 'execFile', (exe, args, options, done) => {
    assert.equal(path.basename(exe), 'windows-desktop.exe')
    assert.equal(options.windowsHide, true)
    assert.equal(options.signal, signal)
    if (args[0] === 'notify') {
      assert.deepEqual(args, ['notify'])
      assert.equal(options.env.CETVIA_NOTIFICATION, notification)
      assert.equal(options.env.CETVIA_MODULE_NAME, '本机提醒')
      return done(null, '', '')
    }
    assert.equal(args[0], 'capture')
    assert.equal(args.length, 2)
    fs.writeFileSync(args[1], fail ? png.subarray(0, 8) : png)
    done(fail ? Error('desktop unavailable') : null, '', '')
  })
  const adapter = require.resolve('../tools/capabilities.cjs')
  const original = require.cache[adapter]
  delete require.cache[adapter]
  try {
    const { capability } = require(adapter)
    const item = { source: 'builtin', manifest: { id: 'screenshot', permissions: [] } }
    const options = { item, op: 'screenshot', payload: {}, granted: [], dataDir: f.dataDir, signal }
    const directory = path.join(f.dataDir, 'module-data', 'builtin-screenshot')
    await assert.rejects(capability(options), /截屏失败。请在已解锁的 Windows 桌面中重试。/)
    assert.deepEqual(fs.readdirSync(directory), [])
    fail = false
    const result = await capability(options)
    assert.equal(path.dirname(result.path), directory)
    assert.deepEqual(fs.readFileSync(result.path), png)
    const notify = { ...options, item: { source: 'user', manifest: { id: 'reminder', name: '本机提醒', permissions: ['ui:notify'] } },
      op: 'ui:notify', payload: { text: notification } }
    await assert.rejects(capability(notify), /模块未声明或未获此项权限/)
    assert.deepEqual(await capability({ ...notify, granted: ['ui:notify'] }), { shown: true })
    assert.equal(capture.mock.callCount(), 3)
  } finally { require.cache[adapter] = original }
})

test('rescan, duplicate IDs, module grants, loss of compatibility and missing entry', async t => {
  const f = await fixture(t)
  await f.allow('notes')
  const collision = f.add('notes', 'export function run(){return 9}')
  const folder = f.add('swap', 'export function run(){return 1}')
  f.add('described', 'export function run(){return 1}', { actions: [{ name: 'run', label: '计算总数', description: '统计当前输入的条目。', args: {} }] })
  await f.rescan()
  assert.equal((await f.item('described')).actions[0].description, '统计当前输入的条目。')
  assert.equal((await f.item('notes')).source, 'builtin')
  assert.equal((await f.item('notes')).authorized, true)
  assert.equal((await f.item('swap')).authorized, false)
  const first = await f.allow('swap')
  assert.equal((await f.request('/tools/swap/run', 'POST', {})).data, 1)
  fs.writeFileSync(path.join(folder, 'main.mjs'), 'export function run(){return 2}')
  // The active registry always runs the same snapshot a human approved.
  assert.equal((await f.request('/tools/swap/run', 'POST', {})).data, 1)
  await f.rescan()
  assert.equal((await f.request('/tools/swap/run', 'POST', {})).error.code, 'permission_denied')
  assert.equal((await f.request('/tools/swap/permissions', 'POST', { permissions: [], fingerprint: first.fingerprint }, true)).error.code, 'stale_module')
  const added = f.add('extra', 'export function run(){}', { apiVersion: 99 })
  assert.deepEqual((await f.rescan()).data.added, ['extra'])
  assert.match((await f.item('extra')).statusDetail, /待更新/)
  f.add('extra', 'export function run(){}')
  fs.unlinkSync(path.join(added, 'main.mjs'))
  await f.rescan()
  assert.equal((await f.item('extra')).status, 'missing_deps')
  for (const [d, files] of [[added, ['manifest.json']], [folder, ['manifest.json','main.mjs']], [collision, ['manifest.json','main.mjs']]]) {
    for (const name of files) fs.unlinkSync(path.join(d, name))
    fs.rmdirSync(d)
  }
  assert.deepEqual((await f.rescan()).data.removed, ['extra', 'swap'])
  assert.equal((await f.item('notes')).source, 'builtin')
})

test('config defaults, required secrets, redaction, VM environment, bounded execution and recovery', async t => {
  const f = await fixture(t)
  f.add('example', `export async function run(args, ctx){
    ctx.log("module ran")
    return {config:ctx.config,process:typeof process,require:typeof require,fetch:typeof fetch}
  }`, { config: [{ key:'city', type:'text', default:'滁州' }, { key:'apiKey', type:'password', required:true }] })
  f.add('fails', 'export function run(){throw Error("示例错误")}')
  f.add('slow', 'export function run(){while(true){}}', { timeoutMs: 750 })
  await f.rescan()
  const mod = await f.allow('example')
  assert.equal(mod.status, 'unconfigured')
  assert.equal((await f.request('/tools/example/run', 'POST', {})).error.code, 'unconfigured')
  const change = values => f.request('/tools/example/config', 'POST', { fingerprint: mod.fingerprint, values }, true)
  await change({ apiKey:'test-secret-private' }); await change({ city: '安庆' })
  assert.deepEqual((await f.request('/tools/example/config', 'GET', undefined, true)).data, { values:{city:'安庆'}, secrets:{apiKey:true} })
  assert.equal((await f.request('/tools/example/config')).error.code, 'human_approval_required')
  const result = await f.request('/tools/example/run', 'POST', {})
  assert.deepEqual(result.data, { config:{city:'安庆', apiKey:{configured:true}},process:'undefined',require:'undefined',fetch:'undefined' })
  assert.match((await f.request('/tools/example/log')).data.text, /module ran/)
  await f.allow('fails'); await f.allow('slow')
  const [failed, timed, good] = await Promise.all([
    f.request('/tools/fails/run', 'POST', {}), f.request('/tools/slow/run', 'POST', {}), f.request('/tools/example/run', 'POST', {}),
  ])
  assert.equal(failed.error.code, 'module_error')
  assert.match((await f.item('fails')).statusDetail, /示例错误/)
  assert.equal(timed.error.code, 'timeout')
  assert.match((await f.item('slow')).statusDetail, /超时/)
  assert.equal(good.ok, true)
  const audit = (await f.request('/audit')).data
  assert.equal(audit.filter(c => c.action === 'run').length, 5)
  assert.equal(JSON.stringify([await f.list(), audit]).includes('test-secret-private'), false)
})

test('external origin and local catalog merge, invoke and revoke', async t => {
  const up = await fixture(t)
  const local = await fixture(t, { mode: 'external', upstream: up.origin, upstreamTokenFile: path.join(up.dataDir, 'state', 'gateway-credentials.json') })
  assert.equal((await local.list()).length, 6)
  assert.equal((await local.item('ext:notes')).source, 'external')
  const entry = await local.allow('ext:notes')
  assert.equal((await local.request('/tools/ext:notes/save', 'POST', {text:'external'})).ok, true)
  assert.equal((await up.request('/tools/notes/read', 'POST', {})).data.text, 'external')
  assert.equal((await local.request('/tools/ext:notes/permissions', 'POST', { fingerprint:entry.fingerprint, revoke:true }, true)).ok, true)
  assert.equal((await local.request('/tools/ext:notes/read', 'POST', {})).error.code, 'permission_denied')
})

function packageFiles(id, overrides = {}, value = 1) {
  const files = new Map([
    ['manifest.json', Buffer.from(JSON.stringify({ id, name: id, apiVersion: 1, actions: [{ name: 'run', args: { n: 'integer' } }], ...overrides }))],
    ['main.mjs', Buffer.from('export function run({ n }) { return n + ' + value + ' }')],
  ])
  const checksums = Object.fromEntries(Array.from(files, ([name, data]) => [name, sha256(data)]))
  files.set('checksums.json', Buffer.from(JSON.stringify(checksums)))
  return files
}

test('created functions install through the same lifecycle and publish only after approval', async t => {
  const f = await fixture(t)
  const create = (input, admin = true) => f.request('/tools/create', 'POST', input, admin)
  const token = createHmac('sha256', f.credentials.token).update('cetvia-model-tools-v1').digest('hex')
  const headers = { 'x-cetvia-model-token': token, 'x-gateway-token': '' }
  const modelCalls = async () => (await f.request('/model/tools', 'GET', undefined, false, headers)).data.modules
  const content = '引号 "、换行\n 和 ${literal} 都是固定原文。'
  const text = { id: 'common-reply', name: '常用回复', description: '返回常用回复。', template: 'text', text: content }
  assert.equal((await create(text, false)).error.code, 'human_approval_required')
  assert.equal((await create({ ...text, id: 'notes' })).error.code, 'id_conflict')
  assert.equal((await create({ ...text, id: '..' })).error.code, 'invalid_id')
  assert.equal((await create({ ...text, template: 'unknown' })).error.code, 'invalid_template')
  const first = await create(text)
  assert.equal(first.ok, true)
  const { module } = first.data
  assert.deepEqual(module.permissions, [])
  assert.equal(module.authorized, false)
  assert.equal(module.source, 'user')
  assert.equal(module.description, text.description)
  assert.deepEqual(await modelCalls(), [])
  const match = await Promise.all([create({ ...text, id: 'same-id' }), create({ ...text, id: 'same-id' })])
  assert.equal(match.filter(result => result.ok).length, 1)
  assert.equal(match.find(result => !result.ok).error.code, 'id_conflict')
  assert.deepEqual((await f.item(text.id)).fingerprint, module.fingerprint)

  await f.allow(text.id)
  const run = () => f.request('/model/tools/' + text.id + '/run', 'POST', { fingerprint: module.fingerprint, args: {} }, false, headers)
  assert.deepEqual((await run()).data, { text: content })
  const installedPath = path.join(f.dataDir, 'modules', text.id)
  const files = new Map(fs.readdirSync(installedPath).map(name => [name, fs.readFileSync(path.join(installedPath, name))]))
  const archivePath = path.join(f.dataDir, text.id + '.cetmod')
  fs.writeFileSync(archivePath, makeZip(files))
  const anotherProfile = await fixture(t)
  assert.equal((await anotherProfile.request('/tools/install', 'POST', { file: archivePath }, true)).ok, true)
  await anotherProfile.allow(text.id)
  assert.deepEqual((await anotherProfile.request('/tools/' + text.id + '/run', 'POST', {})).data, { text: content })
  await f.restart()
  assert.deepEqual((await modelCalls()).map(item => item.id), [text.id])
  assert.deepEqual((await run()).data, { text: content })
  const removed = (await f.request('/tools/' + text.id + '/uninstall', 'POST', { fingerprint: module.fingerprint }, true)).data
  assert.deepEqual(await modelCalls(), [])
  assert.equal((await f.request('/tools/trash/restore', 'POST', { trashId: removed.trashId }, true)).data.module.authorized, false)
})

test('format and lookup templates substitute bounded text and look up only supplied entries', async t => {
  const f = await fixture(t)
  const create = input => f.request('/tools/create', 'POST', { name: '文本工具', ...input }, true)
  const format = { id: 'format-text', template: 'format', text: '「{{text}}」\n{{text}}' }
  assert.equal((await create({ ...format, text: '缺少占位符' })).error.code, 'invalid_template')
  assert.equal((await create(format)).ok, true)
  await f.allow(format.id)
  const formatted = text => f.request('/tools/' + format.id + '/run', 'POST', { text })
  assert.deepEqual((await formatted('字面量 $&')).data, { text: '「字面量 $&」\n字面量 $&' })
  assert.match((await formatted('星'.repeat(8100))).error.message, /生成的文字超过 16000 字/)

  const lookup = { id: 'local-table', template: 'lookup', entries: { ' 上午 ': '准备材料', ['__proto__']: '普通查询项' } }
  assert.equal((await create({ ...lookup, entries: { a: '甲', ' a ': '乙' } })).error.code, 'invalid_template')
  assert.equal((await create(lookup)).ok, true)
  await f.allow(lookup.id)
  const find = key => f.request('/tools/' + lookup.id + '/run', 'POST', { key })
  assert.deepEqual((await find('上午')).data, { found: true, text: '准备材料' })
  assert.deepEqual((await find('__proto__')).data, { found: true, text: '普通查询项' })
  assert.deepEqual((await find('constructor')).data, { found: false })
})

test('packages install through the local picker contract, run in the model scope, disable, and restore', async t => {
  const f = await fixture(t)
  const archivePath = path.join(f.dataDir, 'example.cetmod')
  const files = packageFiles('example', { config: [{ key: 'city', type: 'text', default: '福州' }] })
  const archive = makeZip(files)
  assert.deepEqual(readZip(archive), files)
  fs.writeFileSync(archivePath, archive)
  const install = (input, preview = false, admin = true) => f.request('/tools/install' + (preview ? '/preview' : ''), 'POST', input, admin)
  assert.equal((await install({ file: archivePath }, true, false)).error.code, 'human_approval_required')
  const preview = (await install({ file: archivePath }, true)).data
  assert.equal(preview.sha256, sha256(archive))
  assert.equal(preview.replaced, false)
  assert.equal((await f.item('example')), undefined)
  const changedArchive = makeZip(packageFiles('example', {}, 2))
  fs.writeFileSync(archivePath, changedArchive)
  assert.equal((await install({ file: archivePath, sha256: preview.sha256 })).error.code, 'stale_package')
  fs.writeFileSync(archivePath, archive)
  const installed = (await install({ file: archivePath, sha256: preview.sha256 })).data.module
  const hmac = (key, text) => createHmac('sha256', key).update(text).digest('hex')
  const modelToken = hmac(f.credentials.token, 'cetvia-model-tools-v1')
  const modelHeaders = { 'x-cetvia-model-token': modelToken, 'x-gateway-token': '' }
  const endpoint = '/model/tools'
  const visibility = () => f.request(endpoint, 'GET', undefined, false, modelHeaders)
  const invoke = (fingerprint = installed.fingerprint) => f.request(endpoint + '/example/run', 'POST', { fingerprint, args: { n: 3 } }, false, modelHeaders)
  const setEnabled = enabled => f.request('/tools/example/enable', 'POST', { enabled, fingerprint: installed.fingerprint }, true)
  const challenge = randomBytes(16).toString('hex')
  const proof = await fetch(f.origin + '/model/health', { headers: { 'x-cetvia-challenge': challenge } }).then(r => r.json())
  assert.equal(proof.proof, hmac(modelToken, 'cetvia-model-health:' + challenge))
  assert.equal((await f.request(endpoint)).error.code, 'unauthorized')
  assert.equal((await f.request('/tools', 'GET', undefined, false, modelHeaders)).error.code, 'unauthorized')
  assert.deepEqual((await visibility()).data.modules, [])
  assert.equal((await invoke()).error.code, 'permission_denied')
  await f.allow('example')
  assert.equal((await visibility()).data.modules[0].id, 'example')
  assert.equal((await invoke()).data, 4)
  assert.equal((await invoke('wrong')).error.code, 'stale_module')
  assert.equal((await f.request('/tools/example/config', 'POST', { fingerprint: installed.fingerprint, values: { city: '杭州' } }, true)).ok, true)
  assert.equal((await setEnabled(false)).data.module.status, 'disabled')
  assert.equal((await f.item('example')).authorized, true)
  assert.deepEqual((await visibility()).data.modules, [])
  assert.equal((await invoke()).error.code, 'module_disabled')
  await f.restart()
  assert.equal((await f.item('example')).status, 'disabled')
  assert.equal((await setEnabled(true)).data.module.authorized, true)
  assert.equal((await f.request('/tools/example/config', 'GET', undefined, true)).data.values.city, '杭州')
  assert.equal((await invoke()).data, 4)
  const removed = (await f.request('/tools/example/uninstall', 'POST', { fingerprint: installed.fingerprint, purgeConfig: true }, true)).data
  assert.equal((await f.item('example')), undefined)
  assert.equal((await invoke()).error.code, 'module_uninstalled')
  assert.equal(fs.existsSync(path.join(f.dataDir, 'modules', 'example')), false)
  assert.equal(fs.readdirSync(path.join(f.dataDir, 'modules', '.trash')).length, 1)
  assert.equal((await f.request('/tools/lifecycle', 'GET', undefined, true)).data.trash[0].trashId, removed.trashId)
  assert.equal((await f.request('/tools/trash/restore', 'POST', { trashId: removed.trashId }, true)).data.module.authorized, false)
  assert.equal((await f.request('/tools/example/config', 'GET', undefined, true)).data.values.city, '福州')
  await f.allow('example')
  assert.equal((await invoke()).data, 4)
  const audit = (await f.request('/audit')).data
  assert.ok(audit.some(row => row.caller === 'admin' && row.action === 'uninstall'))
  assert.ok(audit.some(row => row.caller === 'model' && row.code === 'module_disabled'))
})

test('package replacement requires the reviewed version and leaves the old files recoverable', async t => {
  const f = await fixture(t)
  const from = path.join(f.dataDir, 'chosen-folder')
  fs.mkdirSync(from)
  for (const [name, data] of packageFiles('local')) fs.writeFileSync(path.join(from, name), data)
  const install = (input, preview = false) => f.request('/tools/install' + (preview ? '/preview' : ''), 'POST', input, true)
  const initial = (await install({ dir: from })).data.module
  await f.allow('local')
  for (const [name, data] of packageFiles('local', {}, 2)) fs.writeFileSync(path.join(from, name), data)
  const { sha256: hash, existingFingerprint } = (await install({ dir: from }, true)).data
  assert.equal(existingFingerprint, initial.fingerprint)
  assert.equal((await install({ dir: from, sha256: hash })).error.code, 'replacement_confirmation_required')
  const next = (await install({ dir: from, sha256: hash, expectedFingerprint: existingFingerprint })).data.module
  assert.equal(next.authorized, false)
  await f.allow('local')
  assert.equal((await f.request('/tools/local/run', 'POST', { n: 5 })).data, 7)
  const current = (await f.request('/tools/lifecycle', 'GET', undefined, true)).data
  const trashed = current.trash.find(item => item.id === 'local')
  assert.equal(trashed.reason, 'replaced')
  assert.equal(trashed.restorable, false)
  assert.equal((await f.request('/tools/trash/restore', 'POST', { trashId: trashed.trashId }, true)).error.code, 'id_conflict')
})

test('invalid packages leave the registry and module directory untouched', async t => {
  const f = await fixture(t)
  const input = path.join(f.dataDir, 'invalid.cetmod')
  const send = () => f.request('/tools/install', 'POST', { file: input }, true)
  fs.writeFileSync(input, makeZip(packageFiles('notes')))
  assert.equal((await send()).error.code, 'id_conflict')
  const builtin = await f.item('notes')
  assert.equal((await f.request('/tools/notes/uninstall', 'POST', { fingerprint: builtin.fingerprint }, true)).error.code, 'builtin_module')
  const badChecksum = packageFiles('broken')
  badChecksum.set('main.mjs', Buffer.from('export function run() {}'))
  fs.writeFileSync(input, makeZip(badChecksum))
  assert.equal((await send()).error.code, 'checksum_mismatch')
  fs.writeFileSync(input, makeZip(new Map([['other.txt', Buffer.from('plain text')]])))
  assert.equal((await send()).error.code, 'invalid_manifest')
  fs.writeFileSync(input, makeZip(packageFiles('Bad_ID')))
  assert.equal((await send()).error.code, 'invalid_manifest')
  assert.throws(() => makeZip(new Map([['../outside', Buffer.from('a')]])), { code: 'invalid_archive' })
  assert.equal((await f.list()).length, 3)
  assert.deepEqual(fs.readdirSync(path.join(f.dataDir, 'modules')), [])
})
