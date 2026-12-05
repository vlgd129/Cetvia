import { shallowRef } from 'vue'

export type ChatAbility = { id: string; module?: boolean }
export const chatDraftAbility = shallowRef<ChatAbility>()
export const pendingChatDraft = shallowRef<{ text: string; ability?: ChatAbility }>()

export async function openChatDraft(text: string, ability?: ChatAbility) {
  const content = text.trim()
  if (!content || Array.from(content).length > 2000) throw Error('带入聊天的文字需要在 1 到 2000 字之间。')
  if (pendingChatDraft.value) throw Error('聊天中还有一份待加入的草稿，请先处理。')
  const request = { text: content, ability }
  pendingChatDraft.value = request
  try {
    const { default: router } = await import('@/router')
    await router.push('/chat')
    if (router.currentRoute.value.path !== '/chat') throw Error('请先完成设置，再打开聊天。')
  } catch (error) {
    if (pendingChatDraft.value === request) pendingChatDraft.value = undefined
    throw error
  }
}
