const assert = require('node:assert/strict')
const { DatabaseSync } = require('node:sqlite')
const test = require('node:test')
const { handleChatStar } = require('./console-chat-stars.cjs')

function fixture(t) {
  const db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  db.exec(`CREATE TABLE memories(id INTEGER PRIMARY KEY AUTOINCREMENT,ts INTEGER,scope TEXT,subject TEXT,
    content TEXT,importance INTEGER,hits INTEGER,depth INTEGER);
    CREATE VIRTUAL TABLE memories_fts USING fts5(tokens);
    CREATE TABLE memory_vectors(memory_id INTEGER PRIMARY KEY);`)
  const context = { db, tokensOf: text => text.split(/\s+/), writePaused: () => false }
  const key = 'msg-' + 'c'.repeat(48)
  const question = { role: 'user', at: 1, text: '哪颗星？' }
  const answer = { role: 'assistant', at: 2, text: '星 和 海' }
  const request = (action, extra) => handleChatStar(context, { action, key, ...extra })
  const save = () => request('save', { title: '初识', messages: [question, answer] }).saved
  return { db, context, key, question, answer, request, save }
}

test('capability and preparing an unsaved message leave the bridge database untouched', t => {
  const { db, context, request, save } = fixture(t)
  const schema = () => db.prepare('PRAGMA schema_version').get().schema_version
  const before = schema()
  context.writePaused = () => true
  assert.equal(request('capability').writable, false)
  assert.equal(request('prepare').saved, null)
  assert.equal(request('origin', { id: '7' }).origin, null)
  assert.throws(save, { code: 'CETVIA_STAR_WRITE_PAUSED' })
  assert.equal(schema(), before)
})

test('an explicit star gets its own bridge ID, searchable index and original dialogue', t => {
  const { db, request, key, question, answer, save } = fixture(t)
  db.prepare("INSERT INTO memories (scope,content) VALUES ('owner',?)").run(answer.text)
  const saved = save()
  assert.equal(saved.key, '2')
  assert.equal(saved.includesQuestion, true)
  assert.deepEqual(request('prepare').saved, saved)
  assert.deepEqual(save(), saved)
  const readOrigin = () => request('origin', { id: saved.key }).origin
  assert.deepEqual(readOrigin().messages, [question, answer])
  assert.equal(db.prepare("SELECT rowid FROM memories_fts WHERE memories_fts MATCH '海'").get().rowid, 2)
  // Normal recall and vector backfill should not invalidate undo.
  db.exec('UPDATE memories SET hits=2,depth=1 WHERE id=2; INSERT INTO memory_vectors VALUES (2)')
  const undo = star => request('undo', { key, stamp: star.stamp, revision: star.revision })
  assert.throws(() => undo({ ...saved, revision: 0 }), { code: 'CETVIA_STAR_CONFLICT' })
  assert.equal(undo(saved).saved, null)
  assert.deepEqual(db.prepare('SELECT id FROM memories').all().map(row => row.id), [1])
  assert.equal(readOrigin(), null)
  for (const table of ['memories_fts', 'memory_vectors', 'cetvia_chat_stars']) {
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ' + table).get().n, 0)
  }
  const replacement = save()
  assert.notEqual(replacement.stamp, saved.stamp)
  assert.throws(() => undo(saved), { code: 'CETVIA_STAR_CONFLICT' })
})

test('same content in another message stays a separate star, external edits survive undo', t => {
  const { db, request, answer, save } = fixture(t)
  const first = save()
  const second = request('save', { key: 'msg-' + 'd'.repeat(48), title: '再遇', messages: [answer] }).saved
  assert.notEqual(first.key, second.key)
  db.prepare('UPDATE memories SET subject=? WHERE id=?').run('改过的名字', first.key)
  assert.equal(request('prepare').saved.canUndo, false)
  assert.throws(() => request('undo', { stamp: first.stamp, revision: first.revision }), { code: 'CETVIA_STAR_CONFLICT' })
  db.prepare("UPDATE memories SET scope='friend' WHERE id=?").run(first.key)
  assert.equal(request('origin', { id: first.key }).origin, null)
})

test('long originals are kept separately from the model’s bounded recall text', t => {
  const { db, request, answer } = fixture(t)
  answer.text = '🌌'.repeat(500) + '\n原文末尾'
  const saved = request('save', { title: '夜色', messages: [answer] }).saved
  const row = db.prepare('SELECT content FROM memories').get()
  assert.equal(Array.from(row.content).length, 200)
  assert.equal(request('origin', { id: saved.key }).origin.messages[0].text, answer.text)
})

test('invalid snapshots and index failures roll back the entire save', t => {
  const { db, context, request, answer, save } = fixture(t)
  assert.throws(() => request('save', { title: '', messages: [answer] }), { code: 'CETVIA_MEMORY_INPUT_INVALID' })
  assert.throws(() => request('save', { title: '星', messages: [{ ...answer, text: 'a'.repeat(60001) }] }),
    { code: 'CETVIA_STAR_TOO_LONG' })
  assert.throws(() => request('save', { title: '星', messages: [answer, answer] }), { code: 'CETVIA_MEMORY_INPUT_INVALID' })
  context.tokensOf = () => { throw Error('injected index failure') }
  assert.throws(save, /index failure/)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM memories').get().n, 0)
  assert.equal(request('prepare').saved, null)
})
