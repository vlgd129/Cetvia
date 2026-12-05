'use strict'

const { createHash } = require('node:crypto')

function excerpt(value, lowerQuery) {
  const text = value.replace(/\s+/gu, ' ').trim()
  const start = Math.max(0, text.toLowerCase().indexOf(lowerQuery) - 25)
  const end = start + Math.max(100, lowerQuery.length + 36)
  return (start ? '…' : '') + text.slice(start, end) + (text.length > end ? '…' : '')
}

function searchShortcut(input) {
  return input?.type === 'keyDown' && input.control && !input.meta && !input.alt &&
    !input.shift && !input.isAutoRepeat && input.key?.toLowerCase() === 'k'
}

// Runs in a private isolated world. A token follows its rendered message node,
// so switching accounts or replacing the timeline invalidates an old result.
function chatDocument(expectedUrl, action, value, snippet) {
  const list = document.querySelector('#chat:not([hidden]) #messages')
  if (location.href !== expectedUrl || !list) return action === 'find' ? [] : false
  const tokens = globalThis.cetviaSearchRowTokens ??= new WeakMap()
  const hits = []
  for (let row = list.lastElementChild; row; row = row.previousElementSibling) {
    if (row.hidden) continue
    const body = row.querySelector('.message-body > p:not([hidden])')
    if (!body) continue
    if (action !== 'find') {
      if (action === 'focus' ? tokens.get(row) !== value :
          row.dataset.chatMessageId !== String(value.id) || row.classList.contains('message-user') !== (value.role === 'user') ||
          body.textContent !== value.text) continue
      row.tabIndex = -1
      row.scrollIntoView({ block: 'center', behavior: 'instant' })
      row.focus({ preventScroll: true })
      const effect = row.animate?.([{ outline: '2px solid #a7e4dc' }, { outline: '2px solid transparent' }], 1500)
      effect?.finished.catch(() => {})
      return true
    }
    const text = body.textContent.replace(/\s+/gu, ' ').trim()
    if (!text.toLowerCase().includes(value)) continue
    if (!tokens.has(row)) tokens.set(row, crypto.randomUUID())
    hits.push({ key: tokens.get(row), title: row.querySelector('.byline strong')?.textContent?.slice(0, 60) || '聊天消息',
      detail: snippet(text, value) })
    if (hits.length === 8) break
  }
  return action === 'find' ? hits : false
}

function scopedMessages(state) {
  if (state?.ok !== true || !Array.isArray(state.messages) || !['existing-bridge', 'bundled-dsh'].includes(state.chatMode)) return []
  return state.messages.slice(-100).filter(row => row && (state.chatMode !== 'existing-bridge' || row.panelScoped === true) &&
    (row.role === 'user' || row.role === 'assistant') && (typeof row.id === 'string' || Number.isSafeInteger(row.id)) &&
    typeof row.text === 'string' && row.text.trim() && !/^\[表情[^\]]*\]\s*(?:表情)?\s*$/.test(row.text))
}
function historyKey(state, row) {
  const identity = [state.chatMode, state.identity || '', row.role, row.requestId || '', row.at, row.text]
  if (!row.at && !row.requestId) identity.push(row.id)
  return 'history-' + createHash('sha256').update(JSON.stringify(identity)).digest('hex')
}
function findHistory(state, term) {
  const query = term.toLowerCase()
  return scopedMessages(state).reverse().filter(row => row.text.replace(/\s+/gu, ' ').toLowerCase().includes(query)).slice(0, 8)
    .map(row => ({ key: historyKey(state, row), title: row.role === 'user' ? '我' : state.profile?.name || '伙伴', detail: excerpt(row.text, query) }))
}

async function useChatDocument(contents, url, action, value) {
  const fallback = action === 'find' ? [] : false
  if (!contents || contents.isDestroyed() || contents.getURL() !== url) return fallback
  const args = [url, action, value].map(v => JSON.stringify(v))
  const code = '(' + chatDocument.toString() + ')(' + args.join(',') + ', ' + excerpt.toString() + ')'
  try { return await contents.executeJavaScriptInIsolatedWorld(1005, [{ code }]) }
  catch { return fallback }
}

module.exports = { excerpt, searchShortcut, useChatDocument, scopedMessages, historyKey, findHistory }
