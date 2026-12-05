<script setup lang="ts">
/**
 * 看屏幕（see_now）—— 把原来那个独立小窗收进控制台。
 *
 * 数据全走本地主进程的文件通道（照抄 dsh-see-now 的协议）：
 *   Cetvia 本地 chat.jsonl   双向对话，每行 {role,text,at}
 *   画面用 desktopCapturer 在主进程取帧，走 IPC 回来
 * 所以这一页在没有 Electron 主进程（纯浏览器开发环境）里只会显示「需要桌面版」。
 */
import { computed, nextTick, onActivated, onBeforeUnmount, onDeactivated, onMounted, ref, watch } from 'vue'
import { usePanelRefresh } from '@/api/panelReads'
import { createPanelPolling, useDocumentVisible } from '@/api/panelPolling'

type Msg = { id?: string; role: 'user' | 'assistant' | 'meta'; text: string; at: number }

type SeeApi = {
  frame: () => Promise<string | null>
  stopCapture?: () => void
  startCapture?: () => void
  chatInit: () => Promise<{ messages: Msg[] }>
  chatPoll: () => Promise<{ messages: Msg[] }>
  chatSend: (text: string) => Promise<{ ok: boolean; id?: string; at?: number; delivered?: boolean; warning?: string; error?: string }>
}


const api = (window as unknown as { seeApi?: SeeApi }).seeApi
const hasDesktop = Boolean(api)
const videoEl = ref<HTMLVideoElement | null>(null)
let stream: MediaStream | null = null
const mode = ref<'' | 'stream' | 'frames'>('')

const shot = ref('')
const capturing = ref(false)
const stopped = ref(false)
const stateText = ref('未采集')
const messages = ref<Msg[]>([])
const recording = ref(false)
const transcribing = ref(false)
const danmaku = ref(false)
const chatOpen = ref(true)
// 按 id 去重：发送不再推游标，自己那句会从文件里再读一遍
const seenIds = new Set<string>()
// 如实显示这条到底送没送到她
const delivery = ref('')
const lastFailed = ref('')
const draft = ref('')
const chatBox = ref<HTMLElement | null>(null)
const lastTick = ref('')

let capturePending = false
let pageActive = true
let chatInitialized = false
// 采集代数：每次开始/停止 +1，异步返回时代数不符就丢弃（防止晚到的帧把状态改回"采集中"）
let capEpoch = 0

const canSend = computed(() => draft.value.trim().length > 0)

async function tickShot() {
  if (!api || !pageActive || mode.value !== 'frames') return
  const epoch = capEpoch
  try {
    const dataUrl = await api.frame()
    if (epoch !== capEpoch) return   // 这一轮已经作废

    if (!dataUrl) throw new Error('取帧返回空')
    shot.value = dataUrl
    capturing.value = true
    stopped.value = false
    stateText.value = '采集中'
    lastTick.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
  } catch (e) {
    if (!pageActive || epoch !== capEpoch) return
    stateText.value = '采集失败'
    lastTick.value = String((e as Error)?.message ?? e).slice(0, 40)
  }
}

async function startStream() {
  const epoch = capEpoch
  const stream2 = await navigator.mediaDevices.getDisplayMedia({
    video: { frameRate: 2 } as MediaTrackConstraints,
    audio: false,
  })
  if (!pageActive || epoch !== capEpoch) {
    stream2.getTracks().forEach((tr) => tr.stop())
    return
  }
  stream = stream2
  const el = videoEl.value
  if (el) {
    el.srcObject = stream2
    await el.play().catch(() => {})
  }
  if (!pageActive || epoch !== capEpoch) {
    stream2.getTracks().forEach((tr) => tr.stop())
    return
  }
  capturing.value = true
  stopped.value = false
  mode.value = 'stream'
  api?.startCapture?.()
  stateText.value = '采集中'
  lastTick.value = new Date().toLocaleTimeString('zh-CN', { hour12: false })
}

const previewPolling = createPanelPolling({ read: tickShot, interval: 1000 })

async function startCapture() {
  if (!api || !pageActive || capturePending || capturing.value) return
  if (mode.value === 'frames') {
    await previewPolling.refresh(true)
    return
  }
  const epoch = capEpoch
  capturePending = true
  try {
    // 先试 GPU 桌面流（开销小，鼠标不发涩）
    await startStream()
  } catch {
    if (!pageActive || epoch !== capEpoch) return
    mode.value = 'frames'
    api.startCapture?.()
    previewPolling.activate()
  } finally {
    if (epoch === capEpoch) capturePending = false
  }
}

function cleanupAll() {
  capEpoch += 1
  pttEpoch += 1
  pttPending = false
  capturePending = false
  previewPolling.deactivate()
  if (stream) {
    for (const track of stream.getTracks()) track.stop()
    stream = null
  }
  if (recTimer) {
    window.clearTimeout(recTimer)
    recTimer = null
  }
  const mr = mediaRecorder
  mediaRecorder = null
  if (mr) {
    try {
      mr.stream.getTracks().forEach((tr) => tr.stop())
    } catch {
      /* 已经没了 */
    }
    try {
      mr.stop()
    } catch {
      /* 已停 */
    }
  }
  recChunks = []
  recording.value = false
  mode.value = ''
  capturing.value = false
  api?.stopCapture?.()
}

function stopCapture() {
  cleanupAll()
  stopped.value = true
  stateText.value = '已暂停'
  shot.value = ''
}

async function scrollToBottom(force = false) {
  await nextTick()
  const box = chatBox.value
  if (!box) return
  if (!force && !stickBottom) return
  box.scrollTop = box.scrollHeight
}

function trimMessages() {
  if (messages.value.length > MAX_KEEP) {
    messages.value = messages.value.slice(-MAX_KEEP)
  }
  if (seenIds.size > MAX_KEEP * 2) {
    seenIds.clear()
    for (const message of messages.value) if (message.id) seenIds.add(message.id)
  }
}

function onChatScroll() {
  const box = chatBox.value
  if (!box) return
  stickBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 60
}

function dedupe(list: Msg[]): Msg[] {
  const out: Msg[] = []
  for (const m of list) {
    if (m.id) {
      if (seenIds.has(m.id)) continue
      seenIds.add(m.id)
    }
    out.push(m)
  }
  return out
}

const visible = useDocumentVisible()
watch(visible, shown => previewPolling.visibility(shown), { immediate: true, flush: 'sync' })
const chatPolling = createPanelPolling({ interval: 700, async read() {
  if (!api) return
  const first = !chatInitialized
  const result = await (first ? api.chatInit() : api.chatPoll())
  chatInitialized = true
  // 主进程已经推进文件游标，即使此时窗口刚隐藏也要接收这批消息。
  const fresh = dedupe(result?.messages ?? []).slice(-MAX_KEEP)
  if (!fresh.length) return
  if (first) messages.value.unshift(...fresh)
  else messages.value.push(...fresh)
  trimMessages()
  await scrollToBottom()
} })
// 主进程在读取聊天增量时分发弹幕，打开弹幕时仍需继续读。
watch(() => danmaku.value || (visible.value && chatOpen.value),
  needed => chatPolling.visibility(needed), { immediate: true, flush: 'sync' })

function activatePage() {
  pageActive = true
  if (api) chatPolling.activate()
}

function deactivatePage() {
  pageActive = false
  const wasCapturing = capturing.value
  cleanupAll()
  if (wasCapturing) { stopped.value = true; stateText.value = '已暂停' }
  chatPolling.deactivate()
}

// ── 按住说话：MediaRecorder 录 opus → 主进程 ffmpeg 转 wav → ASR → 自动发送 ──
// 只录不发：绝不用 AudioContext + ScriptProcessor（那要把节点接到 destination，
// 等于把麦克风声音放出来 → 啸叫，实测还会把渲染进程带崩）。
let mediaRecorder: MediaRecorder | null = null
let recChunks: Blob[] = []
// 上限 30 秒：防止一直按着不放，录音过长（也防止一次转码过大）
const MAX_REC_MS = 30_000
// 长对话上限：只保留最近 300 条在界面上（文件里不动）
const MAX_KEEP = 300
// 只有原本就在底部时才自动跟随，否则不打断用户看历史
let stickBottom = true
let recTimer: number | null = null
let pttPending = false
let pttEpoch = 0

async function startPtt() {
  if (!pageActive || pttPending || recording.value || transcribing.value) return
  pttPending = true
  const epoch = ++pttEpoch
  let acquired: MediaStream | undefined
  try {
    acquired = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (!pageActive || epoch !== pttEpoch) {
      acquired.getTracks().forEach((track) => track.stop())
      return
    }
    recChunks = []
    mediaRecorder = new MediaRecorder(acquired, { mimeType: 'audio/webm;codecs=opus' })
    mediaRecorder.ondataavailable = (e) => {
      if (e.data && e.data.size) recChunks.push(e.data)
    }
    mediaRecorder.start()
    recording.value = true
    if (recTimer) window.clearTimeout(recTimer)
    recTimer = window.setTimeout(() => {
      if (recording.value) void stopPtt()
    }, MAX_REC_MS)
  } catch (e) {
    acquired?.getTracks().forEach((track) => track.stop())
    if (!pageActive || epoch !== pttEpoch) return
    recording.value = false
    messages.value.push({ role: 'meta', text: '打不开麦克风：' + ((e as Error)?.message ?? e), at: 0 })
  } finally {
    if (epoch === pttEpoch) pttPending = false
  }
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => {
      const s = String(fr.result || '')
      resolve(s.slice(s.indexOf(',') + 1))
    }
    fr.onerror = () => reject(fr.error ?? new Error('读不出录音'))
    fr.readAsDataURL(blob)
  })
}

async function stopPtt() {
  if (pttPending) { pttEpoch += 1; pttPending = false }
  if (!recording.value) return
  const epoch = capEpoch
  recording.value = false
  if (recTimer) {
    window.clearTimeout(recTimer)
    recTimer = null
  }
  try {
    const mr = mediaRecorder
    mediaRecorder = null
    const stopped = new Promise<void>((resolve) => {
      if (!mr) return resolve()
      mr.onstop = () => resolve()
      try {
        mr.stop()
      } catch {
        resolve()
      }
    })
    await stopped
    // 关掉麦克风（不然系统一直显示在用麦）
    const stream = mr?.stream
    stream?.getTracks().forEach((tr) => tr.stop())
  } catch {
    /* 收尾失败不影响转写 */
  }
  const blob = new Blob(recChunks, { type: 'audio/webm' })
  recChunks = []
  if (blob.size < 2000) {
    messages.value.push({ role: 'meta', text: '太短了，没听清', at: 0 })
    return
  }
  transcribing.value = true
  try {
    const b64 = await blobToBase64(blob)
    const api2 = (window as unknown as { seeApi?: { transcribe?: (b: string) => Promise<{ ok: boolean; text?: string; error?: string }> } }).seeApi
    const r = await api2?.transcribe?.(b64)
    if (!pageActive || epoch !== capEpoch) return
    if (!r?.ok) throw new Error(r?.error || '转写失败')
    draft.value = String(r.text ?? '').trim()
    if (draft.value) await send()
  } catch (e) {
    messages.value.push({ role: 'meta', text: '没听清：' + ((e as Error)?.message || String(e)), at: 0 })
  } finally {
    transcribing.value = false
  }
}

async function toggleDanmaku() {
  danmaku.value = !danmaku.value
  try {
    const api2 = (window as unknown as { seeApi?: { setDanmaku?: (on: boolean) => Promise<unknown> } }).seeApi
    await api2?.setDanmaku?.(danmaku.value)
  } catch {
    /* 开关失败就保持原状 */
  }
}

async function send() {
  if (!api) return
  const text = draft.value.trim()
  if (!text) return
  draft.value = ''
  lastFailed.value = ''
  delivery.value = '发送中…'
  try {
    const r = await api.chatSend(text)
    if (r?.ok === false) throw new Error(r.error || '发送失败')
    const m: Msg = { id: r?.id, role: 'user', text, at: r?.at || Date.now() }
    messages.value.push(...dedupe([m]))
    trimMessages()
    await scrollToBottom(true)
    if (r?.delivered) {
      delivery.value = '已送达'
      window.setTimeout(() => {
        if (delivery.value === '已送达') delivery.value = ''
      }, 2500)
    } else {
      lastFailed.value = text
      delivery.value = '没送到（只存了本地）：' + (r?.warning || '她那边没收到')
    }
  } catch (e) {
    lastFailed.value = text
    delivery.value = '发送失败：' + ((e as Error)?.message ?? e)
  }
}

async function retrySend() {
  if (!lastFailed.value) return
  draft.value = lastFailed.value
  await send()
}

function fmt(at: number) {
  if (!at) return ''
  return new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
}

onMounted(activatePage)
onActivated(activatePage)
onDeactivated(deactivatePage)
onBeforeUnmount(deactivatePage)
usePanelRefresh(() => { void chatPolling.refresh(true) })
</script>

<template>
  <section class="see">
    <div v-if="!hasDesktop" class="need">
      <p>看屏幕需要在桌面版里用（要主进程抓屏）。</p>
      <p class="hint">现在这是浏览器环境，抓不到桌面。</p>
    </div>

    <template v-else>
      <div class="col preview-card">
        <div class="head">
          <span class="dot" :class="{ on: capturing }"></span>
          <b>画面</b>
          <span class="sub">{{ stateText }}</span>
          <span class="grow"></span>
          <span class="tick">{{ lastTick }}</span>
          <button v-if="!capturing" class="btn" type="button" @click="startCapture">开始看</button>
          <button v-else class="btn ghost" type="button" @click="stopCapture">暂停</button>
        </div>
        <div class="stage">
          <video v-show="mode === 'stream'" ref="videoEl" class="live" muted playsinline></video>
          <img v-if="mode === 'frames' && shot" :src="shot" alt="屏幕预览" />
          <div v-if="!capturing" class="blank">
            <div class="fish">🐋</div>
            <p>{{ stopped ? '已暂停' : '还没开始看' }}</p>
            <button class="btn" type="button" @click="startCapture">开始看屏幕</button>
          </div>
        </div>
      </div>

      <div class="col chat-card">
        <div class="head">
          <b>她说什么</b>
          <span class="sub">走 chat.jsonl，同一路对话</span>
          <span class="grow"></span>
          <button class="btn ghost small" type="button" :class="{ on: danmaku }" @click="toggleDanmaku">
            {{ danmaku ? '弹幕开' : '弹幕' }}
          </button>
          <button class="btn ghost small" type="button" @click="chatOpen = !chatOpen">
            {{ chatOpen ? '收起' : '展开' }}
          </button>
        </div>
        <div v-show="chatOpen" ref="chatBox" class="chat" @scroll="onChatScroll">
          <div v-if="!messages.length" class="empty">
            这里是她看屏幕时说的话<br />下面可以直接跟她讲
          </div>
          <template v-for="(m, i) in messages" :key="i">
            <div v-if="m.role === 'meta'" class="meta">{{ m.text }}</div>
            <div v-else class="row" :class="m.role">
              <div class="bubble">
                {{ m.text }}
                <span v-if="m.at" class="time">{{ fmt(m.at) }}</span>
              </div>
            </div>
          </template>
        </div>
        <div v-if="delivery" class="delivery" :class="{ bad: !!lastFailed }">
          <span>{{ delivery }}</span>
          <button v-if="lastFailed" class="mini" type="button" @click="retrySend">重发</button>
        </div>

        <div v-show="chatOpen" class="inputRow">
          <button
            class="mic"
            :class="{ rec: recording, busy: transcribing }"
            type="button"
            :title="recording ? '松开发送' : '按住说话（松开自动发送）'"
            @mousedown.prevent="startPtt"
            @mouseup.prevent="stopPtt"
            @mouseleave="recording && stopPtt()"
            @touchstart.prevent="startPtt"
            @touchend.prevent="stopPtt"
          >
            {{ transcribing ? '…' : '🎤' }}
          </button>
          <input
            v-model="draft"
            :placeholder="recording ? '松开发送…' : '跟她说一句（回车发送）'"
            autocomplete="off"
            @keydown.enter.prevent="send"
          />
          <button class="send" type="button" :disabled="!canSend" @click="send">发送</button>
        </div>
      </div>
    </template>
  </section>
</template>

<style scoped>
.see {
  display: grid;
  grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr);
  gap: 16px;
  height: calc(100vh - 150px);
  min-height: 420px;
}
@media (max-width: 1080px) {
  .see {
    grid-template-columns: minmax(0, 1fr);
    height: auto;
  }
}
.col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  border: 1px solid var(--wc-line);
  border-radius: 14px;
  overflow: hidden;
  box-shadow: var(--wc-shadow);
}
.head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--wc-line);
  font-size: 13px;
}
.head .sub {
  color: var(--wc-muted);
  font-size: 11.5px;
}
.head .grow {
  flex: 1;
}
.head .tick {
  color: var(--wc-muted-2);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #2b4d73;
}
.dot.on {
  background: #0a84ff;
  box-shadow: 0 0 0 3px rgba(10, 132, 255, 0.18);
}
.stage {
  background-image: linear-gradient(rgba(4, 16, 29, 0.55), rgba(4, 16, 29, 0.78)), url('/see-bg.jpg');
  background-size: cover;
  background-position: center;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  background: #04101d;
}
.stage img,
.stage .live {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
}
.stage .live {
  width: 100%;
  height: 100%;
}
.blank {
  text-align: center;
  color: var(--wc-muted);
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
}
.blank .fish {
  font-size: 26px;
}
.chat {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 12px 14px 6px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}
.empty {
  margin: auto;
  text-align: center;
  line-height: 1.9;
  color: var(--wc-muted-2);
  font-size: 12px;
}
.row {
  display: flex;
}
.row.user {
  justify-content: flex-end;
}
.bubble {
  max-width: 92%;
  padding: 8px 12px;
  border-radius: 14px;
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  word-break: break-word;
  background: rgba(20, 48, 78, 0.85);
  border-left: 3px solid #6fc0ff;
  color: #eaf5ff;
}
.row.user .bubble {
  background: rgba(58, 48, 30, 0.75);
  border-left: 0;
  border-right: 3px solid #f0b86e;
  color: #fff2dd;
}
.time {
  display: block;
  margin-top: 3px;
  font-size: 9.5px;
  color: #a8b7c9;
  opacity: 0.75;
}
.meta {
  text-align: center;
  font-size: 11px;
  color: var(--wc-muted-2);
}
.inputRow {
  display: flex;
  gap: 8px;
  padding: 10px 12px 12px;
  border-top: 1px solid var(--wc-line);
}
.inputRow input {
  flex: 1;
  min-width: 0;
  padding: 9px 14px;
  border-radius: 16px;
  border: 1px solid rgba(150, 195, 240, 0.28);
  background: rgba(6, 20, 34, 0.85);
  color: var(--wc-ink);
  font: 12.5px inherit;
  outline: none;
}
.inputRow input:focus {
  border-color: #7fc4ff;
  box-shadow: 0 0 0 2px rgba(127, 196, 255, 0.18);
}
.btn,
.send {
  border: 0;
  border-radius: 12px;
  padding: 7px 14px;
  font: 600 12px inherit;
  color: #fff;
  background: linear-gradient(180deg, #5b9fe0, #3b7fc4);
  cursor: pointer;
}
.btn.small {
  padding: 4px 10px;
  font-size: 11.5px;
  border-radius: 9px;
}
.btn.small.on {
  background: linear-gradient(180deg, #5b9fe0, #3b7fc4);
  color: #fff;
}
.btn.ghost {
  background: rgba(255, 255, 255, 0.1);
  color: var(--wc-ink-2);
}
.send {
  border-radius: 16px;
  padding: 0 16px;
}
.mic {
  border: 0;
  border-radius: 16px;
  width: 44px;
  flex: 0 0 auto;
  background: rgba(255, 255, 255, 0.10);
  color: var(--wc-ink);
  font-size: 16px;
  cursor: pointer;
  user-select: none;
}
.mic:hover {
  background: rgba(255, 255, 255, 0.18);
}
.mic.rec {
  background: linear-gradient(180deg, #e05a5a, #b63c3c);
  box-shadow: 0 0 0 3px rgba(224, 90, 90, 0.22);
}
.mic.busy {
  opacity: 0.6;
}
.delivery {
  padding: 2px 14px 6px;
  font-size: 11px;
  color: var(--wc-muted);
}
.delivery.bad {
  color: #ffb4b4;
}
.mini {
  margin-left: 8px;
  border: 1px solid rgba(255, 180, 180, 0.45);
  background: transparent;
  color: #ffd3d3;
  border-radius: 8px;
  padding: 1px 8px;
  font-size: 11px;
  cursor: pointer;
}
.send:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.need {
  grid-column: 1 / -1;
  padding: 40px;
  text-align: center;
  color: var(--wc-muted);
}
.need .hint {
  font-size: 12px;
  color: var(--wc-muted-2);
}
</style>
