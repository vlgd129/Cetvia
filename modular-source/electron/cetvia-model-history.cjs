'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { DatabaseSync } = require('node:sqlite')

const limit = 100
const changed = () => Object.assign(Error('会话或保存设置已变化，请重新载入对话。'), { code: 'CHAT_CHANGED', userMessage: '会话或保存设置已变化，请重新载入对话。' })

function createModelHistory(directory, currentScope) {
  const file = path.join(directory, 'model-chat-history.sqlite3')

  function useDatabase(create, work) {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat && !create) return work(null)
    if ((stat && (!stat.isFile() || stat.nlink !== 1 || path.relative(file, fs.realpathSync.native(file)))) ||
        path.relative(directory, fs.realpathSync.native(directory))) throw Error('Invalid history path')
    const db = new DatabaseSync(file, { allowExtension: false })
    try {
      db.exec('PRAGMA trusted_schema=OFF; PRAGMA secure_delete=ON; PRAGMA journal_mode=DELETE; PRAGMA busy_timeout=1000')
      if (create) db.exec(`
        CREATE TABLE IF NOT EXISTS profiles (scope TEXT PRIMARY KEY, enabled INTEGER NOT NULL, epoch TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS turns (position INTEGER PRIMARY KEY, scope TEXT NOT NULL, user_id TEXT NOT NULL,
          user_at INTEGER NOT NULL, question TEXT NOT NULL, answer_id TEXT NOT NULL, answer_at INTEGER NOT NULL,
          answer TEXT NOT NULL, UNIQUE(scope, user_id), UNIQUE(scope, answer_id));
        CREATE INDEX IF NOT EXISTS turns_by_scope ON turns(scope, position);
      `)
      return work(db)
    } finally { db.close() }
  }

  function profile(db, scope) {
    const row = db?.prepare('SELECT enabled,epoch FROM profiles WHERE scope=?').get(scope)
    return { scope, enabled: Boolean(row?.enabled), epoch: row?.epoch || '' }
  }

  function read() {
    const scope = currentScope()
    return useDatabase(false, db => {
      const state = profile(db, scope)
      const rows = state.enabled ? db.prepare('SELECT * FROM turns WHERE scope=? ORDER BY position').all(scope) : []
      return { ok: true, ...state, messages: rows.flatMap(row => [
        { id: row.user_id, at: row.user_at, role: 'user', content: row.question },
        { id: row.answer_id, at: row.answer_at, role: 'assistant', content: row.answer },
      ]) }
    })
  }

  function checked(db, context) {
    const scope = currentScope()
    const state = profile(db, scope)
    if (context?.scope !== scope || context?.epoch !== state.epoch) throw changed()
    return state
  }

  function write(context, create, work) {
    return useDatabase(create, db => {
      if (!db) return work(db, checked(null, context))
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = work(db, checked(db, context))
        db.exec('COMMIT')
        return result
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    })
  }

  function configure(input) {
    if (input?.action === 'read') return read()
    if (!['enable','disable','clear'].includes(input?.action)) throw Error('Invalid history action')
    if (input.scope !== currentScope()) throw changed()
    const result = write(input, input.action === 'enable', (db, state) => {
      if (!db) return { ok: true, ...state, messages: [] }
      const enabled = input.action === 'clear' ? state.enabled : input.action === 'enable'
      const epoch = randomUUID()
      if (input.action !== 'enable') db.prepare('DELETE FROM turns WHERE scope=?').run(state.scope)
      db.prepare(`INSERT INTO profiles(scope,enabled,epoch) VALUES (?,?,?)
        ON CONFLICT(scope) DO UPDATE SET enabled=excluded.enabled,epoch=excluded.epoch`).run(state.scope, +enabled, epoch)
      return { ok: true, enabled, scope: state.scope, epoch, messages: [] }
    })
    if (input.action !== 'enable') useDatabase(false, db => db?.exec('VACUUM'))
    return result
  }

  function validate(context) {
    if (context?.scope !== currentScope()) throw changed()
    if (context.volatile === true) return { enabled: false }
    return useDatabase(false, db => checked(db, context))
  }

  function append(context, user, answer) {
    write(context, false, (db, state) => {
      if (!state.enabled) return
      db.prepare(`INSERT INTO turns(scope,user_id,user_at,question,answer_id,answer_at,answer) VALUES (?,?,?,?,?,?,?)`)
        .run(state.scope, user.id, user.at, user.content, answer.id, answer.at, answer.content)
      db.prepare(`DELETE FROM turns WHERE scope=? AND position < (
        SELECT position FROM turns WHERE scope=? ORDER BY position DESC LIMIT 1 OFFSET ?
      )`).run(state.scope, state.scope, limit - 1)
    })
  }

  function updateAnswer(context, id, answer) {
    write(context, false, (db, state) => {
      if (state.enabled) db.prepare('UPDATE turns SET answer=? WHERE scope=? AND answer_id=?').run(answer, state.scope, id)
    })
  }
  async function chat(input, run) {
    const turn = input?.turn
    if (!turn) return run(input)
    if (!Array.isArray(input.history) || !/^[a-f0-9-]{36}$/i.test(turn.id) ||
        !Number.isSafeInteger(turn.at) || turn.at < 0) throw Error('Invalid chat turn')
    const state = validate(turn)
    const result = await run(input.ability ? { history: input.history, ability: input.ability } : input.history)
    if (!result.ok || !result.message) return result
    const answer = { id: randomUUID(), at: Date.now(), content: result.message }
    if (currentScope() !== turn.scope) throw changed()
    if (state.enabled) {
      try { append(turn, { id: turn.id, at: turn.at, content: input.history.at(-1).content }, answer) }
      catch (error) {
        if (error.code === 'CHAT_CHANGED') throw error
        result.historyWarning = '已收到回复，但本机保存失败。'
      }
    }
    return { ...result, answerId: answer.id, answeredAt: answer.at }
  }

  async function recover(input, run) {
    const context = input.history
    const state = context && validate(context)
    const result = await run({ action: input.action, id: input.id })
    if (context && context.scope !== currentScope()) throw changed()
    if (state?.enabled && input.action === 'resume' && result.ok && typeof result.message === 'string') {
      try { updateAnswer(context, context.messageId, result.message) }
      catch (error) {
        if (error.code === 'CHAT_CHANGED') throw error
        result.historyWarning = '搜索已恢复，但本机保存失败。'
      }
    }
    return result
  }

  function open(input) {
    if (input?.action !== 'read') return configure(input)
    try { return configure(input) }
    catch {
      return { ok: true, scope: currentScope(), epoch: '', volatile: true, enabled: false, messages: [],
        error: '读取聊天记录失败，可继续临时聊天。' }
    }
  }
  return { open, chat, recover }
}

module.exports = { createModelHistory }
