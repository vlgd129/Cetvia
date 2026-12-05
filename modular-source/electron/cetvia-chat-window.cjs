const { lstat, readFile, realpath } = require('node:fs/promises')
const path = require('node:path')
const { setTimeout: delay } = require('node:timers/promises')
const { CHAT_ORIGIN, CHAT_URL } = require('./cetvia-launcher.cjs')
const { useChatDocument, scopedMessages, historyKey } = require('./cetvia-search.cjs')

const UNLOCK_COOKIE = 'whale_portable_chat'
const SESSION_TOKEN = /^[A-Za-z0-9_-]{43}$/
const CHAT_PARTITION = 'cetvia-local-chat'
const DESKTOP_CHAT_URL = CHAT_URL + 'desktop'
const STATE_URL = CHAT_ORIGIN + '/chat/api/state'
const AUTH_CHECK_URL = CHAT_ORIGIN + '/chat/api/avatars'
const UNLOCK_URL = CHAT_ORIGIN + '/chat/api/unlock'
const UNLOCK_RETRY_MS = [0, 100, 250, 500]
const AUTH_FRESH_MS = 60_000
const AUTH_RETRY_MS = 1000
const RESUME_CHAT = "window.dispatchEvent(new Event('cetvia:chat-resume'))"

function chatNavigation(value) {
  if (value === CHAT_ORIGIN + '/chat/api/setup') return 'setup'
  if (value === DESKTOP_CHAT_URL || value === CHAT_URL + 'login') return 'chat'
  return 'deny'
}

function boundedRect(value, content) {
  if (!value || !['x', 'y', 'width', 'height'].every(key => Number.isFinite(value[key]))) return null
  const x = Math.max(0, Math.ceil(value.x))
  const y = Math.max(0, Math.ceil(value.y))
  const width = Math.min(content.width - x, Math.floor(value.width + value.x - x))
  const height = Math.min(content.height - y, Math.floor(value.height + value.y - y))
  if (width <= 0 || height <= 0) return null
  return { x, y, width, height }
}

function unlockFailure(code = 'CETVIA_UNLOCK_FAILED') {
  return Object.assign(new Error(code), { code })
}

async function readUnlockCode(root) {
  const file = path.join(root, 'local', 'chat-unlock.txt')
  const stat = await lstat(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 128 || path.relative(file, await realpath(file))) {
    throw unlockFailure('CETVIA_UNLOCK_FILE_INVALID')
  }
  const code = (await readFile(file, 'utf8')).trim()
  if (!/^[A-Za-z0-9_-]{32}$/.test(code)) throw unlockFailure('CETVIA_UNLOCK_FILE_INVALID')
  return code
}

async function unlockNativeChat(root, cookies, fetchLocal = fetch) {
  async function request(url, options) {
    let response
    try {
      response = await fetchLocal(url, {
        ...options, redirect: 'error', signal: AbortSignal.timeout(1500),
      })
      await response.body?.cancel()
    } catch {
      throw unlockFailure('CETVIA_UNLOCK_RETRY')
    }
    if (response.status >= 500) throw unlockFailure('CETVIA_UNLOCK_RETRY')
    return response
  }

  let rejectedCode
  for (const pause of UNLOCK_RETRY_MS) {
    if (pause) await delay(pause)
    try {
      const [current] = await cookies.get({ url: STATE_URL, name: UNLOCK_COOKIE })
      if (current && SESSION_TOKEN.test(current.value)) {
        const state = await request(AUTH_CHECK_URL, { headers: { Cookie: UNLOCK_COOKIE + '=' + current.value } })
        if (state.status === 200) return
        if (state.status !== 401) throw unlockFailure()
      }
      const code = await readUnlockCode(root)
      // A restarting worker can briefly serve requests with its previous code.
      // Wait for the receipt to change without spending the server's attempts.
      if (code === rejectedCode) continue
      const response = await request(UNLOCK_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: CHAT_ORIGIN },
        body: JSON.stringify({ code }),
      })
      if (response.status === 401) {
        rejectedCode = code
        continue
      }
      const value = new RegExp('^' + UNLOCK_COOKIE + '=([A-Za-z0-9_-]{43});').exec(response.headers.get('set-cookie') ?? '')?.[1]
      if (response.status !== 200 || !value) throw unlockFailure()
      await cookies.set({
        url: STATE_URL, name: UNLOCK_COOKIE, path: '/chat/api/', value, httpOnly: true, sameSite: 'strict',
      })
      const [installed] = await cookies.get({ url: STATE_URL, name: UNLOCK_COOKIE })
      if (installed?.value !== value || installed.httpOnly !== true) throw unlockFailure()
      return
    } catch (error) {
      if (!['ENOENT', 'EBUSY', 'EPERM', 'EACCES', 'CETVIA_UNLOCK_RETRY'].includes(error?.code)) throw error
    }
  }
  throw unlockFailure()
}

function createCetviaChatWindow({
  WebContentsView, session, windowForChat, inChatRoute, onSetup, onSetupUnavailable, unlock = unlockNativeChat,
  onStatus = () => {}, onKeyInput = () => {}, now = Date.now,
}) {
  let current
  let bounds
  let chatSession
  let glass
  let status = null

  function clearStatus() {
    if (!status) return
    status = null
    onStatus(null)
  }

  function applyGlass(target) {
    if (!glass || !target?.ready || target.view.webContents.isDestroyed()) return
    const { tint, opacity, blur, transparent, motion } = glass
    const style = `:root[data-appearance="ocean"] {
        --width: 810px;
        --accent: #abe5de;
        --accent-hover: #c3f2eb;
        --line: rgb(174 211 225 / .22);
        --muted: #b6ced8;
        --ocean-glass: color-mix(in srgb, ${tint} ${opacity * 100}%, transparent);
        --chat-backdrop: ${blur ? `blur(${blur}px) saturate(112%)` : 'none'};
        --chat-gutter: clamp(14px, 3.5vw, 40px);
      }
      html[data-appearance="ocean"] :is(.messages, .notice, .composer-wrap) {
        width: min(var(--width), calc(100% - 2 * var(--chat-gutter)));
      }
      html[data-appearance="ocean"] :is(.topbar, .card, .composer, .message p) {
        background: var(--ocean-glass);
      }
      html[data-appearance="ocean"] :is(.topbar, .card, .notice, .composer, .message p, .sticker-panel) {
        backdrop-filter: var(--chat-backdrop);
      }
      html[data-appearance="ocean"] .messages { gap: clamp(16px, 3vh, 24px); }
      html[data-appearance="ocean"] .empty { position: relative; isolation: isolate; }
      html[data-appearance="ocean"] .empty-mark { position: relative; overflow: visible; border-radius: 21px; }
      html[data-appearance="ocean"] .empty-mark::after {
        content: ''; position: absolute; inset: -11px -26px; border-radius: 50%; border: 1px solid rgb(227 212 174 / .48);
        transform: rotate(-26deg); pointer-events: none;
      }
      html[data-appearance="ocean"] .empty h2 { font-family: "Palatino Linotype", Georgia, "STZhongsong", "SimSun", serif; font-size: clamp(24px, 3vw, 37px); }
      ${motion ? `@media (prefers-reduced-motion: no-preference) {
        html[data-appearance="ocean"] .composer { transition: border-color .18s ease-out, box-shadow .18s ease-out; }
        html[data-appearance="ocean"] .empty-mark::after { animation: cetvia-arrival .95s ease-out both; }
      }
      @keyframes cetvia-arrival { from { opacity: .1; transform: rotate(-52deg) scale(.88); } to { opacity: 1; transform: rotate(-26deg); } }` : ''}
      html[data-appearance="ocean"] .message p {
        max-width: min(100%, 60ch); padding: 10px 15px; font-size: 14px; line-height: 1.8;
        border-color: var(--line); border-radius: 4px 15px 15px; box-shadow: none;
      }
      html[data-appearance="ocean"] .message-user p {
        border-color: rgb(159 222 214 / .38); border-radius: 15px 4px 15px 15px;
        background: linear-gradient(rgb(123 202 192 / .12), rgb(123 202 192 / .12)), var(--ocean-glass);
      }
      html[data-appearance="ocean"] .byline { align-items: baseline; gap: 4px 9px; }
      html[data-appearance="ocean"] .byline strong { font-weight: 600; }
      html[data-appearance="ocean"] .card { padding: clamp(21px, 4vw, 32px); border-radius: 18px; }
      html[data-appearance="ocean"] .composer-wrap { padding-block: 9px max(14px, env(safe-area-inset-bottom)); }
      html[data-appearance="ocean"] .composer {
        column-gap: 9px; padding: 8px 9px; border-color: var(--line); border-radius: 16px;
        box-shadow: 0 5px 18px rgb(3 15 22 / .18);
      }
      html[data-appearance="ocean"] .composer-footer { margin: 6px 4px 0; }
      html[data-appearance="ocean"] .composer:focus-within {
        border-color: var(--accent); box-shadow: 0 0 0 2px rgb(171 229 222 / .18);
      }
      html[data-appearance="ocean"] .primary:not(:disabled) {
        background: var(--accent); border-color: transparent; color: #0a3339; text-shadow: none;
      }
      html[data-appearance="ocean"] .primary:not(:disabled):hover { background: var(--accent-hover); }
      html[data-appearance="ocean"] .primary:disabled {
        background: rgb(163 194 203 / .16); border-color: var(--line); color: var(--muted);
      }
      html[data-appearance="ocean"] .send { border-radius: 11px; }
      html[data-appearance="ocean"] :focus-visible { outline-color: var(--accent); }
      ${transparent ? `:root[data-appearance="ocean"] { --chat-backdrop: none; }
      html[data-appearance="ocean"] :is(.card, .notice, .composer, .message p) {
        background: transparent; box-shadow: none;
      }
      html[data-appearance="ocean"] .composer:focus-within { outline: 2px solid var(--accent); outline-offset: 1px; }` : ''}`
    const script = `(() => { let element = document.getElementById('cetvia-desktop-glass');
      if (!element) { element = document.createElement('style'); element.id = 'cetvia-desktop-glass'; document.head.append(element); }
      element.textContent = ${JSON.stringify(style)}; })()`
    void target.view.webContents.executeJavaScript(script).catch(() => {})
  }

  function detach() {
    if (!current || current.host.isDestroyed()) return
    const { host, view } = current
    if (!view.webContents.isDestroyed()) view.setVisible(false)
    if (host.contentView.children.includes(view)) host.contentView.removeChildView(view)
  }

  function position() {
    const host = windowForChat()
    const rect = host && inChatRoute() && boundedRect(bounds, host.getContentBounds())
    if (current?.view.webContents.isDestroyed()) current.ready = false
    if (!current?.ready || !rect || current.host !== host) {
      detach()
      return
    }
    current.view.setBounds(rect)
    if (!host.contentView.children.includes(current.view)) host.contentView.addChildView(current.view)
    current.view.setVisible(true)
  }

  function switchToSetup() {
    void onSetup().then(opened => { if (!opened) onSetupUnavailable() }, () => onSetupUnavailable())
  }

  function makeView(host) {
    if (!chatSession) {
      chatSession = session.fromPartition(CHAT_PARTITION, { cache: false })
      chatSession.setPermissionCheckHandler(() => false)
      chatSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
      chatSession.on('will-download', event => event.preventDefault())
      chatSession.webRequest.onBeforeRequest((details, callback) => {
        let local = false
        try { local = new URL(details.url).origin === CHAT_ORIGIN } catch { /* invalid URLs stay blocked */ }
        callback({ cancel: !local })
      })
      chatSession.webRequest.onCompleted?.(details => {
        if (details.statusCode !== 401 || !current?.ready ||
            details.webContentsId !== current.view.webContents.id) return
        let url
        try { url = new URL(details.url) } catch { return }
        if (url.origin !== CHAT_ORIGIN || url.pathname !== '/chat/api/state') return
        void authenticate(current, true).catch(() => {})
      })
    }
    const view = new WebContentsView({ webPreferences: {
      session: chatSession, sandbox: true, contextIsolation: true, nodeIntegration: false,
      nodeIntegrationInSubFrames: false, webviewTag: false, devTools: false,
      preload: path.join(__dirname, 'cetvia-chat-preload.cjs'),
    } })
    view.setBackgroundColor('rgba(0, 0, 0, 0)')
    const contents = view.webContents
    contents.on('before-input-event', onKeyInput)
    const invalidate = () => {
      if (current?.view !== view) return
      current.ready = false
      clearStatus()
    }
    contents.on('render-process-gone', invalidate)
    contents.on('did-start-navigation', (event, _url, isInPlace, isMainFrame) => {
      if ((event.isMainFrame ?? isMainFrame) && !(event.isInPlace ?? isInPlace) && current?.view === view) clearStatus()
    })
    contents.on('did-finish-load', () => { if (current?.view === view) applyGlass(current) })
    contents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => {
      if (isMainFrame) invalidate()
    })
    function enforceNavigation(event, legacyUrl) {
      const url = event.url ?? legacyUrl
      const destination = chatNavigation(url)
      if (destination !== 'chat') event.preventDefault()
      if (url === CHAT_URL) void contents.loadURL(DESKTOP_CHAT_URL).catch(() => {})
      if (destination === 'setup') switchToSetup()
    }
    contents.on('will-navigate', enforceNavigation)
    contents.on('will-redirect', enforceNavigation)
    contents.on('will-attach-webview', event => event.preventDefault())
    contents.setWindowOpenHandler(({ url }) => {
      const destination = chatNavigation(url)
      if (destination === 'chat') void contents.loadURL(url).catch(() => {})
      if (url === CHAT_URL) void contents.loadURL(DESKTOP_CHAT_URL).catch(() => {})
      if (destination === 'setup') switchToSetup()
      return { action: 'deny' }
    })
    host.once('closed', () => {
      if (current?.view === view) {
        current = undefined
        clearStatus()
      }
      if (!contents.isDestroyed()) contents.close()
    })
    return view
  }

  async function authenticate(target, force = false) {
    if (target.authPending) return target.authPending
    const at = now()
    if (target.authAttemptAt !== undefined && target.authenticatedAt !== undefined &&
        at - target.authAttemptAt < (force ? AUTH_RETRY_MS : AUTH_FRESH_MS)) return
    target.authAttemptAt = at
    target.authPending = (async () => {
      try { await unlock(target.root, chatSession.cookies) }
      catch { throw unlockFailure() }
      target.authenticatedAt = now()
      if (current === target && target.ready && !target.view.webContents.isDestroyed()) {
        // Only a fixed local event crosses into the sandboxed page. The token
        // and unlock receipt remain in the main process.
        await target.view.webContents.executeJavaScript(RESUME_CHAT).catch(() => {})
      }
    })().finally(() => { target.authPending = undefined })
    return target.authPending
  }

  async function show({ url, root }) {
      const host = windowForChat()
      if (!host || !inChatRoute() || url !== CHAT_URL) return
      if (!current || current.host !== host || current.view.webContents.isDestroyed() ||
          path.relative(current.root, root) !== '') {
        detach()
        if (current && !current.view.webContents.isDestroyed()) current.view.webContents.close()
        clearStatus()
        current = { host, view: makeView(host), root, ready: false }
      }
      const target = current
      if (target.pending) return target.pending
      if (target.ready) {
        position()
        await authenticate(target)
        return
      }
      target.ready = false
      position()
      target.pending = (async () => {
        await authenticate(target, true)
        const active = () => current === target && host === windowForChat()
        if (!active()) return
        await target.view.webContents.loadURL(DESKTOP_CHAT_URL)
        if (!active()) return
        target.ready = true
        applyGlass(target)
        position()
      })().finally(() => { target.pending = undefined })
      return target.pending
  }

  async function readSearchState(root) {
    const partition = chatSession ?? session.fromPartition(CHAT_PARTITION, { cache: false })
    if (!current?.ready) await unlock(root, partition.cookies)
    const response = await partition.fetch(STATE_URL, {
      credentials: 'include', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6000),
    })
    if (!response.ok) { await response.body?.cancel(); throw Error('聊天暂时不可用。') }
    return require('./cetvia-qq-status.cjs').jsonBody(response, 8 * 1024 * 1024)
  }

  return {
    getStatus: () => status,
    readSearchState,
    async focusHistoryMessage(key) {
      const target = current
      if (!target?.ready || !inChatRoute()) return false
      try {
        const state = await readSearchState(target.root)
        const row = scopedMessages(state).find(item => historyKey(state, item) === key)
        if (!row) return false
        const match = { id: row.id, role: row.role, text: row.text.replace(/^\[表情[^\]]*\]\s*/, '') }
        for (let attempt = 0; attempt < 30 && current === target && inChatRoute(); attempt++) {
          if (await useChatDocument(target.view.webContents, DESKTOP_CHAT_URL, 'history', match)) return true
          await delay(120)
        }
      } catch { /* The other session may have replaced this one. */ }
      return false
    },
    findMessages(query) {
      return useChatDocument(current?.ready && current.view.webContents, DESKTOP_CHAT_URL, 'find', query.toLowerCase())
    },
    focusMessage(key) {
      return useChatDocument(current?.ready && inChatRoute() && current.view.webContents, DESKTOP_CHAT_URL, 'focus', key)
    },
    getRoot: () => current?.root,
    ownsDesktopChat(event) {
      const contents = current?.view.webContents
      return current?.ready && inChatRoute() && contents && !contents.isDestroyed() &&
        event.sender === contents && event.senderFrame === contents.mainFrame && event.senderFrame?.url === DESKTOP_CHAT_URL
    },
    async starCandidate(id) {
      const target = current
      if (!target?.ready || !inChatRoute() || target.view.webContents.getURL() !== DESKTOP_CHAT_URL) throw Error('请先打开聊天。')
      const response = await chatSession.fetch(STATE_URL, {
        credentials: 'include', redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(6000),
      })
      if (!response.ok) { await response.body?.cancel(); throw Error('暂时无法读取这条聊天记录。') }
      const { jsonBody } = require('./cetvia-qq-status.cjs')
      const state = await jsonBody(response, 8 * 1024 * 1024)
      if (target !== current || !inChatRoute()) throw Error('聊天已切换，请重新选择。')
      return require('./cetvia-chat-stars.cjs').embeddedCandidate(state, id)
    },
    async addDraft(text, append) {
      const contents = current?.view.webContents
      if (typeof text !== 'string' || !text.trim() || text.length > 4000 || Array.from(text).length > 2000) return 'long'
      if (!current?.ready || !inChatRoute() || !contents || contents.isDestroyed() || contents.getURL() !== DESKTOP_CHAT_URL) return 'busy'
      // Use an isolated world to edit the same native composer a user types in.
      // Passing the draft as a JSON string literal also preserves quotes and newlines.
      function insertDraft(expectedUrl, addition, allowAppend) {
        const input = document.querySelector('#composer textarea#draft')
        if (location.href !== expectedUrl || !input || input.disabled || input.readOnly) return 'busy'
        if (input.value && !allowAppend) return 'occupied'
        const value = input.value ? input.value + '\n\n' + addition : addition
        if (Array.from(value).length > 2000 || value.length > input.maxLength) return 'long'
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.focus()
        input.setSelectionRange(value.length, value.length)
        return 'ok'
      }
      const code = '(' + insertDraft.toString() + ')(' + [DESKTOP_CHAT_URL, text, append === true].map(v => JSON.stringify(v)).join(',') + ')'
      try { return await contents.executeJavaScriptInIsolatedWorld(1004, [{ code }]) }
      catch { return 'busy' }
    },
    acceptStatus(event, value) {
      const contents = current?.view.webContents
      if (!contents || !value || event.sender !== contents || event.senderFrame !== contents.mainFrame ||
          event.senderFrame?.url !== DESKTOP_CHAT_URL) return
      const { connectionText, connectionTone, deliveryText, deliveryTone } = value
      if (typeof connectionText !== 'string' || connectionText.length > 256 ||
          typeof deliveryText !== 'string' || deliveryText.length > 256 ||
          !['online', 'pending', 'offline'].includes(connectionTone) ||
          !['delivered', 'thinking', 'down', ''].includes(deliveryTone)) return
      if (status?.connectionText === connectionText && status.connectionTone === connectionTone &&
          status.deliveryText === deliveryText && status.deliveryTone === deliveryTone) return
      status = { connectionText, connectionTone, deliveryText, deliveryTone }
      onStatus(status)
    },
    setGlass(value) {
      if (!/^#[a-f0-9]{6}$/i.test(value?.tint) ||
          !Number.isFinite(value.opacity) || value.opacity < 0 || value.opacity > 1 ||
          !Number.isFinite(value.blur) || value.blur < 0 || value.blur > 32) return
      glass = { tint: value.tint, opacity: value.opacity, blur: value.blur, transparent: value.transparent === true, motion: value.motion !== false }
      applyGlass(current)
    },
    updateBounds(value) {
      const restoring = bounds === undefined
      bounds = value
      position()
      if (!restoring || !current || !inChatRoute()) return
      const target = current
      if (!target.ready) void show({ url: CHAT_URL, root: target.root }).catch(() => {})
      else void authenticate(target).catch(() => {})
    },
    hide() {
      bounds = undefined
      detach()
    },
    show,
    refreshProfile() {
      if (current?.ready && !current.view.webContents.isDestroyed()) {
        void current.view.webContents.executeJavaScript("window.dispatchEvent(new Event('cetvia:profile-refresh'))").catch(() => {})
      }
    },
  }
}

module.exports = { boundedRect, chatNavigation, createCetviaChatWindow, unlockNativeChat }
