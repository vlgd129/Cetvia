import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCetviaMemory } from '../cetviabridge/memory.mjs'
import { createStarmapReader } from '../cetviabridge/starmap/starmap-memory.mjs'
import stars from '../electron/cetvia-chat-stars.cjs'

test('only disclosed messages enter the snapshot and the same bridge row survives rolling-index changes', () => {
  const at = Date.now()
  const history = { ok:true, chatMode:'existing-bridge', messages:[
    { id:'private', role:'user', at, text:'其他通道' },
    { id:'user-1', role:'user', at, text:'第一问', requestId:'turn1', panelScoped:true },
    { id:'user-2', role:'user', at, text:'另一问', requestId:'turn2', panelScoped:true },
    { id:'assistant:' + at + ':3', role:'assistant', at, text:'第一问的回复', requestId:'turn1', panelScoped:true },
  ] }
  assert.throws(() => stars.embeddedCandidate(history, 'private'))
  const candidate = stars.embeddedCandidate(history, history.messages.at(-1).id)
  assert.equal(candidate.question.text,'第一问')
  history.messages.at(-1).id = 'assistant:' + at + ':8'
  assert.equal(stars.embeddedCandidate(history, history.messages.at(-1).id).key, candidate.key)
  history.messages.at(-1).requestId = 'unmatched'
  assert.equal(stars.embeddedCandidate(history, history.messages.at(-1).id).question, null)
})

test('chat stars deduplicate across connections, show full original text, and undo checks instance and edits', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cetvia-chat-star-'))
  const local = path.join(root,'local')
  fs.mkdirSync(local)
  const memory = createCetviaMemory({local}), second = createCetviaMemory({local})
  const chart = createStarmapReader(path.join(local,'memory.db'))
  t.after(() => { chart.close(); second.close(); memory.close(); fs.rmSync(root,{recursive:true,force:true}) })
  const text = '星'.repeat(4100), at = Date.now()
  const original = stars.modelCandidate({ message:{id:randomUUID(),text,role:'assistant',at},
    question:{text:'上一问',role:'user',at:at-100} })
  const {key,selected,question} = original
  const input = {key,title:'摘录',messages:[question,selected]}
  assert.throws(() => memory.saveChatStar(input), {code:'CETVIA_MEMORY_DISABLED'})
  assert.throws(() => memory.saveChatStar({...input, title:'', enableMemory:true}), {code:'CETVIA_MEMORY_INPUT_INVALID'})
  assert.equal(second.status().enabled,false)
  const saved = memory.saveChatStar({...input,enableMemory:true})
  assert.equal(second.status().enabled,true)
  assert.deepEqual(second.saveChatStar({...input,title:'重复打开'}),saved)
  assert.equal(memory.status().count,1)
  const entry = {level:'fact',id:key}
  assert.equal(second.read(entry).content.length,4000)
  assert.equal(second.read(entry,{withOrigin:true}).origin.messages.at(-1).text,text)
  assert.equal(chart.catalog().memories[0].hasOrigin,true)
  second.undoChatStar(key,saved.stamp,saved.revision)
  assert.equal(memory.chatStarState(key),null)
  const again = memory.saveChatStar(input)
  assert.throws(() => second.undoChatStar(key,saved.stamp,saved.revision), {code:'CETVIA_STAR_CONFLICT'})
  second.update({...entry,title:'我的新标题'})
  assert.equal(memory.chatStarState(key).canUndo,false)
  assert.throws(() => memory.undoChatStar(key,again.stamp,again.revision), {code:'CETVIA_STAR_CONFLICT'})
  assert.equal(second.read(entry).title,'我的新标题')
})
