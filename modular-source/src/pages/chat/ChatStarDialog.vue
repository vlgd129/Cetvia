<script setup lang="ts">
import { ref, nextTick, computed } from 'vue'
import { useRouter } from 'vue-router'
import { cetvia, type ChatStarResponse } from '@/cetvia'
import { invalidateLocalMemory } from '@/api/panelReads'
import { apiClient } from '@/api/client'
import { useProfileStore } from '@/stores/profile'

const emit = defineEmits<{ visibility: [open: boolean] }>()
const router = useRouter()
const dialog = ref<HTMLDialogElement>()
const info = ref<ChatStarResponse>({})
const profile = useProfileStore()
const destination = computed(() => info.value.target === 'bridge' ? profile.displayName + '的星图' : '这台电脑的记忆库')
const title = ref(''), includeQuestion = ref(false), busy = ref(false), notice = ref('')
let version = 0

function close() {
  version++
  const token = info.value.token
  if (token) void cetvia?.chatStar('close', { token }).catch(() => {})
  info.value = {}
  dialog.value?.close()
  emit('visibility', false)
}
async function open(input: Record<string, unknown>) {
  if (!cetvia || dialog.value?.open) return
  const current = ++version
  info.value = {}
  notice.value = ''
  busy.value = true
  emit('visibility', true)
  dialog.value?.showModal()
  try {
    const result = await cetvia.chatStar('prepare', { ...input, access: { origin: apiClient.baseUrl, token: apiClient.token } })
    if (version !== current) return
    info.value = result
    title.value = result.saved?.title || Array.from(result.selected?.text.trim().split(/\r?\n/)[0] || '').slice(0, 40).join('')
    includeQuestion.value = result.saved?.includesQuestion ?? false
    await nextTick()
    dialog.value?.querySelector('input[type=text]')?.scrollIntoView({ block: 'nearest' })
  } catch { if (version === current) notice.value = '暂时无法打开这条消息。' }
  finally { if (version === current) busy.value = false }
}
async function submit(action: 'save' | 'undo') {
  if (!cetvia || busy.value || !info.value.token) return
  const current = version
  busy.value = true
  notice.value = ''
  try {
    const result = await cetvia.chatStar(action, { token: info.value.token, title: title.value.trim(),
      access: { origin: apiClient.baseUrl, token: apiClient.token },
      enableMemory: action === 'save' && info.value.target === 'local' && info.value.disabled === true,
      includeQuestion: includeQuestion.value, stamp: info.value.saved?.stamp, revision: info.value.saved?.revision })
    if (current !== version) return
    if (result.error) {
      if (result.disabled) info.value.disabled = true
      notice.value = result.error
      return
    }
    info.value = { ...info.value, saved: result.saved, disabled: false }
    if (result.saved) { title.value = result.saved.title; includeQuestion.value = result.saved.includesQuestion }
    notice.value = action === 'undo' ? '已撤销保存。' : '已保存到' + destination.value + '。'
    if (info.value.target !== 'bridge') invalidateLocalMemory()
  } catch { if (version === current) notice.value = '操作未完成，请重新打开核对。' }
  finally { if (version === current) busy.value = false }
}
function locate() {
  const focus = info.value.saved?.key
  if (!focus) return
  const mode = info.value.target ?? 'local'
  close()
  void router.push({ path: '/starmap', query: { mode, focus } })
}
defineExpose({ open, close })
</script>
<template>
  <dialog ref="dialog" class="star-dialog" aria-labelledby="chat-star-title" @cancel.prevent="close">
    <header><span aria-hidden="true">✦</span><h2 id="chat-star-title">{{ info.saved ? '已存为星辰' : '存为星辰' }}</h2></header>
    <template v-if="info.selected">
      <p v-if="!info.saved" class="hint">保存到{{ destination }}</p>
      <p v-if="info.disabled && info.target === 'local'" class="hint">本机记忆当前关闭。启用后，这条消息会保存在此电脑，已有的本机记忆也会重新显示。</p>
      <label class="title">星辰标题<input v-model="title" type="text" maxlength="160" :readonly="!!info.saved" :disabled="busy"></label>
      <blockquote>{{ info.selected.text }}</blockquote>
      <p v-if="info.target === 'bridge' && Array.from(info.selected.text.trim()).length > 200" class="hint">星图卡片会显示 200 字以内的摘录。点「查看当时的对话」可读完整原文。</p>
      <p v-else-if="info.target !== 'bridge' && info.selected.text.length > 4000" class="hint">可在星图的「查看当时的对话」里阅读完整原文。</p>
      <label v-if="info.question" class="question"><input v-model="includeQuestion" type="checkbox" :disabled="busy || !!info.saved">附带上一问</label>
      <blockquote v-if="info.question && includeQuestion" class="previous">{{ info.question.text }}</blockquote>
      <p v-if="info.saved && !info.saved.canUndo" class="hint">这颗星辰已经过编辑，可在星图中查看。</p>
    </template>
    <p v-if="info.error || notice || (busy && !info.selected)" role="status">{{ info.error || notice || '正在读取消息…' }}</p>
    <footer>
      <button type="button" @click="close">{{ info.saved || info.error ? '关闭' : '取消' }}</button>
      <button v-if="info.saved?.canUndo" type="button" :disabled="busy" @click="submit('undo')">撤销保存</button>
      <button v-if="info.saved" type="button" class="primary" :disabled="busy" @click="locate">在星图中查看</button>
      <button v-else-if="info.selected" type="button" class="primary" :disabled="busy || !title.trim()" @click="submit('save')">{{ info.disabled && info.target === 'local' ? '启用并保存这条' : '保存星辰' }}</button>
    </footer>
  </dialog>
</template>
<style scoped>
.star-dialog { box-sizing: border-box; width: min(440px, calc(100vw - 32px)); max-height: calc(100vh - 40px); overflow: auto; padding: 22px; background: var(--wc-panel-solid, #102634); color: var(--wc-ink); border: 1px solid var(--wc-line); border-radius: 18px; box-shadow: var(--wc-shadow-pop); }
.star-dialog::backdrop { background: #05111dc9; }
header, footer, .question { display: flex; align-items: center; gap: 9px; }
header span { color: #e6cd91; font-size: 22px; }
h2 { font-size: 19px; margin: 0; }
.title { display: grid; gap: 5px; margin: 18px 0 8px; }
.title input, button { font: inherit; color: inherit; border: 1px solid var(--wc-line); border-radius: 8px; background: var(--wc-control); padding: 7px 10px; }
blockquote { max-height: 120px; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; margin: 11px 0; border-left: 2px solid #90b7c8; padding: 3px 12px; }
.previous, .hint { color: var(--wc-muted); font-size: 12px; }
footer { flex-wrap: wrap; justify-content: flex-end; margin-top: 20px; }
button { cursor: pointer; }
.primary { color: var(--wc-action-ink); background: var(--wc-action); }
</style>
