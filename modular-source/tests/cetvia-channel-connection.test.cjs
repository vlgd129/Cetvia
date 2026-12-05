'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { createChannelConnection } = require('../electron/cetvia-channel-connection.cjs')

const row = state => ({ state, detail: state })
function scenario({ bridgeState = 'ok', gatewayState = 'ok', dshState = 'ok', pairState = 'ready',
  canStart = true, repairWorks = true, mappedIds = ['A', 'B'] } = {}) {
  const calls = []
  const bridge = {
    async inspect() {
      calls.push('inspect')
      return { bridge: row(bridgeState), gateway: row(gatewayState), dsh: row(dshState), mappedIds }
    },
    async startBridge() {
      calls.push('bridge')
      if (canStart && repairWorks) bridgeState = 'ok'
      return canStart
    },
    async startGateway() {
      calls.push('gateway')
      if (canStart && repairWorks) gatewayState = 'ok'
      return canStart
    },
  }
  const pairing = {
    async inspect() {
      calls.push('handshake')
      return { state: pairState, total: 2, allowed: pairState === 'partial' ? 1 : pairState === 'ready' ? 2 : 0 }
    },
    async request() { calls.push('request'); return { fingerprint: 'a'.repeat(64), expiresAt: 12345 } },
  }
  const channel = createChannelConnection({ bridge, pairing, wait: async () => {},
    ensureDsh: async () => { calls.push('open'); return 'running' } })
  return { calls, execute: channel.execute }
}

test('inspection can report every fault without starting anything or generating pairing requests', async () => {
  const s = scenario({ bridgeState: 'offline', gatewayState: 'offline', dshState: 'skipped', pairState: 'missing' })
  const result = await s.execute('check')
  assert.deepEqual(s.calls, ['inspect', 'handshake'])
  assert.equal(result.ok, false)
  assert.equal(result.approvalKind, 'pair')
  assert.equal(result.checks[0].state, 'error')
})
test('healthy, partially approved sessions reconnect using the existing grant', async () => {
  const s = scenario({ pairState: 'partial' })
  const result = await s.execute('connect')
  assert.deepEqual(s.calls, ['inspect', 'handshake'])
  assert.equal(result.ok, true)
  assert.equal(result.approvalKind, 'scope')
  assert.match(result.checks.at(-1).detail, /另有 1 个/)
})
test('refused connections start only the failed services; both need to pass reinspection', async () => {
  const s = scenario({ bridgeState: 'offline', gatewayState: 'offline' })
  assert.equal((await s.execute('connect')).ok, true)
  assert.deepEqual(s.calls, ['inspect', 'bridge', 'inspect', 'gateway', 'inspect', 'handshake'])
  const failed = scenario({ gatewayState: 'offline', repairWorks: false })
  assert.equal((await failed.execute('connect')).ok, false)
  assert.equal(failed.calls.filter(c => c === 'gateway').length, 1)
})
test('auth errors and unresponsive listeners never trigger a duplicate bridge or an unsolicited re-pair', async () => {
  const s = scenario({ bridgeState: 'error', gatewayState: 'error', dshState: 'error', pairState: 'offline' })
  const result = await s.execute('connect')
  assert.equal(result.ok, false)
  assert.deepEqual(s.calls, ['inspect', 'handshake', 'open', 'inspect', 'handshake'])
  assert.equal(result.needsApproval, false)
})
test('pair requests require a missing grant; an authorized device is guided to the existing scope editor', async () => {
  const missing = scenario({ pairState: 'missing' })
  assert.equal((await missing.execute('pair')).fingerprint?.length, 64)
  for (const state of ['ready', 'scope', 'partial', 'error', 'offline']) {
    const s = scenario({ pairState: state })
    const result = await s.execute('pair')
    assert.equal(s.calls.includes('request'), false)
    if (state === 'scope' || state === 'partial') assert.equal(result.approvalKind, 'scope')
  }
})
test('simultaneous connects share one operation and other actions cannot interleave', async () => {
  const s = scenario({ bridgeState: 'offline' })
  const a = s.execute('connect')
  assert.equal(s.execute('connect'), a)
  assert.equal((await s.execute('pair')).ok, false)
  await a
  assert.equal(s.calls.filter(c => c === 'bridge').length, 1)
  assert.equal((await s.execute('check')).ok, true)
  assert.equal((await s.execute('invalid')).ok, false)
})
test('missing session catalogue never reports full connectivity or asks to change the grant', async () => {
  const s = scenario({ mappedIds: null, pairState: 'scope' })
  const result = await s.execute('check')
  assert.equal(result.ok, false)
  assert.equal(result.needsApproval, false)
})

test('opening the desktop requires no bridge or pairing and coalesces repeated clicks', async () => {
  let activations = 0
  let release
  const channel = createChannelConnection({ ensureDsh(activate) {
    assert.equal(activate, true)
    activations++
    return new Promise(resolve => { release = resolve })
  } })
  const first = channel.openDesktop()
  assert.equal(channel.openDesktop(), first)
  await Promise.resolve()
  release('activated')
  assert.deepEqual(await first, { ok: true, message: '已请 DSH 显示现有窗口。' })
  assert.equal(activations, 1)
})

test('desktop results distinguish a confirmed window from missing, pending, and failed starts; each can retry', async () => {
  const states = ['unavailable', 'pending', 'failed', new Error('failed to spawn'), 'started']
  const channel = createChannelConnection({ ensureDsh() {
    const value = states.shift()
    if (value instanceof Error) throw value
    return value
  } })
  for (const expected of [/未找到/, /窗口尚未就绪/, /启动未完成/, /启动未完成/]) {
    const result = await channel.openDesktop()
    assert.equal(result.ok, false)
    assert.match(result.message, expected)
  }
  assert.deepEqual(await channel.openDesktop(), { ok: true, message: 'DSH 窗口已打开。' })
})
