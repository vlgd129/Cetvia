'use strict'
const { createHash, randomUUID } = require('node:crypto')

function failure(code, statusCode) {
  return Object.assign(new Error(code), { code, statusCode })
}
const invalid = () => failure('CETVIA_MEMORY_INPUT_INVALID', 400)
const conflict = () => failure('CETVIA_STAR_CONFLICT', 409)

function messagesForSave(rows) {
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > 2) throw invalid()
  const messages = rows.map(row => {
    if (!row || !['user', 'assistant'].includes(row.role) || !Number.isSafeInteger(row.at) ||
        row.at < 0 || typeof row.text !== 'string' || !row.text.trim()) throw invalid()
    if (row.text.length > 60000) throw failure('CETVIA_STAR_TOO_LONG', 413)
    return { role: row.role, at: row.at, text: row.text }
  })
  if (messages.length === 2 && (messages[0].role !== 'user' || messages[1].role !== 'assistant')) throw invalid()
  if (JSON.stringify(messages).length > 65536) throw failure('CETVIA_STAR_TOO_LONG', 413)
  return messages
}

function fingerprint(row) {
  return createHash('sha256').update(JSON.stringify([row.scope, row.subject, row.content, row.ts, row.importance])).digest('hex')
}

function hasOriginTable(db) {
  return !!db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='cetvia_chat_stars'").get()
}

function findStar(db, key) {
  if (!hasOriginTable(db)) return null
  const row = db.prepare(`SELECT s.memory_id, s.stamp, s.revision, s.includes_question, s.fingerprint,
    m.scope, m.subject, m.content, m.ts, m.importance
    FROM cetvia_chat_stars s LEFT JOIN memories m ON m.id=s.memory_id WHERE s.message_key=?`).get(key)
  if (!row) return null
  if (row.scope !== 'owner') throw conflict()
  return { key: String(row.memory_id), title: row.subject, stamp: row.stamp, revision: row.revision,
    includesQuestion: !!row.includes_question, canUndo: fingerprint(row) === row.fingerprint }
}

function createStar(db, key, title, messages, tokensOf) {
  db.exec(`CREATE TABLE IF NOT EXISTS cetvia_chat_stars (
    message_key TEXT PRIMARY KEY, memory_id INTEGER UNIQUE NOT NULL, stamp TEXT NOT NULL,
    revision INTEGER NOT NULL, includes_question INTEGER NOT NULL, fingerprint TEXT NOT NULL, messages TEXT NOT NULL)`)
  // The bridge includes owner facts verbatim in model prompts. Keep the same
  // 200-character budget as its native add endpoint; the origin retains every line.
  const characters = Array.from(messages.at(-1).text.trim())
  const content = characters.length > 200 ? characters.slice(0, 199).join('') + '…' : characters.join('')
  const row = { scope: 'owner', subject: title, content, ts: Date.now(), importance: 2 }
  // Deliberately allocate a new row for a new message. The bridge's automatic
  // fact de-duplication could otherwise attach Undo to a pre-existing memory.
  const insert = db.prepare(`INSERT INTO memories(ts,scope,subject,content,importance,hits,depth)
    VALUES (?,?,?,?,?,0,0)`).run(row.ts, row.scope, row.subject, row.content, row.importance)
  const id = Number(insert.lastInsertRowid)
  db.prepare('INSERT INTO memories_fts(rowid,tokens) VALUES (?,?)').run(id, tokensOf(content).join(' '))
  db.prepare(`INSERT INTO cetvia_chat_stars
    (message_key,memory_id,stamp,revision,includes_question,fingerprint,messages) VALUES (?,?,?,?,?,?,?)`)
    .run(key, id, randomUUID(), row.ts, Number(messages.length === 2), fingerprint(row), JSON.stringify(messages))
  return findStar(db, key)
}

function handleChatStar({ db, tokensOf, writePaused }, input) {
  if (!db) throw failure('CETVIA_STAR_UNAVAILABLE', 503)
  const action = input?.action
  if (action === 'capability') return { ok: true, version: 1, writable: !writePaused() }
  if (action === 'origin') {
    if (typeof input.id !== 'string' || !/^[1-9]\d{0,15}$/.test(input.id) || !Number.isSafeInteger(Number(input.id))) throw invalid()
    const row = hasOriginTable(db) && db.prepare(`SELECT s.messages FROM cetvia_chat_stars s
      JOIN memories m ON m.id=s.memory_id WHERE m.scope='owner' AND m.id=?`).get(Number(input.id))
    return { ok: true, origin: row ? { messages: JSON.parse(row.messages) } : null }
  }
  if (!['prepare', 'save', 'undo'].includes(action) || typeof input.key !== 'string' ||
      !/^msg-[a-f0-9]{48}$/.test(input.key)) throw invalid()
  const { key } = input
  if (action === 'prepare') return { ok: true, saved: findStar(db, key) }
  db.exec('BEGIN IMMEDIATE')
  try {
    let saved = findStar(db, key)
    if (action === 'save' && !saved) {
      if (writePaused()) throw failure('CETVIA_STAR_WRITE_PAUSED', 409)
      const title = typeof input.title === 'string' ? input.title.trim() : ''
      if (!title || title.length > 160) throw invalid()
      saved = createStar(db, key, title, messagesForSave(input.messages), tokensOf)
    } else if (action === 'undo') {
      if (!saved?.canUndo || saved.stamp !== input.stamp || saved.revision !== input.revision) throw conflict()
      const id = Number(saved.key)
      db.prepare('DELETE FROM memories_fts WHERE rowid=?').run(id)
      db.prepare('DELETE FROM memory_vectors WHERE memory_id=?').run(id)
      db.prepare('DELETE FROM cetvia_chat_stars WHERE message_key=?').run(key)
      db.prepare('DELETE FROM memories WHERE id=?').run(id)
      saved = null
    }
    db.exec('COMMIT')
    return { ok: true, saved }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

module.exports = { handleChatStar }
