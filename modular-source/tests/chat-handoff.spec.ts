import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { openChatDraft, pendingChatDraft } from '../src/api/chatHandoff'

const navigation = vi.hoisted(() => ({ currentRoute: { value: { path: '/chat' } }, push: vi.fn() }))
vi.mock('@/router', () => ({ default: navigation }))

describe('能力和星图带入聊天', () => {
  beforeEach(() => {
    navigation.currentRoute.value.path = '/chat'
    navigation.push.mockReset()
  })
  afterEach(() => { pendingChatDraft.value = undefined })
  it('keeps text out of the URL and preserves the first pending draft', async () => {
    await openChatDraft('  再聊聊那场雨  ')
    expect(navigation.push).toHaveBeenCalledWith('/chat')
    await expect(openChatDraft('另一条草稿')).rejects.toThrow('待加入')
    expect(pendingChatDraft.value?.text).toBe('再聊聊那场雨')
  })
  it('a blocked navigation frees the slot for another attempt', async () => {
    navigation.currentRoute.value.path = '/setup'
    await expect(openChatDraft('试试抖音')).rejects.toThrow('完成设置')
    expect(pendingChatDraft.value).toBeUndefined()
    navigation.currentRoute.value.path = '/chat'
    await openChatDraft('试试抖音', { id: 'douyin' })
    expect(pendingChatDraft.value?.ability?.id).toBe('douyin')
  })
  it('rejects blank and overlong messages before routing', async () => {
    for (const value of ['   ', '鲸'.repeat(2001)]) await expect(openChatDraft(value)).rejects.toThrow()
    expect(navigation.push).not.toHaveBeenCalled()
  })
})
