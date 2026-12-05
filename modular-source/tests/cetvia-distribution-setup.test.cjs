const assert = require('node:assert/strict')
const fs = require('node:fs')
const { createServer } = require('node:http')
const path = require('node:path')
const test = require('node:test')
const { createDistributionSetup } = require('../electron/cetvia-distribution-setup.cjs')

function fixture(t) {
  const parent = fs.realpathSync.native(__dirname)
  const directory = fs.mkdtempSync(path.join(parent, 'distribution-setup-fixture-'))
  t.after(() => {
    assert.equal(path.dirname(fs.realpathSync.native(directory)), parent)
    fs.rmSync(directory, { recursive: true, force: true })
  })
  const safeStorage = {
    isEncryptionAvailable: () => true,
    encryptString: key => Buffer.from([...key].reverse().join('')),
    decryptString: data => [...data.toString()].reverse().join(''),
  }
  const getLegacy = () => ({ completed: false, existingInstallation: false })
  return { directory, create(overrides) {
    return createDistributionSetup({ directory, safeStorage, getLegacy,
      getMemory: async () => ({ status: () => ({ count: 0 }) }),
      getGateway: async () => ({ ok: true, mode: 'bundled', tools: 3 }),
      ...overrides,
    })
  } }
}

test('sends a connection check and chat to a local model, resumes encrypted credentials for the same server, and saves progress', async t => {
  const f = fixture(t)
  const requests = []
  const server = createServer(async (request, response) => {
    const chunks = []
    for await (const chunk of request) chunks.push(chunk)
    requests.push({ url: request.url, authorization: request.headers.authorization,
      ...JSON.parse(Buffer.concat(chunks).toString()),
    })
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ choices: [{ message: { content: '测试回复' } }] }))
  })
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).on('error', reject))
  t.after(() => new Promise(resolve => server.close(resolve)))
  const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1'
  const apiKey = 'test-mock-key'
  let setup = f.create()
  assert.equal(setup.state().distributionSetup, true)
  await assert.rejects(setup.advance({ step: 'check' }), /前面的设置/)
  await setup.advance({ step: 'model', baseUrl, model: 'test-model', apiKey })
  await setup.advance({ step: 'check' })
  await setup.advance({ step: 'memory' })
  await setup.advance({ step: 'persona', name: '测试伙伴', template: 'custom', instructions: '说话简洁。' })
  setup = f.create()
  assert.deepEqual(setup.state().savedPersona, { name: '测试伙伴', template: 'custom', instructions: '说话简洁。' })
  assert.deepEqual(setup.state().savedModel, { baseUrl, model: 'test-model', hasApiKey: true })
  assert.equal(fs.readFileSync(path.join(f.directory, 'setup-draft.json'), 'utf8').includes(apiKey), false)
  await setup.advance({ step: 'model', baseUrl: baseUrl + '/changed', model: 'test-model', apiKey: '' })
  assert.equal(requests.at(-1).authorization, undefined)
  await setup.advance({ step: 'model', baseUrl, model: 'test-model', apiKey })
  await setup.advance({ step: 'model', baseUrl: baseUrl + '/', model: 'test-model', apiKey: '' })
  assert.equal(requests.at(-1).authorization, 'Bearer ' + apiKey)
  assert.equal(requests.at(-1).url, '/v1/chat/completions')
  assert.equal((await setup.advance({ step: 'chat', prompt: '你好' })).message, '测试回复')
  assert.equal(requests.at(-1).messages[0].content.includes('你的名字是测试伙伴'), true)
  assert.equal(setup.save().providerChat, true)
  assert.equal(f.create().state().completed, true)
  assert.equal((await setup.chat([{ role: 'user', content: '继续聊' }])).message, '测试回复')
})

test('uses the old setup path for existing installations and bypasses setup in external mode', t => {
  const f = fixture(t)
  const legacy = f.create({ getLegacy: () => ({ completed: false, existingInstallation: true }) })
  assert.equal(legacy.state().distributionSetup, false)
  assert.equal(legacy.state().completed, false)
  fs.writeFileSync(path.join(f.directory, 'settings.json'), JSON.stringify({ toolsMode: 'external' }))
  assert.equal(f.create().state().distributionSetup, false)
  assert.equal(f.create().state().completed, true)
})

test('a selected capability calls only its advertised action, with edited arguments and actual output', async t => {
  const f = fixture(t)
  fs.writeFileSync(path.join(f.directory, 'settings.json'), JSON.stringify({ onboarded: true, modelProvider: {
    baseUrl: 'http://127.0.0.1:1234/v1', model: 'test', encryptedKey: '',
  } }))
  const seen = []
  const calls = []
  let name = 'dy_search'
  const api = f.create({ fetchImpl: async (_url, request) => {
    seen.push(JSON.parse(request.body))
    return Response.json({ choices: [{ message: { tool_calls: [{ function: { name, arguments: '{"query":"海豚","limit":2}' } }] } }] })
  }, getTrials: async () => ({
    select: async ref => {
      assert.equal(ref.id, 'douyin')
      return [{ name: 'dy_search', description: '搜索', parameters: { type: 'object' } }]
    },
    run: async (_, chosen, args) => { calls.push({ chosen, args }); return { message: '合成视频标题', tool: chosen } },
  }) })
  const input = { history: [{ role: 'user', content: '帮我找两条海豚视频' }], ability: { id: 'douyin' } }
  assert.equal((await api.chat(input)).message, '合成视频标题')
  assert.deepEqual(calls, [{ chosen: 'dy_search', args: { query: '海豚', limit: 2 } }])
  assert.deepEqual(seen[0].tools.map(t => t.function.name), ['dy_search'])
  name = 'other'
  await assert.rejects(api.chat(input), /动作不可用/)
  assert.equal(calls.length, 1)
})
