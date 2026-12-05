const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { fork } = require('node:child_process')
const { cp, mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const test = require('node:test')
const { createCetviaStarmapManager } = require('../electron/cetvia-starmap-manager.cjs')

const source = path.resolve(__dirname, '..')
const parent = process.env.CETVIA_TEST_TEMP || path.join(source, '.test-temp')
async function fixture(t, databaseInProfile = false) {
  await mkdir(parent, { recursive: true })
  const root = await mkdtemp(path.join(parent, 'starmap-manager-026-'))
  const local = path.join(root, 'local')
  await mkdir(local)
  await mkdir(path.join(root, 'cetviabridge'))
  await cp(path.join(source, 'cetviabridge/starmap'), path.join(root, 'cetviabridge/starmap'), { recursive: true })
  await cp(path.join(source, 'cetviabridge/companion-profile.mjs'), path.join(root, 'cetviabridge/companion-profile.mjs'))
  const { createCetviaMemory } = await import(pathToFileURL(path.join(source, 'cetviabridge/memory.mjs')).href)
  const { resolveCetviaMemoryPath } = require('../cetviabridge/memory-path.cjs')
  const profile = path.join(local, 'desktop', 'profile')
  if (databaseInProfile) await mkdir(profile, { recursive: true })
  const databasePath = resolveCetviaMemoryPath({ local })
  const memory = createCetviaMemory({ local, databasePath })
  memory.setEnabled(true)
  memory.remember({ level: 'fact', content: '合成记忆，不连接真实桥接' })
  memory.close()
  const managers = []
  const servers = []
  t.after(async () => {
    for (const manager of managers) await manager.close()
    for (const server of servers) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) }
    assert.match(path.relative(parent, root), /^starmap-manager-026-[^\\/]+$/)
    await rm(root, { recursive: true, force: true })
  })
  return { root, local, databasePath, managers, servers,
    manager(options = {}) {
      const manager = createCetviaStarmapManager({ packageRoot: root, local, port: 0, databasePath,
        nodeExecutable: process.execPath, ...options })
      managers.push(manager)
      return manager
    } }
}

test('reads the fresh Electron profile memory while retaining an existing legacy database', async t => {
  const f = await fixture(t, true)
  const manager = f.manager()
  assert.equal(f.databasePath, path.join(f.local, 'desktop', 'profile', 'memory.db'))
  await writeFile(path.join(f.local, 'cetvia-profile.json'), JSON.stringify({ name: '星河' }))
  const view = await manager.open()
  assert.equal(view.ok, true)
  assert.match(await fetch(view.url).then(response => response.text()), /<title>记忆星图 · 星河<\/title>/)
  const root = new URL(view.url).origin
  assert.equal((await fetch(root + '/api/starmap/view').then(response => response.json())).stats.memories, 1)
  const { resolveCetviaMemoryPath } = require('../cetviabridge/memory-path.cjs')
  await writeFile(path.join(f.local, 'memory.db'), '')
  assert.equal(resolveCetviaMemoryPath({ local: f.local }), path.join(f.local, 'memory.db'))
})

test('one real star service is shared by concurrent opens and only its owned child is stopped', async t => {
  const f = await fixture(t)
  let launches = 0
  const manager = f.manager({ forkImpl(...args) { launches++; return fork(...args) } })
  const answers = await Promise.all(Array.from({ length: 10 }, () => manager.open()))
  assert.equal(launches, 1)
  assert.equal(answers.every(answer => answer.ok && answer.owned && answer.url === answers[0].url), true)
  const url = new URL(answers[0].url)
  assert.equal((await fetch(url.origin + '/api/starmap/view').then(response => response.json())).stats.memories, 1)
  assert.equal((await manager.status()).owned, true)
  assert.equal(await manager.close(), true)
  await assert.rejects(fetch(url.origin + '/healthz'))
  assert.equal((await manager.open()).code, 'CETVIA_STARMAP_CLOSED')
})

test('maintenance stop releases the owned port and the same manager can start again', async t => {
  const f = await fixture(t)
  const manager = f.manager()
  const first = await manager.open()
  assert.equal(first.ok, true)
  assert.equal(await manager.stop(), true)
  await assert.rejects(fetch(new URL(first.url).origin + '/healthz'))
  const second = await manager.open()
  assert.equal(second.ok, true)
  assert.equal(second.owned, true)
  assert.equal(await manager.close(), true)
})

test('existing-bridge renders private stars through an isolated read-only worker route', async t => {
  const f = await fixture(t)
  const { DatabaseSync } = require('node:sqlite')
  const bridge = path.join(f.root, 'synthetic-bridge')
  const config = path.join(bridge, 'config.json')
  await mkdir(path.join(bridge, 'memory'), { recursive: true })
  await writeFile(config, '{}')
  const writer = new DatabaseSync(path.join(bridge, 'memory/starmap.db'))
  writer.exec("CREATE TABLE memories(id INTEGER PRIMARY KEY,ts,scope,subject,content,importance,hits,depth);" +
    "CREATE TABLE messages(ts); CREATE TABLE entities(scope,name,facts,current_status,judgment,fact_count,updated_at);" +
    "INSERT INTO memories VALUES(1,10,'friend','海岸','桥接合成内容',2,0,0);")
  await writeFile(path.join(f.local, 'cetvia-config.json'), JSON.stringify({
    mode: 'existing-bridge', existingBridge: { bridgeConfig: config, origin: 'http://127.0.0.1:3100' },
  }))
  const manager = f.manager()
  try {
    const urls = await manager.open()
    const url = new URL(urls.bridgeUrl)
    assert.match(url.pathname, /^\/bridge\/[a-f0-9]{48}\/starmap\/galaxy$/)
    assert.equal((await fetch(url, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 200)
    const view = urls.bridgeUrl.replace('/starmap/galaxy', '/api/starmap/view?catalog=1')
    const first = await fetch(view).then(response => response.json())
    assert.equal(first.stats.memories, 1)
    assert.equal(first.memories[0].content, '桥接合成内容')
    assert.equal(first.memories[0].hasOrigin, false)
    assert.equal((await fetch(view, { headers: { 'sec-fetch-site': 'cross-site' } })).status, 403)
    assert.equal((await fetch(view.replace(/[a-f0-9]{48}/, '0'.repeat(48)))).status, 404)
    const detail = await fetch(view.replace('/starmap/view?catalog=1', '/starmap/memory?id=1')).then(response => response.json())
    assert.equal(detail.memory.content, '桥接合成内容')
    const health = await fetch(url.origin + '/healthz').then(response => response.json())
    assert.equal(Object.hasOwn(health, 'bridgeUrl'), false)
    assert.equal((await fetch(url.origin + '/api/starmap/view?catalog=1').then(response => response.json())).memories[0].content, '合成记忆，不连接真实桥接')
    writer.exec("INSERT INTO memories VALUES(2,11,'owner','航海','下一颗星',2,0,0);")
    writer.exec('CREATE TABLE cetvia_chat_stars(memory_id INTEGER UNIQUE); INSERT INTO cetvia_chat_stars VALUES (2),(1);')
    const second = await fetch(view + '&revision=' + first.page.revision).then(response => response.json())
    assert.equal(second.page.total, 2)
    assert.deepEqual(second.memories.map(row => [row.id, row.hasOrigin]), [[2,true],[1,false]])
    assert.notEqual(second.page.revision, first.page.revision)
  } finally { writer.close(); await manager.close() }
})

test('an already-running matching star service is reused and never stopped', async t => {
  const f = await fixture(t)
  const { startStarmapServer } = await import(pathToFileURL(path.join(source, 'cetviabridge/starmap/starmap-serve.mjs')).href)
  const external = await startStarmapServer({ port: 0, dbPath: path.join(f.local, 'memory.db') })
  try {
    const manager = f.manager({ port: external.port, forkImpl() { assert.fail('must not spawn') } })
    const opened = await manager.open()
    assert.equal(opened.ok, true)
    assert.equal(opened.owned, false)
    assert.equal(await manager.stop(), true)
    assert.equal(await manager.close(), true)
    assert.equal((await fetch(new URL(external.url).origin + '/healthz')).status, 200)
  } finally { await external.close() }
})

test('an occupied unrelated listener is reported without spawning, stopping or taking ownership', async t => {
  const f = await fixture(t)
  const listener = createServer((_request, response) => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ok: true, dbPath: path.join(f.root, 'someone-else', 'memory.db') })))
  f.servers.push(listener)
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve))
  const manager = f.manager({ port: listener.address().port, forkImpl() { assert.fail('must not spawn') } })
  const opened = await manager.open()
  assert.equal(opened.ok, false)
  assert.equal(opened.code, 'CETVIA_STARMAP_PORT_BUSY')
  assert.equal((await manager.status()).owned, false)
  assert.equal(await manager.close(), true)
  assert.equal((await fetch('http://127.0.0.1:' + listener.address().port)).status, 200)
})

test('quitting during startup stops only the new child and leaves no listener', async t => {
  const f = await fixture(t)
  const manager = f.manager()
  const launching = manager.open()
  const stopping = manager.close()
  const result = await launching
  assert.equal(result.ok, false)
  assert.equal(result.code, 'CETVIA_STARMAP_CLOSED')
  assert.equal(await stopping, true)
  assert.equal((await manager.status()).owned, false)
})
