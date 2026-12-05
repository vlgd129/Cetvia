const assert = require('node:assert/strict')
const test = require('node:test')
const os = require('node:os')
const path = require('node:path')
const fs = require('node:fs')
const { readChatContext } = require('../electron/cetvia-chat-context.cjs')

function example(t) {
  const parent = fs.realpathSync.native(os.tmpdir())
  const root = fs.mkdtempSync(path.join(parent, 'cetvia-context-'))
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync.native(root)), parent)
    assert.match(path.basename(root), /^cetvia-context-/)
    fs.rmSync(root, { force: true, recursive: true })
  })
  const local = path.join(root, 'local')
  function write(relative, data) {
    const file = path.join(root, relative)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data))
  }
  const settings = { mode: 'existing-bridge', existingBridge: { origin: 'http://127.0.0.1:3100', bridgeConfig: path.join(root,'bridge','config.json') } }
  write('local/cetvia-config.json', settings)
  write('bridge/config.json', { ownerQQ: '1111' })
  write('bridge/state/current-role.json', { role: '测试角色' })
  write('bridge/roles/测试角色.md','私人正文')
  return { write, opts: { local, provider: {}, readSettings: async () => settings,
    bridgeContext: async () => ({ ok:true, key:'private:1111', sessionId:'session-test' }),
    registry: async () => ({ apiVersion:1, modules:[
      { name:'测试能力', tools:['test'], enabled:true, installed:true },
      { name:'停用的能力', tools:['off'], enabled:false, installed:true },
      { name:'移除的能力', tools:['off'], enabled:true, installed:false },
    ] }),
    extensions: async () => [{name:'测试插件'}],
  } }
}

test('external chat projects the owner session and published capabilities without including role content', { skip: process.platform !== 'win32' }, async t => {
  const { opts } = example(t)
  const result = await readChatContext(opts)
  assert.equal(result.session, 'session-test')
  assert.equal(result.persona, '测试角色')
  assert.deepEqual(result.published, ['测试能力'])
  assert.deepEqual(result.plugins, ['测试插件'])
  assert.equal(result.confirmed, undefined)
  assert.ok(!JSON.stringify(result).includes('私人正文'))
  opts.bridgeContext = async () => ({ok:true, key:'private:9999', sessionId:'other-session'})
  opts.registry = async () => { throw Error('offline') }
  const mismatched = await readChatContext(opts)
  assert.equal(mismatched.session, '桥接未报告当前会话')
  assert.equal(mismatched.published, null)
})

test('bundled mode reads the local selected role and verifies the recorded session shape', async t => {
  const { opts, write } = example(t)
  opts.readSettings = async () => ({ mode:'bundled-dsh' })
  write('local/roles/伙伴.md', '合成人格')
  write('local/cetvia-session-blank.json', { sessionId:'session-1', marker:'a'.repeat(24) })
  const result = await readChatContext(opts)
  assert.equal(result.session, 'session-1')
  assert.equal(result.persona, '伙伴')
  write('local/cetvia-session-blank.json', { sessionId:'session-2' })
  assert.equal((await readChatContext(opts)).session, '尚无已记录的会话编号')
})

test('direct model mode discloses only tools offered by this draft', async () => {
  const opts = { provider: { providerChat:true, savedModel:{ model:'Local model' }, partnerName:'星河' },
    trial: async selection => { assert.equal(selection.id, 'douyin'); return [{label:'抖音搜索',name:'dy_search'}] } }
  assert.deepEqual((await readChatContext(opts)).confirmed, [])
  const result = await readChatContext(opts, {id:'douyin'})
  assert.equal(result.persona, '星河')
  assert.deepEqual(result.confirmed, ['抖音搜索'])
})

