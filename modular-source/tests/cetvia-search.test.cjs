const test = require('node:test')
const assert = require('node:assert/strict')
const { searchShortcut, findHistory } = require('../electron/cetvia-search.cjs')

test('only the single unmodified Ctrl+K chord activates search', () => {
  const shortcut = { type: 'keyDown', key: 'K', control: true }
  assert.ok(searchShortcut(shortcut))
  for (const change of [{ shift: true }, { alt: true }, { meta: true }, { control: false }, { isAutoRepeat: true }, { type: 'keyUp' }]) {
    assert.ok(!searchShortcut({ ...shortcut, ...change }))
  }
})

test('existing DSH history is scoped, bounded and stable when rolling message ids change', () => {
  const row = { id: 'assistant:1337:12', role: 'assistant', text: '海风'.repeat(90) + 'WALLPAPER', at: 1337, panelScoped: true }
  const state = { ok: true, chatMode: 'existing-bridge', messages: [
    { ...row, text:'wallpaper-hidden', panelScoped: false }, row,
  ] }
  const [hit, ...others] = findHistory(state, 'wallpaper')
  assert.deepEqual(others, [])
  assert.ok(hit.detail.includes('WALLPAPER'))
  assert.equal(hit.key, findHistory({ ...state, messages: [{ ...row, id: 'assistant:1337:11' }] }, 'wallpaper')[0].key)
  assert.deepEqual(findHistory({ ...state, chatMode: 'unknown' }, 'wallpaper'), [])
  assert.deepEqual(findHistory({ ...state, messages: [row, ...Array(100).fill({ ...row, text: '后续消息' })] }, 'wallpaper'), [])
})
