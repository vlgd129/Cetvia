<script setup lang="ts">
import { nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { pendingChatDraft, chatDraftAbility as draftAbility } from '@/api/chatHandoff'
import { cetvia, type ChatToolReceipt, type ModelHistoryContext, type ModelHistoryMessage } from '@/cetvia'
import CetviaProfileAvatar from '@/components/CetviaProfileAvatar.vue'
import ChatStarDialog from './ChatStarDialog.vue'
import { pendingChatResult, modelChatSearch, findModelMessages } from '@/api/appSearch'
import { showToast } from '@/components/toast'

const host = ref<HTMLElement>()
const loading = ref(false)
const ready = ref(false)
const modelChat = ref(false)
const partner = ref('伙伴')
type ChatMessage = ModelHistoryMessage & { receipts?: ChatToolReceipt[]; verification?: string; status?: string }
const conversation = ref<ChatMessage[]>([])
const starDialog = ref<InstanceType<typeof ChatStarDialog>>()
let starVisible = false
let stopChatStar: (() => void) | undefined
function showModelStar(entry: ChatMessage, event?: MouseEvent) {
  if (event && window.getSelection()?.toString()) return
  event?.preventDefault()
  const previous = conversation.value[conversation.value.indexOf(entry) - 1]
  const snapshot = (row: ChatMessage) => ({ id: row.id, role: row.role, at: row.at, text: row.content })
  void starDialog.value?.open({ source: 'model', message: snapshot(entry),
    question: entry.role === 'assistant' && previous?.role === 'user' ? snapshot(previous) : undefined })
}
function starVisibility(open: boolean) {
  starVisible = open
  if (open && !modelChat.value) cetvia?.hideChat()
  else updateBounds()
}
const draft = ref('')
const composer = ref<HTMLTextAreaElement>()
const applying = ref(false)
const draftIssue = ref('')
const sending = ref(false)
const modelError = ref('')
const transcript = ref<HTMLElement>()
const historyContext = ref<ModelHistoryContext>()
const historyEnabled = ref(false)
const historyBusy = ref(false)
const historyOpen = ref(false)
const historyIssue = ref('')
const confirmHistory = ref<'disable' | 'clear'>()

async function changeHistory(action: 'read' | 'enable' | 'disable' | 'clear') {
  if (!cetvia?.modelHistory || historyBusy.value || sending.value) return
  const context = historyContext.value
  if (action !== 'read' && !context) return
  historyBusy.value = true
  try {
    const saved = await cetvia.modelHistory(action === 'read' ? { action } : { ...context!, action })
    if (!saved.ok) throw Error(saved.error || '读取或更新聊天记录失败。')
    const switched = context && (saved.scope !== context.scope || saved.epoch !== context.epoch || saved.volatile !== context.volatile)
    if ((action === 'read' && (!context || switched)) || action === 'disable' || action === 'clear') {
      conversation.value = saved.messages
      if (context) draftAbility.value = undefined
      if (switched || action === 'clear' || action === 'disable') draft.value = ''
      await nextTick()
      transcript.value?.scrollTo({ top: transcript.value.scrollHeight })
    }
    historyContext.value = { scope: saved.scope, epoch: saved.epoch, volatile: saved.volatile }
    historyEnabled.value = saved.enabled
    historyIssue.value = saved.error || ''
    confirmHistory.value = undefined
    if (action === 'read' && saved.error) historyOpen.value = true
    if (action !== 'read') showToast(action === 'enable' ? '已开启，接下来的对话将保存在本机。'
      : action === 'disable' ? '已关闭保存，并清空该模型的聊天记录。' : '已清空该模型的聊天记录。')
  } catch (e) {
    historyIssue.value = e instanceof Error ? e.message : '聊天记录暂时不可用。'
    historyOpen.value = true
  } finally { historyBusy.value = false }
}

async function send() {
  const content = draft.value.trim()
  if (!cetvia || sending.value || historyBusy.value || !content) return
  const user: ChatMessage = { id: crypto.randomUUID(), at: Date.now(), role: 'user', content }
  const history = [...conversation.value.slice(-22), user].map(({ role, content }) => ({ role, content }))
  modelError.value = ''
  sending.value = true
  try {
    const ability = draftAbility.value
    const context = historyContext.value
    if (cetvia.modelHistory && !context) throw Error('请先重新载入当前模型的聊天记录。')
    const turn = context && { ...context, id: user.id, at: user.at }
    const response = await cetvia.distributionChat(turn || ability ? { history, ability, turn } : history)
    if (!response.ok || !response.message) throw Error(response.error || '模型没有返回回复。')
    conversation.value.push(user, { id: response.answerId || crypto.randomUUID(), at: response.answeredAt || Date.now(), role: 'assistant', content: response.message,
      receipts: response.receipt ? [response.receipt] : undefined, verification: response.verification })
    if (!response.awaitingTool) draftAbility.value = undefined
    if (response.historyWarning) { historyIssue.value = response.historyWarning; historyOpen.value = true }
    draft.value = ''
    await nextTick()
    transcript.value?.scrollTo({ top: transcript.value.scrollHeight })
  } catch (e) { modelError.value = e instanceof Error ? e.message : '发送失败，可重试。' }
  finally { sending.value = false }
}
async function searchAction(entry: ChatMessage, action: 'open' | 'resume') {
  if (!cetvia || sending.value || !entry.verification) return
  sending.value = true
  entry.status = ''
  try {
    const context = historyContext.value
    const result = await cetvia.distributionSearchAction(entry.verification, action, context && { ...context, messageId: entry.id })
    if (!result.ok || !result.message) throw Error(result.error || '搜索恢复失败。')
    if (result.receipt) entry.receipts = [...(entry.receipts || []), result.receipt].slice(-24)
    if (action === 'open') entry.status = result.message
    else { entry.content = result.message; entry.verification = result.verification }
    if (result.historyWarning) { historyIssue.value = result.historyWarning; historyOpen.value = true }
  } catch (e) { entry.status = e instanceof Error ? e.message : '搜索恢复失败。' }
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
let retryDraft: ReturnType<typeof setTimeout> | undefined
let retries = 0

const searchModel = (query: string) => findModelMessages(conversation.value, partner.value, query)
async function locateMessage() {
  const key = pendingChatResult.value
  if (!active || drawerOpen || !ready.value || !key) return
  pendingChatResult.value = undefined
  if (modelChat.value) {
    const row = transcript.value?.querySelector<HTMLElement>('[data-chat-message="' + CSS.escape(key) + '"]')
    if (row) {
      row.scrollIntoView({ block: 'center', behavior: 'instant' })
      row.focus({ preventScroll: true })
      return
    }
  } else if (await cetvia?.focusChatResult?.(key).catch(() => false)) return
  showToast('这条消息已移出当前聊天，可重新搜索。')
}
watch([pendingChatResult, ready], locateMessage, { flush: 'post' })

async function applyHandoff(append = false) {
  const request = pendingChatDraft.value
  if (!active || !ready.value || !request || applying.value) return
  clearTimeout(retryDraft)
  applying.value = true
  try {
    let status: 'ok' | 'occupied' | 'long' | 'busy'
    if (modelChat.value) {
      const combined = draft.value ? draft.value + '\n\n' + request.text : request.text
      if (sending.value) status = 'busy'
      else if (draft.value && !append) status = 'occupied'
      else if (combined.length > 8192) status = 'long'
      else {
        draft.value = combined
        draftAbility.value = request.ability
        composer.value?.focus()
        status = 'ok'
      }
    } else {
      status = await cetvia?.addChatDraft?.(request.text, append) ?? 'busy'
    }
    if (request !== pendingChatDraft.value) return
    if (status === 'ok') { pendingChatDraft.value = undefined; return }
    draftIssue.value = status === 'occupied' ? '输入框已有草稿。要把新内容接在后面吗？'
      : status === 'long' ? '合并后超过聊天字数限制，请先精简输入框中的草稿。'
      : '输入框暂时不可编辑，聊天就绪后可加入草稿。'
    if (status === 'busy' && active && retries++ < 8) {
      retryDraft = setTimeout(() => { void applyHandoff(append) }, 500)
    }
  } catch {
    draftIssue.value = '暂时无法填入聊天，请重试。'
  } finally { applying.value = false }
}

watch([pendingChatDraft, ready], () => {
  clearTimeout(retryDraft)
  retries = 0
  draftIssue.value = ''
  void applyHandoff()
}, { flush: 'post' })

function updateBounds() {
  if (!host.value || !cetvia || !active || drawerOpen || starVisible || modelChat.value) return
  const { x, y, width, height } = host.value.getBoundingClientRect()
  cetvia.chatBounds({ x, y, width, height })
}

function syncAppearanceDrawer(event: Event) {
  drawerOpen = Boolean((event as CustomEvent).detail)
  if (!active) return
  if (drawerOpen) cetvia?.hideChat()
  else { updateBounds(); void locateMessage() }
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
      modelChatSearch.value = searchModel
      partner.value = settings.partnerName || '伙伴'
      await changeHistory('read')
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
  stopChatStar = cetvia.onChatStarRequested?.(id => {
    if (active && !drawerOpen && !modelChat.value) void starDialog.value?.open({ source: 'desktop', id })
  })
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
  else {
    if (modelChat.value) await changeHistory('read')
    void applyHandoff()
    void locateMessage()
  }
})

onDeactivated(() => {
  clearTimeout(retryDraft)
  active = false
  if (starVisible) starDialog.value?.close()
  drawerOpen = false
  cetvia?.hideChat()
})

onBeforeUnmount(() => {
  stopChatStar?.()
  if (modelChatSearch.value === searchModel) modelChatSearch.value = undefined
  draftAbility.value = undefined
  clearTimeout(retryDraft)
  active = false
  resize?.disconnect()
  window.removeEventListener('resize', updateBounds)
  window.removeEventListener('cetvia:appearance-drawer', syncAppearanceDrawer)
  cetvia?.hideChat()
})
</script>

<template>
  <section class="chat-layout" aria-label="Cetvia 本机聊天">
    <ChatStarDialog ref="starDialog" @visibility="starVisibility" />
    <aside v-if="pendingChatDraft && (draftIssue || !ready)" class="handoff" aria-live="polite">
      <div><strong>待加入的聊天草稿</strong><p>{{ draftIssue || '正在等待聊天就绪…' }}</p></div>
      <button v-if="ready" type="button" :disabled="applying" @click="applyHandoff(true)">加入输入框</button>
      <button type="button" :disabled="applying" @click="pendingChatDraft = undefined">取消</button>
    </aside>
    <div ref="host" class="chat-host">
    <div v-if="modelChat" class="model-chat">
      <header class="conversation-heading">
        <strong v-if="conversation.length">{{ partner }}</strong><small v-if="conversation.length">模型已连接</small>
        <router-link class="recent-stars" to="/starmap?mode=local&list=recent">最近收藏</router-link>
        <button v-if="cetvia?.modelHistory" type="button" class="history-entry" aria-controls="model-history-options"
          :aria-expanded="historyOpen" @click="historyOpen = !historyOpen; confirmHistory = undefined">聊天记录<span>{{ historyEnabled ? '已保存到本机' : '临时对话' }}</span></button>
      </header>
      <section v-if="historyOpen" id="model-history-options" class="history-options" aria-label="本机聊天记录">
        <p>{{ historyEnabled ? '此模型最近 100 轮问答会保存在这台电脑，重新打开即可接着聊。' : '临时对话会在退出后清空。可开启本机保存，保留接下来的 100 轮问答。' }}</p>
        <p v-if="historyIssue" role="status">{{ historyIssue }}</p>
        <div v-if="confirmHistory">
          <strong>{{ confirmHistory === 'disable' ? '关闭保存并清空此模型的聊天记录？' : '清空此模型的聊天记录？' }}</strong>
          <button type="button" :disabled="historyBusy || sending" @click="changeHistory(confirmHistory)">{{ confirmHistory === 'disable' ? '确认关闭并清空' : '确认清空' }}</button>
          <button type="button" @click="confirmHistory = undefined">取消</button>
        </div>
        <div v-else>
          <button v-if="historyIssue || modelError" type="button" :disabled="historyBusy || sending" @click="changeHistory('read')">重新载入</button>
          <button v-if="historyContext && !historyEnabled && !historyContext.volatile" type="button" :disabled="historyBusy || sending" @click="changeHistory('enable')">开启本机保存</button>
          <button v-if="historyEnabled" type="button" :disabled="historyBusy || sending" @click="confirmHistory = 'disable'">关闭保存</button>
          <button v-if="conversation.length" type="button" :disabled="historyBusy || sending" @click="confirmHistory = 'clear'">清空对话</button>
        </div>
      </section>
      <div ref="transcript" class="transcript" :class="{ 'is-empty': !conversation.length }" role="log" aria-live="polite">
        <div v-if="!conversation.length" class="chat-welcome">
          <CetviaProfileAvatar class="welcome-avatar" :label="partner" />
          <h2>和{{ partner }}聊聊</h2>
          <small class="connected">模型已连接</small>
        </div>
        <article v-for="entry in conversation" :key="entry.id" :data-chat-message="entry.id" tabindex="-1" :class="{ outgoing: entry.role === 'user' }" @contextmenu="showModelStar(entry,$event)">
          <div class="star-byline"><b>{{ entry.role === 'user' ? '你' : partner }}</b><button type="button" class="chat-star-action" title="存为星辰" aria-label="存为星辰" @click="showModelStar(entry)">☆</button></div><p>{{ entry.content }}</p>
          <details v-if="entry.receipts?.length" class="tool-receipts">
            <summary>{{ entry.receipts.length === 1 ? entry.receipts[0].label + ' · ' + entry.receipts[0].summary : entry.receipts.length + ' 次工具调用' }}</summary>
            <ul><li v-for="(receipt, r) in entry.receipts" :key="r"><code>{{ receipt.name }}</code> · {{ receipt.label }} · {{ receipt.summary }}</li></ul>
          </details>
          <div v-if="entry.verification" class="search-recovery">
            <button type="button" :disabled="sending" @click="searchAction(entry, 'open')">打开抖音验证窗口</button>
            <button type="button" :disabled="sending" @click="searchAction(entry, 'resume')">继续搜索</button>
          </div>
          <small v-if="entry.status" role="status">{{ entry.status }}</small>
        </article>
        <p v-if="sending" class="waiting">正在等待回复…</p>
      </div>
      <p v-if="modelError" class="chat-error" role="alert">{{ modelError }}</p>
      <form @submit.prevent="send">
        <textarea ref="composer" v-model="draft" :disabled="sending" maxlength="8192" rows="2" placeholder="输入消息…" aria-label="消息" @keydown.ctrl.enter.prevent="send" />
        <div class="composer-actions"><kbd>Ctrl + Enter</kbd><button :disabled="sending || historyBusy || !draft.trim()">发送</button></div>
      </form>
    </div>
    <div v-else-if="!ready" class="placeholder">
      <p role="status">{{ cetvia ? message : '请在 Cetvia 桌面窗口打开本机聊天。' }}</p>
      <button v-if="cetvia && !loading" type="button" @click="launch">重新打开聊天</button>
    </div>
    </div>
  </section>
</template>

<style scoped>
.model-chat {
  width: min(100%, 900px); height: 100%; min-height: 0;
  display: flex; flex-direction: column; padding: 18px var(--wc-content-gutter) clamp(16px, 4vh, 38px);
}
.conversation-heading { display: flex; align-items: baseline; gap: 12px; border-bottom: 1px solid var(--wc-line); padding: 0 0 12px; }
.history-entry,.history-options button { color: var(--wc-ink); background: var(--wc-control); border: 1px solid var(--wc-line); border-radius: 9px; font: inherit; font-size: 12px; cursor: pointer; padding: 5px 10px; }
.recent-stars { margin-inline-start: auto; font-size: 13px; color: var(--wc-ink-2); text-decoration: none; }
.recent-stars:hover { text-decoration: underline; }
.history-entry span { margin-inline-start: 7px; color: var(--wc-muted); }
.history-options { padding: 10px 12px; margin-block: 4px; background: var(--wc-panel); border: 1px solid var(--wc-line); border-radius: 12px; font-size: 13px; }
.history-options p { margin: 0 0 6px; }
.history-options div { display: flex; flex-wrap: wrap; align-items: center; gap: 7px; }
.star-byline { display: flex; align-items: center; gap: 5px; }
.chat-star-action { color: var(--wc-muted); padding: 1px 5px; font-size: 16px; background: transparent; border: 0; border-radius: 5px; cursor: pointer; }
.chat-star-action:hover, .chat-star-action:focus-visible { color: var(--wc-ink); background: var(--wc-warm); }
.model-chat small, .waiting { color: var(--wc-ink-2); font-size: 12px; }
.tool-receipts { color: var(--wc-ink-2); font-size: 12px; }
.tool-receipts summary { cursor: pointer; }
.tool-receipts ul { margin: 6px 0; padding-inline-start: 1.35em; overflow-wrap: anywhere; }
.transcript { flex: 1; min-height: 0; overflow: auto; padding: 12px 0; }
.transcript.is-empty { display: grid; align-content: center; justify-items: center; padding-bottom: 4vh; }
.chat-welcome { text-align: center; color: var(--wc-ink); text-shadow: var(--wc-text-shadow); }
.chat-welcome { position: relative; isolation: isolate; padding: 21px 34px; }
.chat-welcome::before, .chat-welcome::after { content: ''; position: absolute; z-index: -1; left: 50%; top: 6px; width: 150px; height: 90px; border: 1px solid rgb(216 233 223 / .32); border-radius: 50%; transform: translateX(-50%) rotate(-22deg); pointer-events: none; }
.chat-welcome::after { width: 164px; transform: translateX(-50%) rotate(-35deg); border-color: rgb(233 213 176 / .25); }
.welcome-avatar { width: 76px; height: 76px; border: 1px solid var(--wc-line); border-radius: 26px; box-shadow: var(--wc-shadow); }
.chat-welcome h2 { margin: 15px 0 5px; font-size: clamp(24px, 2.8vw, 36px); font-weight: 580; line-height: 1.3; overflow-wrap: anywhere; }
.connected::before { content: ''; display: inline-block; width: 6px; height: 6px; margin-right: 7px; border-radius: 50%; background: var(--wc-action); }
.transcript article { display: grid; justify-items: start; gap: 3px; margin: 0 0 16px; }
.transcript article.outgoing { justify-items: end; }
.transcript article:focus { outline: none; }
.transcript article:focus p { outline: 2px solid var(--wc-focus); outline-offset: 3px; }
.transcript article b { color: var(--wc-muted); font-weight: 500; font-size: 12px; text-shadow: var(--wc-text-shadow); }
.transcript article p { max-width: min(84%, 65ch); margin: 0; padding: 10px 15px; color: var(--wc-ink); background: var(--wc-panel); border: 1px solid var(--wc-line); border-radius: 5px 15px 15px; white-space: pre-wrap; overflow-wrap: anywhere; text-shadow: var(--wc-text-shadow); }
.transcript .outgoing p { border-color: color-mix(in srgb, var(--wc-action) 38%, transparent); border-radius: 15px 5px 15px 15px; }
.model-chat form { border: 1px solid var(--wc-line); border-radius: 18px; padding: 12px; background: var(--wc-panel); backdrop-filter: var(--wc-glass-filter); box-shadow: var(--wc-shadow); }
.model-chat form:focus-within { border-color: var(--wc-focus); box-shadow: 0 0 0 2px rgb(170 232 216 / .10), 0 4px 26px rgb(76 163 152 / .17); }
@media (prefers-reduced-motion: no-preference) {
  :root[data-interface-motion='on'] .model-chat form { transition: box-shadow 180ms ease-out, border-color 180ms ease-out; }
  :root[data-interface-motion='on'] .chat-welcome::after { animation: welcome-orbit 950ms ease-out both; }
}
@keyframes welcome-orbit { from { opacity: .12; transform: translateX(-50%) rotate(-59deg); } to { opacity: 1; transform: translateX(-50%) rotate(-35deg); } }
.model-chat textarea { display: block; width: 100%; min-height: 40px; padding: 2px 6px; resize: none; font: inherit; color: inherit; border: 0; background: transparent; outline: 0; }
.model-chat textarea::placeholder { color: var(--wc-muted); }
.composer-actions { display: flex; align-items: center; justify-content: flex-end; gap: 10px; }
.composer-actions kbd { color: var(--wc-muted); font: 11px var(--wc-font-ui); }
.composer-actions button { padding: 6px 19px; border: 1px solid transparent; border-radius: 9px; font: 600 13px var(--wc-font-ui); background: var(--wc-action); color: var(--wc-action-ink); cursor: pointer; }
.composer-actions button:disabled { background: var(--wc-warm); color: var(--wc-muted); cursor: default; }
.chat-error { color: var(--wc-alert-ink); overflow-wrap: anywhere; }
.search-recovery { display: flex; flex-wrap: wrap; gap: 6px; }
.search-recovery button { cursor: pointer; border: 1px solid var(--wc-line); border-radius: 8px; padding: 6px 10px; background: var(--wc-control); color: var(--wc-ink); }
@media (max-height: 520px) { .welcome-avatar { width: 46px; height: 46px; border-radius: 14px; } .chat-welcome h2 { font-size: 21px; margin-top: 6px; } }
.chat-host {
  flex: 1;
  min-height: 0;
  display: grid;
  place-items: center;
  color: #edf6ff;
  background: transparent;
}
.chat-layout { height: 100%; min-height: 0; display: flex; flex-direction: column; }
.handoff { display: flex; align-items: center; gap: 8px; padding: 8px var(--wc-content-gutter); background: var(--wc-panel); border-bottom: 1px solid var(--wc-line); }
.handoff div { flex: 1; }
.handoff p { margin: 2px 0; color: var(--wc-ink-2); font-size: var(--wc-font-sm); }
.handoff button { border: 1px solid var(--wc-line); border-radius: var(--wc-radius-sm); color: var(--wc-ink); background: var(--wc-control); padding: 6px 10px; cursor: pointer; }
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
