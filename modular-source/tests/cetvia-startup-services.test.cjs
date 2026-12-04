const assert = require('node:assert/strict')
const test = require('node:test')
const { createStartupServices } = require('../electron/cetvia-startup-services.cjs')

test('application readiness starts one star process independent of page navigation', async () => {
  const gate = Promise.withResolvers()
  let opens = 0; let closes = 0; const reports = []
  const lifecycle = createStartupServices({ memory: gate.promise,
    starmap: { open: async () => { opens++; return { ok: true, owned: true } }, close: async () => { closes++; return true } },
    report: result => reports.push(result) })
  const first = lifecycle.start()
  assert.equal(first, lifecycle.start())
  assert.equal(opens, 0)
  gate.resolve({})
  assert.equal((await first).ok, true)
  assert.equal(opens, 1)
  assert.equal((await lifecycle.start()).ok, true)
  assert.equal(opens, 1)
  await lifecycle.close(); await lifecycle.close()
  assert.equal(closes, 1)
  assert.equal(reports.length, 1)
})

test('quit before memory initialization prevents a late child from being started', async () => {
  const gate = Promise.withResolvers()
  let opens = 0
  const lifecycle = createStartupServices({ memory: gate.promise,
    starmap: { open: async () => { opens++; return { ok: true } }, close: async () => true } })
  const pending = lifecycle.start()
  assert.equal(await lifecycle.close(), true)
  gate.resolve({})
  assert.equal((await pending).code, 'CETVIA_CLOSING')
  assert.equal(opens, 0)
  assert.equal((await lifecycle.start()).code, 'CETVIA_CLOSING')
})

test('a timed-out stop can be retried without allowing another startup', async () => {
  let stops = 0
  const lifecycle = createStartupServices({ memory: Promise.resolve({}),
    starmap: { open: async () => { assert.fail('closed services must not reopen') },
      close: async () => ++stops > 1 } })
  const first = lifecycle.close()
  assert.equal(lifecycle.close(), first)
  assert.equal(await first, false)
  assert.equal((await lifecycle.start()).code, 'CETVIA_CLOSING')
  assert.equal(await lifecycle.close(), true)
  assert.equal(await lifecycle.close(), true)
  assert.equal(stops, 2)
})

test('startup service failure is reported without rejecting app initialization', async () => {
  const lifecycle = createStartupServices({ memory: Promise.resolve({}),
    starmap: { open: async () => { throw Error('fixture failure') }, close: async () => false } })
  assert.equal((await lifecycle.start()).code, 'CETVIA_STARMAP_START_FAILED')
  assert.equal(await lifecycle.close(), false)
})
