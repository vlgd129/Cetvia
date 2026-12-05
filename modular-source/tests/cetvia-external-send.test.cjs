const assert = require('node:assert/strict')
const { createHash, randomUUID } = require('node:crypto')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { existsSync } = require('node:fs')
const fs = require('node:fs/promises')
const { createServer } = require('node:http')
const path = require('node:path')
const test = require('node:test')
const { crc32, deflateSync } = require('node:zlib')
const { createExternalSender, readExternalAccess, readExternalImage } = require('../electron/cetvia-external-send.cjs')

const root = path.resolve(__dirname, '..')
const temp = existsSync(path.join(root, 'manifest.json'))
  ? path.join(root, 'local', 'test-runs')
  : path.resolve(root, '..', '..', 'temp')
const senderId = '800010'
const peer = '800020'
const group = '800030'
const consoleToken = 'fixture-console-token-only'
const maxImage = 10 * 1024 * 1024
const gif = Buffer.from('47494638396101000100800000000000ffffff21f90400010000002c000000000100010000020244010021f90400010000002c00000000010001000002024401003b', 'hex')

function pngAtSize(size) {
  function chunk(type, body) {
    const data = Buffer.alloc(12 + body.length)
    data.writeUInt32BE(body.length, 0)
    data.write(type, 4)
    body.copy(data, 8)
    data.writeUInt32BE(crc32(data.subarray(4, data.length - 4)), data.length - 4)
    return data
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(1, 0)
  header.writeUInt32BE(1, 4)
  header[8] = 8
  header[9] = 6
  const blocks = [
    Buffer.from('89504e470d0a1a0a', 'hex'),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(Buffer.alloc(5))),
    chunk('IEND', Buffer.alloc(0)),
  ]
  blocks.splice(2, 0, chunk('vpAg', Buffer.alloc(size - blocks.reduce((total, data) => total + data.length, 0) - 12)))
  return Buffer.concat(blocks)
}

function input(options = {}) {
  return { kind: 'private', targetId: peer, requestId: randomUUID(), text: '测试图片说明', bytes: gif, ...options }
}
function options(origin, overrides = {}) {
  return { origin, consoleToken, expectedSelf: senderId,
    privateTargets: [peer], groupTargets: [group], ...overrides }
}

async function fixture(t, behavior = {}) {
  const trace = []
  const delivered = new Map()
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    const item = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams),
      agent: req.headers['x-agent-token'], console: req.headers['x-console-token'] }
    trace.push(item)
    const respond = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body))
    }
    if (item.console !== consoleToken) return respond(401, { ok: false, error: 'fixture response secret' })
    if (item.path === '/api/panel/conn' && item.method === 'GET') {
      if (behavior.redirect) {
        res.writeHead(302, { location: '/should-not-be-followed' })
        return res.end()
      }
      return respond(200, {
        ok: true, bridge: true, snowluma: { connected: true, selfUserId: behavior.self ?? senderId },
      })
    }
    if (item.path === '/api/send/verify' && item.method === 'GET') {
      if (behavior.legacy) return respond(404, { ok: false })
      if (item.agent !== undefined) return respond(403, { ok: false })
      if (item.query.messageId === '0') return respond(400, {
        ok: false, error: behavior.wrongProbe ? 'unrelated error' : 'messageId 必须是整数',
      })
      const record = delivered.get(item.query.messageId)
      if (!record || behavior.notFound) return respond(200, { ok: false, found: false })
      const segments = record.segments.map(segment => {
        if (segment.type === 'image' && behavior.missingImage) return { type: 'image' }
        if (segment.type === 'text' && behavior.wrongCaption) return { type: 'text', text: '别的消息' }
        return segment
      })
      return respond(200, {
        ok: true, found: true, messageId: behavior.wrongMessageId ? '-999' : item.query.messageId,
        senderId: Number(behavior.wrongSender ? '800099' : senderId), time: 1795914000,
        ...(record.kind === 'group' && !behavior.noGroupId ? { groupId: Number(behavior.wrongTarget ? '800099' : record.targetId) } : {}),
        segments,
      })
    }
    if (['/api/send/private', '/api/send/group'].includes(item.path) && item.method === 'POST') {
      if (item.agent !== undefined) return respond(403, { ok: false })
      const chunks = []
      for await (const data of req) chunks.push(data)
      item.body = JSON.parse(Buffer.concat(chunks))
      const kind = item.path.endsWith('private') ? 'private' : 'group'
      const targetId = item.body[kind === 'private' ? 'userId' : 'groupId']
      if (!targetId || !item.body.message) {
        return respond(400, { ok: false, error: '目标 id 和 message 不能为空' })
      }
      if (behavior.denied) return respond(403, { ok: false, error: 'fixture mode restriction' })
      if (behavior.rejected) return respond(400, { ok: false, error: 'fixture validation error' })
      item.imageBytes = item.body.imagePath ? await fs.readFile(item.body.imagePath) : null
      item.imageMode = item.body.imagePath ? (await fs.stat(item.body.imagePath)).mode : null
      if (behavior.drop) { req.socket.destroy(); return }
      if (behavior.upstreamError) return respond(502, { ok: false, error: 'fixture upstream outcome' })
      const segments = []
      if (item.body.replyToMessageId) segments.push({ type: 'reply', text: null, file: null })
      if (item.body.message) {
        const message = item.body.message.startsWith('"') ? JSON.parse(item.body.message) : item.body.message
        segments.push({ type: 'text', text: message.replace(/\[CQ:/gi, '[CQ：'), file: null })
      }
      if (item.imageBytes) segments.push({ type: 'image', text: null, file: 'fixture-file.gif' })
      const messageId = '-47' + delivered.size
      delivered.set(messageId, { kind, targetId, segments })
      const receiptId = behavior.noId ? null : Number(messageId)
      const key = kind + ':' + (behavior.wrongReceiptKey ? '800099' : targetId)
      return respond(200, { ok: true, key, sent: 1, failed: 0, messageId: receiptId })
    }
    return respond(404, { ok: false })
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  return { origin: 'http://127.0.0.1:' + server.address().port, trace }
}

async function directory(t) {
  await fs.mkdir(temp, { recursive: true })
  const parent = await fs.realpath(temp)
  const root = await fs.mkdtemp(path.join(parent, 'cetvia-external-test-'))
  t.after(async () => {
    const found = await fs.realpath(root)
    assert.equal(path.dirname(found), parent)
    assert.match(path.basename(found), /^cetvia-external-test-[a-z0-9]+$/i)
    const outbox = path.join(found, 'local', 'media-outbox')
    for (const file of await fs.readdir(outbox).catch(() => [])) await fs.chmod(path.join(outbox, file), 0o600)
    await fs.rm(found, { force: true, recursive: true, maxRetries: 3 })
  })
  return root
}

test('accepts exactly 10 MiB image and same-message caption on a configured group', async t => {
  const { sender, trace } = await imagePathSetup(t)
  const bytes = pngAtSize(maxImage)
  assert.deepEqual(await sender.send(input({ kind: 'group', targetId: group, bytes })), {
    status: 'confirmed', messageId: '-470', serverConfirmed: true, proof: 'providerTarget',
  })
  const post = trace.find(item => item.method === 'POST')
  assert.equal(post.body.groupId, group)
  assert.equal(post.body.userId, undefined)
  assert.equal(post.body.message, '测试图片说明')
  assert.equal(path.extname(post.body.imagePath), '.png')
  const sample = post.imageBytes
  assert.equal(sample.length, maxImage)
  assert.equal(createHash('sha256').update(sample).digest('hex'), createHash('sha256').update(bytes).digest('hex'))
  assert.equal((await sender.send(input({ bytes: Buffer.alloc(maxImage + 1) }))).code, 'CETVIA_MEDIA_TOO_LARGE')
  assert.equal(trace.filter(item => item.method === 'POST').length, 1)
})

test('old bridge, wrong auth or bot, redirects and disallowed targets fail before POST', async t => {
  for (const [caseName, behavior, expected, probesVerify] of [
    ['legacy', { legacy: true }, 'CETVIA_EXTERNAL_MEDIA_UNSUPPORTED', true],
    ['wrong probe response', { wrongProbe: true }, 'CETVIA_EXTERNAL_MEDIA_UNSUPPORTED', true],
    ['mismatch', { self: '800099' }, 'CETVIA_EXTERNAL_ACCOUNT_UNVERIFIED'],
    ['redirect', { redirect: true }, 'CETVIA_EXTERNAL_BRIDGE_UNAVAILABLE'],
    ['wrong token', {}, 'CETVIA_EXTERNAL_AUTH_FAILED'],
  ]) await t.test(caseName, async sub => {
    const access = caseName === 'wrong token' ? { consoleToken: 'fixture-incorrect-token' } : undefined
    const { sender, trace, localMediaDir } = await imagePathSetup(sub, behavior, access)
    assert.equal((await sender.send(input())).code, expected)
    assert.deepEqual(trace.map(item => item.path), probesVerify ? ['/api/panel/conn', '/api/send/verify'] : ['/api/panel/conn'])
    assert.ok(trace.every(item => item.method === 'GET'))
    await assert.rejects(fs.stat(localMediaDir), { code: 'ENOENT' })
  })
  const { origin, trace } = await fixture(t)
  const denied = createExternalSender({ getAccess: () => options(origin) })
  assert.equal((await denied.send(input({ targetId: '800999' }))).code, 'CETVIA_EXTERNAL_TARGET_NOT_ALLOWED')
  assert.equal((await denied.send(input({ expectedSelf: '800999' }))).code, 'CETVIA_EXTERNAL_NOT_CONFIGURED')
  assert.equal((await denied.send(input({ bytes: Buffer.from('<svg>') }))).code, 'CETVIA_MEDIA_INVALID')
  const foreign = createExternalSender({ getAccess: () => options('https://127.0.0.1:3200'), fetchImpl() { assert.fail('must not fetch') } })
  assert.equal((await foreign.send(input())).code, 'CETVIA_EXTERNAL_NOT_CONFIGURED')
  assert.deepEqual(trace, [])
})

test('disabling QQ during external preflight prevents a queued write', async t => {
  const { origin, trace } = await fixture(t)
  let enabled = true
  const sender = createExternalSender({ getAccess: () => options(origin), isEnabled: () => enabled,
    async fetchImpl(url, options) {
      const response = await fetch(url, options)
      if (new URL(url).pathname === '/api/send/verify') enabled = false
      return response
    } })
  assert.equal((await sender.send(input({ bytes: undefined }))).code, 'CETVIA_QQ_TOOLS_DISABLED')
  assert.deepEqual(trace.map(item => item.method), ['GET', 'GET'])
})

test('loads explicitly configured canonical files without exposing credentials in receipt', async t => {
  const folder = await directory(t)
  const local = path.join(folder, 'local')
  const productionConfigFixture = path.join(folder, 'config.json')
  const state = path.join(folder, 'state')
  const tokenFile = path.join(state, 'console-token')
  const settings = path.join(local, 'cetvia-config.json')
  const senderOptions = path.join(local, 'qq-external-send.json')
  await Promise.all([fs.mkdir(local), fs.mkdir(state)])
  const { origin } = await fixture(t)
  await Promise.all([
    fs.writeFile(productionConfigFixture, '{"consoleToken":""}'),
    fs.writeFile(tokenFile, consoleToken),
    fs.writeFile(settings, JSON.stringify({ mode: 'existing-bridge', existingBridge: {
      origin, bridgeConfig: productionConfigFixture, key: 'private:' + peer,
    } })),
    fs.writeFile(senderOptions, JSON.stringify({ expectedSelf: senderId, groupTargets: [group] })),
  ])
  assert.deepEqual(await readExternalAccess({ local }), options(origin))
  assert.equal((await readExternalAccess({ local, expectedSelf: senderId })).expectedSelf, senderId)
  await assert.rejects(readExternalAccess({ local, fallbackOrigin: 'http://127.0.0.1:55000' }), { code: 'CETVIA_EXTERNAL_NOT_CONFIGURED' })
  const alias = path.join(local, 'other.secret')
  await fs.link(tokenFile, alias)
  await assert.rejects(readExternalAccess({ local, consoleTokenFile: alias }), { code: 'CETVIA_EXTERNAL_NOT_CONFIGURED' })
})

function runCli(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'scripts', 'test-cetvia-022.mjs'), ...args], {
      windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stdout.on('data', data => { stdout += data })
    child.stderr.on('data', data => { stderr += data })
    child.on('error', reject)
    child.on('close', code => resolve({ code, stdout, stderr }))
  })
}

async function imagePathSetup(t, behavior, access) {
  const { origin, trace } = await fixture(t, behavior)
  const folder = await directory(t)
  const local = path.join(folder, 'local')
  await fs.mkdir(local)
  const localMediaDir = path.join(local, 'media-outbox')
  const sender = createExternalSender({ getAccess: () => options(origin, access), localMediaDir })
  return { origin, trace, folder, local, localMediaDir, sender }
}

test('imagePath uses console auth, one private POST, original GIF bytes and OneBot receipt readback', async t => {
  const { sender, trace, localMediaDir } = await imagePathSetup(t)
  const request = input({ text: '"图文说明 [cq:example]"', replyToMessageId: -18 })
  assert.deepEqual(await sender.check(request), { status: 'ready', imageValidated: true, profile: 'imagePath' })
  assert.deepEqual(trace.map(item => item.method + ' ' + item.path), ['GET /api/panel/conn', 'GET /api/send/verify'])
  await assert.rejects(fs.stat(localMediaDir), { code: 'ENOENT' })
  const first = sender.send(request)
  const duplicate = sender.send(request)
  const outcome = await first
  assert.deepEqual(outcome, { status: 'confirmed', messageId: '-470', serverConfirmed: true, proof: 'scopedBySentReceipt' })
  assert.deepEqual(await duplicate, outcome)
  const [probe, post, readback] = trace.slice(3)
  assert.deepEqual(probe.query, { messageId: '0' })
  assert.equal(post.path, '/api/send/private')
  assert.equal(path.dirname(post.body.imagePath), localMediaDir)
  assert.match(path.basename(post.body.imagePath), /^[a-f0-9-]+\.gif$/)
  assert.deepEqual(post.body, { userId: peer, message: JSON.stringify(request.text), imagePath: post.body.imagePath, replyToMessageId: '-18' })
  assert.deepEqual(post.imageBytes, gif)
  assert.equal(post.imageMode & 0o222, 0)
  assert.deepEqual(readback.query, { messageId: '-470' })
  assert.ok(trace.every(item => item.agent === undefined && item.console === consoleToken))
  assert.equal(trace.filter(item => item.method === 'POST').length, 1)
  assert.deepEqual(await fs.readdir(localMediaDir), [])
})

test('imagePath readback checks ID, sender, optional group and image without re-sending', async t => {
  for (const [name, behavior, status, proof, code] of [
    ['matching group', {}, 'confirmed', 'providerTarget'],
    ['group omitted', { noGroupId: true }, 'confirmed', 'scopedBySentReceipt'],
    ['wrong group', { wrongTarget: true }, 'confirmed'],
    ['wrong sender', { wrongSender: true }, 'confirmed'],
    ['wrong ID', { wrongMessageId: true }, 'confirmed'],
    ['missing picture', { missingImage: true }, 'confirmed'],
    ['wrong caption', { wrongCaption: true }, 'confirmed'],
    ['not found', { notFound: true }, 'confirmed'],
    ['no send ID', { noId: true }, 'unknown'],
    ['wrong sent target', { wrongReceiptKey: true }, 'unknown'],
    ['response lost', { drop: true }, 'unknown'],
    ['upstream failure', { upstreamError: true }, 'unknown'],
    ['denied', { denied: true }, 'rejected', undefined, 'CETVIA_EXTERNAL_AUTH_OR_SCOPE'],
    ['rejected', { rejected: true }, 'rejected', undefined, 'CETVIA_EXTERNAL_BRIDGE_REJECTED'],
  ]) await t.test(name, async sub => {
    const { sender, trace, localMediaDir } = await imagePathSetup(sub, behavior)
    const request = input({ kind: 'group', targetId: group })
    const result = await sender.send(request)
    assert.equal(result.status, status)
    assert.equal(result.serverConfirmed, Boolean(proof))
    assert.equal(result.proof, proof)
    assert.equal(result.code, status === 'unknown' ? 'CETVIA_EXTERNAL_SEND_UNKNOWN' : code)
    assert.deepEqual(await sender.send(request), result)
    assert.doesNotMatch(JSON.stringify(result), /fixture|base64/)
    const sent = trace.filter(item => item.method === 'POST')
    assert.equal(sent.length, 1)
    assert.equal(sent[0].body.groupId, group)
    assert.deepEqual(await fs.readdir(localMediaDir), proof || status === 'rejected' ? [] : [path.basename(sent[0].body.imagePath)])
  })
})

test('imagePath preserves a blank caption and reports that the bridge requires one', async t => {
  const { sender, trace, localMediaDir } = await imagePathSetup(t)
  const request = input({ text: '' })
  const result = await sender.send(request)
  assert.deepEqual(result, { status: 'rejected', code: 'CETVIA_EXTERNAL_IMAGE_CAPTION_REQUIRED', serverConfirmed: false })
  assert.deepEqual(await sender.send(request), result)
  const sent = trace.filter(item => item.method === 'POST')
  assert.equal(sent.length, 1)
  assert.equal('message' in sent[0].body, false)
  assert.deepEqual(await fs.readdir(localMediaDir), [])
})

test('CLI verifies current console-only interface, preserves original bytes and claims one send', async t => {
  const { origin, trace, folder, local } = await imagePathSetup(t)
  const picture = path.join(folder, 'picture.gif')
  const consoleFile = path.join(folder, 'console.secret')
  const captionFile = path.join(folder, 'caption.txt')
  const receipt = path.join(folder, 'receipt.jsonl')
  await Promise.all([fs.writeFile(picture, gif), fs.writeFile(consoleFile, consoleToken), fs.writeFile(captionFile, '小鲸图文')])
  const { mime, bytes } = await readExternalImage(picture)
  assert.equal(mime, 'image/gif')
  assert.deepEqual(bytes, gif)
  const sha256 = createHash('sha256').update(gif).digest('hex')
  const args = ['--origin', origin, '--expected-self', senderId, '--peer', peer, '--image', picture,
    '--console-token-file', consoleFile, '--local', local, '--text-file', captionFile, '--expected-sha256', sha256]
  const plan = await runCli(['--check', ...args])
  assert.equal(plan.code, 0)
  assert.equal(JSON.parse(plan.stdout).profile, 'imagePath')
  assert.ok(trace.every(item => item.method === 'GET'))
  const sent = await runCli(['--send', ...args, '--receipt-file', receipt])
  assert.equal(sent.code, 0, sent.stdout)
  assert.equal(JSON.parse(sent.stdout).proof, 'scopedBySentReceipt')
  const duplicate = await runCli(['--send', ...args, '--receipt-file', receipt])
  assert.equal(duplicate.code, 2)
  assert.equal(JSON.parse(duplicate.stdout).code, 'CETVIA_CLI_ALREADY_CLAIMED')
  const posts = trace.filter(item => item.method === 'POST')
  assert.equal(posts.length, 1)
  assert.deepEqual(posts[0].imageBytes, gif)
  assert.equal(posts[0].body.message, '小鲸图文')
  const receiptText = await fs.readFile(receipt, 'utf8')
  const [intent, outcome] = receiptText.trim().split('\n').map(JSON.parse)
  assert.equal(intent.state, 'claimed')
  assert.equal(outcome.requestId, intent.requestId)
  assert.equal(outcome.imageSha256, sha256)
  assert.doesNotMatch(receiptText + sent.stdout + duplicate.stdout, /fixture-|base64|picture\.gif/)
})
