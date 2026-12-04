<script setup lang="ts">
import { nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { cetvia } from '@/cetvia'

const host = ref<HTMLElement>()
const loading = ref(false)
const ready = ref(false)
const modelChat = ref(false)
const partner = ref('伙伴')
type ChatMessage = { role: 'assistant' | 'user'; content: string }
const conversation = ref<ChatMessage[]>([])
const draft = ref('')
const sending = ref(false)
const modelError = ref('')
const transcript = ref<HTMLElement>()

async function send() {
  const content = draft.value.trim()
  if (!cetvia || sending.value || !content) return
  const user: ChatMessage = { role: 'user', content }
  const history = [...conversation.value.slice(-22), user]
  modelError.value = ''
  sending.value = true
  try {
    const response = await cetvia.distributionChat(history)
    if (!response.ok || !response.message) throw Error(response.error || '模型没有返回回复。')
    conversation.value.push(user, { role: 'assistant', content: response.message })
    draft.value = ''
    await nextTick()
    transcript.value?.scrollTo({ top: transcript.value.scrollHeight })
  } catch (e) { modelError.value = e instanceof Error ? e.message : '发送失败，可重试。' }
  finally { sending.value = false }
}
const message = ref('正在打开 Cetvia 聊天…')
const messages: Record<string, string> = {
  CETVIA_PACKAGE_NOT_FOUND: '找不到 Cetvia 服务。请选择整合包目录。',
  CETVIA_OTHER_MODE: '该整合包当前使用另一种模式。请先关闭它，再打开聊天。',
  CETVIA_CONTROL_TIMEOUT: '启动时间较长。可以重试。',
  CETVIA_CONTROL_FAILED: '无法启动 Cetvia 服务。请检查整合包是否完整。',
  CETVIA_SELECTION_CANCELLED: '已取消选择 Cetvia 整合包。',
  CETVIA_UNLOCK_FAILED: '暂时无法自动解锁本机聊天，请重新打开。',
}
let resize: ResizeObserver | undefined
let active = false
let drawerOpen = false

function updateBounds() {
  if (!host.value || !cetvia || !active || drawerOpen || modelChat.value) return
  const { x, y, width, height } = host.value.getBoundingClientRect()
  cetvia.chatBounds({ x, y, width, height })
}

function syncAppearanceDrawer(event: Event) {
  drawerOpen = Boolean((event as CustomEvent).detail)
  if (!active) return
  if (drawerOpen) cetvia?.hideChat()
  else updateBounds()
}

async function launch() {
  if (!cetvia || loading.value || ready.value || !active) return
  loading.value = true
  message.value = '正在连接并解锁本机聊天…'
  try {
    const settings = await cetvia.onboardingStatus?.()
    if (!active) return
    if (settings?.providerChat) {
      modelChat.value = true
      partner.value = settings.partnerName || '伙伴'
      ready.value = true
      return
    }
    updateBounds()
    const result = await cetvia.openChat()
    if (!active) return
    if (result.ok) {
      ready.value = true
    } else {
      message.value = Object.hasOwn(messages, result.code) ? messages[result.code] : '暂时无法打开 Cetvia 聊天。'
    }
  } catch {
    if (active) message.value = '暂时无法打开 Cetvia 聊天。'
  } finally {
    loading.value = false
  }
}

onMounted(() => {
  if (!cetvia || !host.value) return
  resize = new ResizeObserver(updateBounds)
  resize.observe(host.value)
  window.addEventListener('resize', updateBounds)
  window.addEventListener('cetvia:appearance-drawer', syncAppearanceDrawer)
})

onActivated(async () => {
  active = true
  await nextTick()
  if (!active) return
  updateBounds()
  if (!ready.value) void launch()
})

onDeactivated(() => {
  active = false
  drawerOpen = false
  cetvia?.hideChat()
})

onBeforeUnmount(() => {
  active = false
  resize?.disconnect()
  window.removeEventListener('resize', updateBounds)
  window.removeEventListener('cetvia:appearance-drawer', syncAppearanceDrawer)
  cetvia?.hideChat()
})
</script>

<template>
  <section ref="host" class="chat-host" aria-label="Cetvia 本机聊天">
    <div v-if="modelChat" class="model-chat">
      <header><strong>{{ partner }}</strong><small>模型已连接</small></header>
      <div ref="transcript" class="transcript" role="log" aria-live="polite">
        <p v-if="!conversation.length">发一句话，开始和{{ partner }}聊天。</p>
        <article v-for="(entry,i) in conversation" :key="i"><b>{{ entry.role === 'user' ? '你' : partner }}</b><p>{{ entry.content }}</p></article>
        <p v-if="sending">正在等待回复…</p>
      </div>
      <p v-if="modelError" role="alert">{{ modelError }}</p>
      <form @submit.prevent="send"><textarea v-model="draft" :disabled="sending" maxlength="8192" placeholder="输入消息" aria-label="消息" @keydown.ctrl.enter.prevent="send" /><button :disabled="sending || !draft.trim()">发送</button></form>
    </div>
    <div v-else-if="!ready" class="placeholder">
      <p role="status">{{ cetvia ? message : '请在 Cetvia 桌面窗口打开本机聊天。' }}</p>
      <button v-if="cetvia && !loading" type="button" @click="launch">重新打开聊天</button>
    </div>
  </section>
</template>

<style scoped>
.model-chat{width:100%;height:100%;min-height:0;display:flex;flex-direction:column;gap:.8rem;padding:.8rem}
.model-chat header,.model-chat form{display:flex;gap:1rem;align-items:center}.model-chat small{color:var(--wc-muted,#a1c2cc)}
.transcript{flex:1;overflow:auto}.transcript article{margin:1em 0}.transcript p{margin:.35em 0;white-space:pre-wrap;overflow-wrap:anywhere}
.model-chat textarea,.model-chat button{font:inherit;color:inherit;background:var(--wc-panel);border:1px solid #95bcd755;border-radius:.6rem;padding:.65rem}.model-chat textarea{flex:1;resize:vertical}
.chat-host {
  height: 100%;
  min-height: 240px;
  display: grid;
  place-items: center;
  color: #edf6ff;
  background: transparent;
}
.placeholder {
  max-width: min(32rem, 90%);
  padding: 16px 22px;
  text-align: center;
  background: var(--wc-panel);
  border: 1px solid rgba(162, 204, 243, 0.34);
  border-radius: 14px;
  backdrop-filter: var(--wc-glass-filter);
}
.placeholder p { margin: 0; }
.placeholder button {
  margin-top: 12px;
  color: inherit;
  background: rgba(130, 190, 240, 0.18);
  border: 1px solid #517699;
  padding: 7px 12px;
  border-radius: 8px;
  font: inherit;
  cursor: pointer;
}
</style>
