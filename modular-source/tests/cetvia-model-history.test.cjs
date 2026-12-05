const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { createModelHistory } = require('../electron/cetvia-model-history.cjs')

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cetvia-history-'))
  t.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const profile = { current: 'one' }
  const open = () => createModelHistory(directory, () => profile.current)
  return { directory, profile, open }
}

function send(service, context, content, ask = async () => ({ ok: true, message: '模拟回复', verification: 'transient' })) {
  return service.chat({ history: [{ role: 'user', content }], turn: { ...context, id: randomUUID(), at: Date.now() } }, ask)
}

test('model history is opt-in and restores stable messages without verification tickets after reopening', async t => {
  const { directory, open } = fixture(t)
  let service = open()
  const off = service.open({ action: 'read' })
  await send(service, off, '临时对话')
  assert.deepEqual(fs.readdirSync(directory), [])
  const on = service.open({ ...off, action: 'enable' })
  const reply = await send(service, on, '保存的对话')
  assert.equal(reply.verification, 'transient')
  service = open()
  const restored = service.open({ action: 'read' })
  assert.equal(restored.enabled, true)
  assert.deepEqual(restored.messages.map(row => row.content), ['保存的对话', '模拟回复'])
  assert.equal(restored.messages[1].id, reply.answerId)
  assert.equal(restored.messages[1].at, reply.answeredAt)
  assert.ok(restored.messages.every(row => Object.keys(row).sort().join() === 'at,content,id,role'))
  await service.recover({ action: 'resume', id: 'temporary-ticket', history: { ...on, messageId: reply.answerId } },
    async () => ({ ok: true, message: '新的结果', receipt: { label: '工具记录' } }))
  assert.equal(open().open({ action: 'read' }).messages[1].content, '新的结果')
})

test('a concurrent clear invalidates in-flight turns and clearing one profile preserves other profiles', async t => {
  const { open, profile } = fixture(t)
  const service = open()
  const enable = () => service.open({ ...service.open({ action: 'read' }), action: 'enable' })
  const first = enable()
  await send(service, first, '第一个模型')
  profile.current = 'two'
  assert.equal(service.open({ action: 'read' }).enabled, false)
  await assert.rejects(send(service, first, '旧会话', () => assert.fail('stale context reached model')), /会话/)
  const second = enable()
  await send(service, second, '第二个模型')
  let resolve
  const inFlight = send(service, second, '未完成的对话', () => new Promise(yes => { resolve = yes }))
  const cleared = service.open({ ...second, action: 'clear' })
  resolve({ ok: true, message: '过期回复' })
  await assert.rejects(inFlight, /会话/)
  assert.ok(cleared.enabled)
  assert.deepEqual(open().open({ action: 'read' }).messages, [])
  await send(service, cleared, '清空后继续保存')
  service.open({ ...cleared, action: 'disable' })
  assert.equal(open().open({ action: 'read' }).enabled, false)
  profile.current = 'one'
  assert.deepEqual(service.open({ action: 'read' }).messages.map(row => row.content), ['第一个模型', '模拟回复'])
})

test('the 100-turn limit retains complete pairs and an unavailable history can still chat temporarily', async t => {
  const { open, directory } = fixture(t)
  const service = open()
  const on = service.open({ ...service.open({ action: 'read' }), action: 'enable' })
  for (let i = 0; i <= 100; i++) await send(service, on, String(i))
  const { messages } = service.open({ action: 'read' })
  assert.equal(messages.length, 200)
  assert.equal(messages[0].content, '1')
  assert.equal(messages.at(-2).content, '100')
  const file = path.join(directory, 'model-chat-history.sqlite3')
  fs.writeFileSync(file, 'invalid database')
  const volatile = service.open({ action: 'read' })
  assert.equal(volatile.volatile, true)
  assert.equal((await send(service, volatile, '只在内存')).ok, true)
  assert.equal(fs.readFileSync(file, 'utf8'), 'invalid database')
})
