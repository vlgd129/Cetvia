const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const { mkdir, mkdtemp, rm, writeFile } = require('node:fs/promises')
const path = require('node:path')
const test = require('node:test')
const { boundedRect, chatNavigation, createCetviaChatWindow, unlockNativeChat } = require('../electron/cetvia-chat-window.cjs')

const origin = 'http://127.0.0.1:3335'
const browserChatUrl = origin + '/chat/'
const desktopChatUrl = browserChatUrl + 'desktop'
const fixtureCode = 'A'.repeat(32)
const sessionToken = 'B'.repeat(43)
const stateUrl = origin + '/chat/api/state'
const authCheckUrl = origin + '/chat/api/avatars'
const unlockUrl = origin + '/chat/api/unlock'

async function receipt(t, code) {
  const home = path.resolve(process.env.CETVIA_TEST_TEMP || path.resolve(__dirname, '..'))
  const root = await mkdtemp(path.join(home, 'native-chat-unlock-'))
  t.after(() => {
    assert.match(path.relative(home, root), /^native-chat-unlock-[A-Za-z0-9]+$/)
    return rm(root, { recursive: true, force: true })
  })
  const local = path.join(root, 'local')
  await mkdir(local)
  const file = path.join(local, 'chat-unlock.txt')
  const setCode = value => writeFile(file, value + '\n')
  if (code) await setCode(code)
  return { root, setCode }
}

function cookieJar(initialCookie) {
  const cookies = {
    values: [],
    current: initialCookie,
    get: async ({ url }) => {
      assert.equal(url, stateUrl)
      return cookies.current ? [cookies.current] : []
    },
    set: async value => {
      cookies.current = value
      cookies.values.push(value)
    },
  }
  return cookies
}
test('chat only navigates to its own screens and hands off the exact local setup route', () => {
  assert.equal(chatNavigation(desktopChatUrl), 'chat')
  assert.equal(chatNavigation(origin + '/chat/login'), 'chat')
  assert.equal(chatNavigation(origin + '/chat/api/setup'), 'setup')
  for (const rejected of [
    origin, browserChatUrl, desktopChatUrl + '/', desktopChatUrl + '?fixture=1',
    origin + '/chat/api/setup?anything=on', origin + '/chat/login#anchor',
    'https://127.0.0.1:3335/chat/desktop', 'http://127.0.0.1:3334/chat/desktop', 'file:///D:/example',
  ]) assert.equal(chatNavigation(rejected), 'deny')
})

test('the native chat is clipped to the renderer content area', () => {
  const content = { width: 900, height: 650 }
  assert.deepEqual(boundedRect({ x: 214.1, y: 65.2, width: 1000, height: 1000 }, content),
    { x: 215, y: 66, width: 685, height: 584 })
  assert.deepEqual(boundedRect({ x: -3, y: -2, width: 7, height: 8 }, content),
    { x: 0, y: 0, width: 4, height: 6 })
  assert.equal(boundedRect({ x: 99, y: 90, width: -1, height: 12 }, content), null)
  assert.equal(boundedRect({ x: Infinity, y: 90, width: 50, height: 12 }, content), null)
  assert.equal(boundedRect(undefined, content), null)
})

test('native unlock stays in main process, posts only to loopback and scopes its HttpOnly cookie', async t => {
  const { root } = await receipt(t, fixtureCode)
  const cookies = cookieJar()
  await unlockNativeChat(root, cookies, async (url, options) => {
    assert.equal(url, unlockUrl)
    assert.equal(options.redirect, 'error')
    assert.equal(options.method, 'POST')
    assert.equal(options.headers.Origin, origin)
    assert.deepEqual(JSON.parse(options.body), { code: fixtureCode })
    return new Response('{"ok":true}', { headers: { 'set-cookie': `whale_portable_chat=${sessionToken}; Path=/chat/api/` } })
  })
  assert.deepEqual(cookies.values, [{ url: stateUrl, name: 'whale_portable_chat', path: '/chat/api/',
    value: sessionToken, httpOnly: true, sameSite: 'strict' }])
  await assert.rejects(unlockNativeChat(root, cookieJar(), () => new Response('{}', {
    headers: { 'set-cookie': 'unrelated=not-a-session' },
  })), { message: 'CETVIA_UNLOCK_FAILED' })
  assert.equal(cookies.values.length, 1)
})

test('first-run native auth waits for the local receipt and retries a temporarily unavailable worker', async t => {
  const { root, setCode } = await receipt(t)
  const write = new Promise(resolve => setTimeout(resolve, 25)).then(() => setCode(fixtureCode))
  t.after(() => write)
  let requests = 0
  await unlockNativeChat(root, cookieJar(), async (url, options) => {
    assert.equal(url, unlockUrl)
    assert.deepEqual(JSON.parse(options.body), { code: fixtureCode })
    if (++requests === 1) throw new TypeError('temporarily unavailable')
    return new Response('{}', { headers: { 'set-cookie': `whale_portable_chat=${sessionToken}; Path=/chat/api/` } })
  })
  assert.equal(requests, 2)
})

test('an expired desktop session unlocks with the rotated local receipt and avoids redundant guesses', async t => {
  const { root, setCode } = await receipt(t, fixtureCode)
  const cookies = cookieJar({ value: 'D'.repeat(43) })
  const calls = []
  const rotatedCode = 'C'.repeat(32)
  await unlockNativeChat(root, cookies, async (url, options) => {
    if (url === authCheckUrl) return new Response('{}', { status: 401 })
    const { code } = JSON.parse(options.body)
    calls.push(code)
    if (calls.length === 1) {
      await setCode(rotatedCode)
      return new Response('{}', { status: 401 })
    }
    return new Response('{}', { headers: { 'set-cookie': `whale_portable_chat=${sessionToken}; Path=/chat/api/` } })
  })
  assert.deepEqual(calls, [fixtureCode, rotatedCode])
  assert.equal(cookies.current.value, sessionToken)
})

test('valid desktop session revalidation checks authentication without requesting chat history', async () => {
  const cookies = cookieJar({ value: sessionToken })
  const urls = []
  await unlockNativeChat('D:/fixture', cookies, async (url, options) => {
    urls.push(url)
    assert.equal(options.headers.Cookie, 'whale_portable_chat=' + sessionToken)
    return new Response('{}')
  })
  assert.deepEqual(urls, [authCheckUrl])
  assert.equal(cookies.values.length, 0)
})

test('the native view stays hidden before auth and retains the loaded page when reopening', async () => {
  const host = new EventEmitter()
  host.isDestroyed = () => false
  host.getContentBounds = () => ({ width: 640, height: 480 })
  const children = []
  host.contentView = {
    children,
    addChildView: view => children.push(view),
    removeChildView: view => children.splice(children.indexOf(view), 1),
  }

  const contents = new EventEmitter()
  const urls = []
  const backgrounds = []
  let openWindow
  contents.loadURL = async url => { urls.push(url) }
  contents.executeJavaScript = async () => {}
  contents.isDestroyed = () => false
  contents.setWindowOpenHandler = handler => { openWindow = handler }
  class View {
    webContents = contents
    setBackgroundColor(color) { backgrounds.push(color) }
    setBounds() {}
    setVisible() {}
  }

  const chatSession = Object.assign(new EventEmitter(), {
    cookies: {},
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    webRequest: { onBeforeRequest() {} },
  })
  const auth = []
  const chat = createCetviaChatWindow({
    WebContentsView: View,
    session: { fromPartition: () => chatSession },
    windowForChat: () => host,
    inChatRoute: () => true,
    unlock: async () => new Promise((resolve, reject) => auth.push({ resolve, reject })),
  })
  chat.updateBounds({ x: 0, y: 0, width: 640, height: 480 })
  const input = { url: browserChatUrl, root: 'D:/fixture' }
  const first = chat.show(input)
  assert.equal(children.length, 0)
  assert.equal(urls.length, 0)
  assert.deepEqual(backgrounds, ['rgba(0, 0, 0, 0)'])
  auth[0].reject(new Error('Unavailable'))
  await assert.rejects(first, { code: 'CETVIA_UNLOCK_FAILED' })
  assert.equal(children.length, 0)
  assert.equal(urls.length, 0)

  const second = chat.show(input)
  auth[1].resolve()
  await second
  assert.equal(children.length, 1)
  assert.deepEqual(urls, [desktopChatUrl])
  const bounds = { x: 0, y: 0, width: 640, height: 480 }
  chat.hide()
  chat.updateBounds(bounds)
  assert.equal(children.length, 1)
  const reopened = chat.show(input)
  await reopened
  assert.equal(children.length, 1)
  assert.equal(auth.length, 2)
  assert.deepEqual(urls, [desktopChatUrl])

  const loginUrl = browserChatUrl + 'login'
  assert.deepEqual(openWindow({ url: loginUrl }), { action: 'deny' })
  assert.equal(urls.at(-1), loginUrl)
  let prevented = false
  contents.emit('will-navigate', { url: browserChatUrl, preventDefault() { prevented = true } })
  assert.equal(prevented, true)
  assert.equal(urls.at(-1), desktopChatUrl)
  assert.deepEqual(openWindow({ url: browserChatUrl }), { action: 'deny' })
  assert.deepEqual(urls.slice(-2), [desktopChatUrl, desktopChatUrl])
})

test('ten route round trips keep one page load, its scroll and draft with no extra auth; expired auth resumes in place', async t => {
  const host = new EventEmitter()
  host.isDestroyed = () => false
  host.getContentBounds = () => ({ width: 640, height: 480 })
  const children = []
  host.contentView = {
    children,
    addChildView: view => children.push(view),
    removeChildView: view => children.splice(children.indexOf(view), 1),
  }
  const views = []
  let completed
  class View {
    constructor() {
      const contents = this.webContents = new EventEmitter()
      contents.id = views.length + 1
      contents.loaded = []
      contents.resumes = []
      contents.destroyed = false
      contents.state = { scrollTop: 430, draft: '尚未发出的草稿', tailCursor: 'fixture:100' }
      contents.loadURL = async url => { contents.loaded.push(url) }
      contents.executeJavaScript = async source => { contents.resumes.push(source) }
      contents.isDestroyed = () => contents.destroyed
      contents.close = () => { contents.destroyed = true }
      contents.setWindowOpenHandler = () => {}
      views.push(this)
    }
    setBackgroundColor() {}
    setBounds() {}
    setVisible(value) { this.visible = value }
  }
  const chatSession = Object.assign(new EventEmitter(), {
    cookies: {},
    setPermissionCheckHandler() {},
    setPermissionRequestHandler() {},
    webRequest: { onBeforeRequest() {}, onCompleted(listener) { completed = listener } },
  })
  let active = true
  let now = 1000
  let auths = 0
  const chat = createCetviaChatWindow({
    WebContentsView: View, session: { fromPartition: () => chatSession },
    windowForChat: () => host, inChatRoute: () => active,
    unlock: async () => { auths++ }, now: () => now,
  })
  const bounds = { x: 0, y: 0, width: 640, height: 480 }
  chat.updateBounds(bounds)
  const input = { url: browserChatUrl, root: 'D:/fixture' }
  await chat.show(input)
  const contents = views[0].webContents
  const before = { ...contents.state }
  const observations = []
  for (let index = 0; index < 10; index++) {
    active = false
    chat.hide()
    assert.equal(children.length, 0)
    assert.equal(views[0].visible, false)
    now += 1000
    active = true
    chat.updateBounds(bounds)
    await chat.show(input)
    observations.push({ ...contents.state })
    assert.equal(children.length, 1)
    assert.equal(views[0].visible, true)
  }
  assert.equal(views.length, 1)
  const draftEvents = []
  const composer = { value: '原草稿', maxLength: 4000, focus() {}, setSelectionRange() {},
    dispatchEvent(event) { draftEvents.push(event.type) } }
  contents.getURL = () => desktopChatUrl
  contents.executeJavaScriptInIsolatedWorld = async (_world, [{ code }]) =>
    require('node:vm').runInNewContext(code, { Event, document: { querySelector: () => composer }, location: { href: desktopChatUrl } })
  const literal = '鲸鱼\n"月光"'
  assert.equal(await chat.addDraft(literal, false), 'occupied')
  assert.equal(composer.value, '原草稿')
  assert.equal(await chat.addDraft(literal, true), 'ok')
  assert.equal(composer.value, '原草稿\n\n' + literal)
  assert.deepEqual(draftEvents, ['input'])
  composer.readOnly = true
  assert.equal(await chat.addDraft('等待', true), 'busy')
  assert.equal(await chat.addDraft('鲸'.repeat(2001), false), 'long')
  contents.getURL = () => origin + '/chat/login'
  assert.equal(await chat.addDraft('等待', true), 'busy')
  assert.equal(auths, 1)
  assert.equal(contents.loaded.length, 1)
  assert.ok(observations.every(value => value.scrollTop === before.scrollTop && value.draft === before.draft &&
    value.tailCursor === before.tailCursor))
  t.diagnostic(JSON.stringify({ roundTrips: 10, initialPageLoads: 1, finalPageLoads: contents.loaded.length,
    initialAuthRequests: 1, finalAuthRequests: auths, retainedScroll: observations.length + '/10',
    retainedDrafts: observations.length + '/10' }))

  chat.hide()
  now += 60_000
  chat.updateBounds(bounds)
  await chat.show(input)
  assert.equal(auths, 2)
  assert.equal(contents.loaded.length, 1)
  assert.deepEqual(contents.resumes, ["window.dispatchEvent(new Event('cetvia:chat-resume'))"])

  now += 1000
  completed({ statusCode: 401, webContentsId: contents.id, url: stateUrl + '?cursor=fixture' })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(auths, 3)
  assert.equal(contents.loaded.length, 1)
  assert.equal(contents.resumes.length, 2)

  contents.emit('render-process-gone')
  chat.hide()
  now += 1000
  chat.updateBounds(bounds)
  await chat.show(input)
  assert.equal(contents.loaded.length, 2)
  await chat.show({ ...input, root: 'D:/different-fixture' })
  assert.equal(views.length, 2)
  assert.equal(contents.destroyed, true)
  assert.equal(views[1].webContents.loaded.length, 1)
})
