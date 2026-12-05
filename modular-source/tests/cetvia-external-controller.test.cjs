const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const { createExternalController } = require('../electron/cetvia-external-controller.cjs')

async function fixture(t) {
  const parent = path.resolve(__dirname, '../../..', 'temp')
  const root = await fs.mkdtemp(path.join(parent, 'cetvia-external-controller-'))
  const local = path.join(root, 'local')
  await fs.mkdir(local)
  t.after(async () => {
    assert.equal(path.dirname(await fs.realpath(root)), parent)
    await fs.rm(root, { recursive: true, force: true })
  })
  await fs.writeFile(path.join(local, 'cetvia-config.json'), JSON.stringify({ mode: 'existing-bridge',
    existingBridge: { key: 'private:88002' } }))
  let calls = 0
  const options = { local, readImage: async () => ({ bytes: Buffer.from('image bytes fixture') }),
    selectFile: async () => path.join(root, 'picture.png'),
    sender: { send: async () => { calls++; return { status: 'unknown', serverConfirmed: false } } } }
  const controller = createExternalController(options)
  const input = { kind: 'private', targetId: '88002', text: 'fixture-text-not-in-ledger', requestId: 'fixture-request-001' }
  return { controller, options, input, local, calls: () => calls }
}

test('external settings restrict targets without exposing an extra credential selector', async t => {
  const { controller } = await fixture(t)
  assert.deepEqual(controller.settings(), { expectedSelf: '', privateTargets: ['88002'], groupTargets: [] })
  assert.equal(controller.configure({ expectedSelf: '88001', privateTargets: ['88002'], groupTargets: [] }).ok, true)
  assert.equal(controller.pickToken, undefined)
  assert.doesNotMatch(JSON.stringify(controller.settings()), /agentToken|consoleToken/)
  assert.equal(controller.configure({ expectedSelf: '88001', privateTargets: ['file:///etc'], groupTargets: [] }).ok, false)
})

test('persisted intent prevents a second send after an unknown result or app restart', async t => {
  const { controller, options, input, local, calls } = await fixture(t)
  controller.configure({ expectedSelf: '88001', privateTargets: ['88002'], groupTargets: [] })
  const picked = await controller.pickImage()
  const first = await controller.send({ ...input, imageId: picked.result.id })
  assert.equal(first.status, 'unknown')
  assert.equal(calls(), 1)
  const restarted = createExternalController(options)
  assert.equal((await restarted.send({ ...input, imageId: picked.result.id })).status, 'unknown')
  assert.equal(calls(), 1)
  assert.equal((await restarted.send({ ...input, targetId: '88003', imageId: picked.result.id })).status, 'rejected')
  const selectedAgain = await restarted.pickImage()
  assert.equal((await restarted.send({ ...input, requestId: 'different-request-002', imageId: selectedAgain.result.id })).code,
    'CETVIA_EXTERNAL_UNRESOLVED_PREVIOUS')
  assert.equal(calls(), 1)
  const record = await fs.readFile(path.join(local, 'qq-external-receipts', input.requestId + '.json'), 'utf8')
  assert.doesNotMatch(record, /fixture-text-not-in-ledger|image bytes fixture|agentToken|base64/)
})

test('a dispatch exception keeps the claim and consumes the selection without another call', async t => {
  const { options, input } = await fixture(t)
  let sends = 0
  const controller = createExternalController({ ...options, sender: { async send() { sends++; throw Error('secret upstream text') } } })
  controller.configure({ expectedSelf: '88001', privateTargets: ['88002'], groupTargets: [] })
  const picked = await controller.pickImage()
  assert.equal((await controller.send({ ...input, imageId: picked.result.id })).status, 'unknown')
  assert.equal((await controller.send({ ...input, imageId: picked.result.id })).status, 'unknown')
  assert.equal((await controller.send({ ...input, requestId: 'fixture-request-002', imageId: picked.result.id })).status, 'rejected')
  assert.equal(sends, 1)
})

test('disabling QQ discards a pending image selection even after re-enabling', async t => {
  const { options } = await fixture(t)
  const started = Promise.withResolvers()
  const completed = Promise.withResolvers()
  const bytes = Buffer.from('discard this selection')
  const controller = createExternalController({ ...options, readImage() { started.resolve(); return completed.promise } })
  const result = controller.pickImage()
  await started.promise
  controller.clearSelection()
  completed.resolve({ bytes })
  assert.equal((await result).error, 'CETVIA_EXTERNAL_CANCELLED')
  assert.ok(bytes.every(value => value === 0))
})

test('bundled mode and unlisted recipient are refused before sender invocation', async t => {
  const { controller, local, input, calls } = await fixture(t)
  controller.configure({ expectedSelf: '88001', privateTargets: ['88002'], groupTargets: [] })
  const picked = await controller.pickImage()
  assert.equal((await controller.send({ ...input, targetId: '88003', imageId: picked.result.id })).status, 'rejected')
  await fs.writeFile(path.join(local, 'cetvia-config.json'), JSON.stringify({ mode: 'bundled' }))
  await fs.writeFile(path.join(local, 'qq-connection.json'), JSON.stringify({ mode: 'bundled' }))
  assert.equal((await controller.send({ ...input, imageId: picked.result.id })).code, 'CETVIA_EXTERNAL_MODE_REQUIRED')
  assert.equal(calls(), 0)
})
