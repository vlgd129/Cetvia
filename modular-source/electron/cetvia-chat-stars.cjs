const { createHash, randomUUID } = require('node:crypto')

function messageTime(raw) {
  if (!raw) return 0
  const numeric = typeof raw === 'string' && /^\d{10,13}$/.test(raw) ? Number(raw) : raw
  const ms = new Date(typeof numeric === 'number' && numeric < 1e12 ? numeric * 1000 : numeric).getTime()
  return Number.isSafeInteger(ms) && ms > 0 ? ms : 0
}

function snapshot(message) {
  if (!message || !['user', 'assistant'].includes(message.role) || typeof message.text !== 'string' || !message.text.trim()) {
    throw Error('找不到这条消息，请重新打开。')
  }
  if (message.text.length > 60000) throw Error('原文超过一颗星辰能保存的长度。')
  return { role: message.role, at: messageTime(message.at), text: message.text }
}

function modelCandidate(input) {
  if (typeof input?.message?.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(input.message.id)) throw Error('找不到这条消息。')
  return candidate('model', input.message, input.question)
}

function embeddedCandidate(state, id) {
  if (state?.ok !== true || !Array.isArray(state.messages) || !['existing-bridge','bundled-dsh'].includes(state.chatMode)) {
    throw Error('聊天记录暂时无法读取，请稍后重试。')
  }
  const rows = state.chatMode === 'existing-bridge' ? state.messages.filter(row => row?.panelScoped === true) : state.messages
  const index = rows.findIndex(row => String(row.id) === id)
  if (index < 0) throw Error('这条消息已离开当前聊天记录。')
  const message = rows[index]
  let question
  if (message.role === 'assistant') {
    const earlier = rows.slice(0, index)
    if (message.requestId) question = earlier.findLast(row => row.role === 'user' && row.requestId === message.requestId)
    const previous = earlier.at(-1)
    if (!question && previous?.role === 'user' && !(previous.requestId && message.requestId)) question = previous
  }
  return { ...candidate([state.chatMode, state.identity || ''], message, question), chatMode: state.chatMode }
}

function candidate(scope, raw, previous) {
  const selected = snapshot(raw)
  // The legacy bridge synthesizes the last index of this id from its rolling history window.
  const stable = typeof raw.id === 'string' && /^(user|assistant):[^:]*:\d+$/.test(raw.id)
    ? [selected.at, selected.text] : String(raw.id)
  const identity = [scope, selected.role, raw.requestId || stable, selected.at, stable]
  const key = 'msg-' + createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0, 48)
  const question = selected.role === 'assistant' && previous?.role === 'user' && previous.text?.trim() &&
    previous.text.length <= 60000 ? snapshot(previous) : null
  return { key, token: randomUUID(), selected, question }
}

module.exports = { modelCandidate, embeddedCandidate }
