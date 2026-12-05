<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { apiClient } from '@/api/client'
import { bridgeReads } from '@/api/panelCache'
import { invalidateLocalMemory, usePanelRefresh } from '@/api/panelReads'
import { openChatDraft } from '@/api/chatHandoff'
import { cetvia, type CetviaStarMemory, type ChatStarMessage } from '@/cetvia'
import { resolveStarmapSource } from './source'
import { quietStatus, surfaceAppearance } from '@/stores/appearance'
import { useProfileStore } from '@/stores/profile'

const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true })
const route = useRoute()
const profile = useProfileStore()
const recentStars = computed(() => route?.query.list === 'recent')
const hasToken = computed(() => {
  void bridgeReads.generation.value
  return Boolean(apiClient.token && apiClient.baseUrl)
})
const requestedSource = computed(() => {
  const mode = route?.query.mode
  return mode === 'local' || mode === 'bridge' ? mode : 'auto'
})
const pagePath = computed(() => route?.path === '/starmap/star' ? '/starmap/star' : '/starmap/galaxy')
const frameUrl = ref('')
const frame = ref<HTMLIFrameElement>()
const frameError = ref('')
const frameLoading = ref(false)
const frameSource = ref<'bridge' | 'local'>()
let lastCheckAt = 0
let loadedPath = ''
let loadedMode = ''
let enhancedFrame = false
const desktopFrameOwned = ref(false)
const record = ref<CetviaStarMemory | { origin: { messages: ChatStarMessage[] }; content: string; level?: never }>()
const recordMode = ref<'edit' | 'origin'>('edit')
const recordDialog = ref<HTMLDialogElement>()
const correctedTitle = ref(''), correctedContent = ref(''), actionError = ref('')
const saving = ref(false)
let actionVersion = 0

function clearAction() {
  actionVersion++
  recordDialog.value?.close()
  record.value = undefined
  actionError.value = ''
}

async function continueMemory(content: string) {
  const characters = Array.from(content)
  const excerpt = characters.length > 1970 ? characters.slice(0, 1970).join('') + '…' : content
  await openChatDraft('我想接着聊这段记忆。\n\n' + excerpt)
}

async function memoryAction(event: MessageEvent) {
  if (!props.active || !enhancedFrame || !desktopFrameOwned.value || !frameUrl.value || record.value ||
      event.source !== frame.value?.contentWindow || event.origin !== new URL(frameUrl.value).origin ||
      event.data?.type !== 'cetvia:memory-action') return
  const { action, id, content } = event.data
  if (!['chat', 'origin', 'edit'].includes(action) || typeof id !== 'string') return
  const version = ++actionVersion
  actionError.value = ''
  try {
    if (frameSource.value === 'bridge') {
      if (action === 'chat' && typeof content === 'string' && content.trim()) await continueMemory(content)
      if (action === 'origin' && /^[1-9]\d{0,15}$/.test(id)) {
        const origin = await cetvia?.bridgeChatStarOrigin?.(id, { origin: apiClient.baseUrl, token: apiClient.token })
        if (version !== actionVersion || !props.active) return
        if (!origin?.messages.length) throw Error('暂时无法读取这颗星辰保存的对话。请刷新后重试。')
        record.value = { origin, content: origin.messages[origin.messages.length - 1].text }
        recordMode.value = 'origin'
        await nextTick()
        if (version === actionVersion) recordDialog.value?.showModal()
      }
      return
    }
    if (!/^(soul|user|project|fact|lesson|topic|rules):[A-Za-z0-9_-]{1,64}$/.test(id) || !cetvia?.starMemoryRead) return
    const item = await cetvia.starMemoryRead(id, action === 'origin')
    if (version !== actionVersion || !props.active) return
    if (!item) throw Error('这条记忆暂时无法读取，请刷新星图。')
    if (action === 'chat') { await continueMemory(item.content); return }
    if (action === 'origin' && !item.origin) throw Error('这条记忆没有可查看的对话来源。')
    record.value = item
    recordMode.value = action
    correctedTitle.value = item.title || ''
    correctedContent.value = item.content
    await nextTick()
    if (version === actionVersion) recordDialog.value?.showModal()
  } catch (e) { if (version === actionVersion) actionError.value = e instanceof Error ? e.message : '暂时无法打开记忆。' }
}

async function saveCorrection() {
  const item = record.value
  if (!item?.level || saving.value || !cetvia?.starMemoryCorrect) return
  saving.value = true
  try {
    const ok = await cetvia.starMemoryCorrect({ key: item.level + ':' + item.id, title: correctedTitle.value.trim(),
      content: correctedContent.value.trim(), updatedAt: item.updatedAt })
    if (!ok) throw Error('保存未完成。请复制要保留的修改，再重新打开这颗星，核对最新内容。')
    invalidateLocalMemory()
    clearAction()
    if (!postFrame('memory-updated')) refresh()
  } catch (e) { actionError.value = e instanceof Error ? e.message : '保存失败，请重试。' }
  finally { saving.value = false }
}

async function continueFromOrigin() {
  if (!record.value) return
  try { await continueMemory(record.value.content); clearAction() }
  catch (e) { actionError.value = e instanceof Error ? e.message : '无法打开聊天。' }
}

async function openFrame(force = false) {
  if (!props.active || frameLoading.value) return
  const requestedPath = pagePath.value
  const mode = requestedSource.value
  if (!force && frameUrl.value && Date.now() - lastCheckAt < 60_000 &&
      loadedPath === requestedPath && loadedMode === mode) return
  if (mode === 'bridge' && (!enhancedFrame || frameSource.value !== 'bridge')) {
    frameUrl.value = ''
    frameSource.value = undefined
    clearAction()
  }
  frameLoading.value = true
  frameError.value = ''
  const session = bridgeReads.generation.value
  let ownedOrigin = ''
  try {
    const localResult = async () => {
      if (!cetvia?.starmapOpen) throw Error('本机星图需要在 Cetvia 桌面应用中打开。')
      const result = await cetvia.starmapOpen()
      if (!result?.ok || !result.url) throw Error(result?.message || '内置星图暂时未就绪。')
      const base = new URL(result.url)
      if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.username || base.password ||
          !/^\d+$/.test(base.port) || Number(base.port) < 1024 || Number(base.port) > 65535 ||
          base.pathname !== '/starmap/galaxy' || base.search || base.hash) throw Error('内置星图返回了无效入口。')
      if (result.owned) ownedOrigin = base.origin
      return { base, bridgeUrl: result.bridgeUrl }
    }
    const chosen = await resolveStarmapSource({ bridgeAvailable: hasToken.value, localOnly: mode === 'local', bridgeOnly: mode === 'bridge',
      async bridgeUrl() {
        if (requestedPath === '/starmap/galaxy' && cetvia?.starmapOpen) {
          const local = await localResult().catch(() => null)
          if (local?.bridgeUrl && ownedOrigin) {
            const bridge = new URL(local.bridgeUrl)
            if (bridge.origin === local.base.origin && !bridge.username && !bridge.password && !bridge.search && !bridge.hash &&
                /^\/bridge\/[a-f0-9]{48}\/starmap\/galaxy$/.test(bridge.pathname)) return bridge.href
          }
        }
        if (mode === 'bridge') throw Error('暂时无法打开伙伴的记忆星图，请检查本机桥接后刷新。')
        if (!force && frameSource.value === 'bridge' && loadedPath === requestedPath && frameUrl.value) return frameUrl.value
        const view = await apiClient.request<{ ok?: boolean }>('/api/starmap/view', {}, { timeoutMs: 1800 })
        if (view?.ok === false || !view) throw Error('桥接星图尚未就绪')
        const access = await apiClient.request<{ ticket?: string }>('/api/console/page-ticket', {
          method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: requestedPath }),
        }, { timeoutMs: 1800 })
        if (!access?.ticket) throw Error('桥接没有提供星图入口')
        return apiClient.buildUrl(requestedPath) + '?ticket=' + encodeURIComponent(access.ticket)
      },
      async localUrl() {
        return (await localResult()).base.origin + requestedPath
      },
    })
    if (session === bridgeReads.generation.value && mode === requestedSource.value && requestedPath === pagePath.value) {
      if (chosen.url !== frameUrl.value) clearAction()
      const reused = chosen.url === frameUrl.value && desktopFrameOwned.value
      desktopFrameOwned.value = reused || (Boolean(ownedOrigin) && new URL(chosen.url).origin === ownedOrigin)
      frameUrl.value = chosen.url
      frameSource.value = chosen.source
      enhancedFrame = chosen.source === 'local' || /^\/bridge\/[a-f0-9]{48}\//.test(new URL(chosen.url).pathname)
      loadedPath = requestedPath
      loadedMode = mode
      lastCheckAt = Date.now()
    }
  } catch (error) {
    if (session === bridgeReads.generation.value) frameError.value = error instanceof Error ? error.message : '暂时无法打开星图。'
  } finally {
    if (session === bridgeReads.generation.value) {
      frameLoading.value = false
      if (props.active && (requestedPath !== pagePath.value || mode !== requestedSource.value)) void openFrame()
    }
  }
}

function refresh() {
  if (postFrame('refresh')) return
  void openFrame(true)
}

function postFrame(action: 'refresh' | 'resume' | 'pause' | 'memory-updated') {
  if (!frame.value?.contentWindow || !frameUrl.value) return false
  const url = new URL(frameUrl.value)
  if (enhancedFrame && (url.pathname.endsWith('/starmap/galaxy') || url.pathname === '/starmap/star')) {
    frame.value.contentWindow.postMessage({ type: 'cetvia:starmap', action }, url.origin)
    return true
  }
  return false
}

function syncGlass() {
  if (!enhancedFrame || !frame.value?.contentWindow || !frameUrl.value) return
  frame.value.contentWindow.postMessage({
    type: 'cetvia:starmap', action: 'glass', ...surfaceAppearance.value,
  }, new URL(frameUrl.value).origin)
}

function focusFromRoute() {
  const key = route?.query.focus
  if (!props.active || requestedSource.value !== frameSource.value || !desktopFrameOwned.value || !enhancedFrame ||
      !frameUrl.value || typeof key !== 'string') return
  const valid = frameSource.value === 'bridge' ? /^[1-9]\d{0,15}$/.test(key) :
    /^(soul|user|project|fact|lesson|topic|rules):[A-Za-z0-9_-]{1,64}$/.test(key)
  if (!valid) return
  frame.value?.contentWindow?.postMessage({ type: 'cetvia:starmap', action: 'focus', id: key }, new URL(frameUrl.value).origin)
}

function frameLoaded() {
  syncGlass()
  if (desktopFrameOwned.value && enhancedFrame && frameUrl.value) {
    frame.value?.contentWindow?.postMessage({ type: 'cetvia:memory-actions', mode: frameSource.value }, new URL(frameUrl.value).origin)
  }
  postFrame(props.active ? 'resume' : 'pause')
  showRecentStars()
  focusFromRoute()
}

function showRecentStars() {
  if (!props.active || !desktopFrameOwned.value || !enhancedFrame || !frameUrl.value) return
  frame.value?.contentWindow?.postMessage({ type: 'cetvia:starmap', action: 'recent-stars', enabled: recentStars.value }, new URL(frameUrl.value).origin)
}
watch(recentStars, showRecentStars, { flush: 'post' })
watch(surfaceAppearance, syncGlass)
watch(() => route?.query.focus, focusFromRoute, { flush: 'post' })

watch([pagePath, requestedSource, hasToken], () => { if (props.active) void openFrame() })
watch([() => quietStatus.value.active, frameUrl], ([quiet, url]) => {
  // Legacy external bridge pages don't implement the pause protocol. Release
  // their renderer and acquire a fresh one-use page ticket on the next visit.
  if (quiet && url && !enhancedFrame) frameUrl.value = ''
})
watch(() => props.active, active => {
  if (active) {
    postFrame('resume')
    showRecentStars()
    focusFromRoute()
    void openFrame()
  } else {
    postFrame('pause')
    if (!route?.path.startsWith('/starmap')) clearAction()
  }
})
onMounted(() => { window.addEventListener('message', memoryAction); if (props.active) void openFrame() })
onBeforeUnmount(() => { window.removeEventListener('message', memoryAction); clearAction() })
usePanelRefresh(() => {
  if (props.active) refresh()
})

async function openWindow() {
  const target = window.open('', '_blank')
  if (!target) return
  target.opener = null
  try {
    if (!frameUrl.value) await openFrame()
    if (!frameUrl.value) { target.close(); return }
    if (frameSource.value === 'bridge' && !new URL(frameUrl.value).pathname.startsWith('/bridge/')) target.location.replace(await apiClient.ticketUrl(loadedPath))
    else target.location.replace(frameUrl.value)
  } catch { target.close() }
}
</script>

<template>
  <div class="starmap">
    <div v-if="frameError" class="degrade" role="status">
      {{ frameUrl ? '已过期 · ' : '' }}{{ frameError }}
    </div>
    <div class="frame-bar">
      <span class="muted">{{ frameSource === 'bridge' ? profile.displayName + '的星图' : frameSource === 'local' ? '这台电脑的星图' : '正在打开记忆星图…' }}</span>
      <div class="acts">
        <router-link v-if="desktopFrameOwned && enhancedFrame" class="btn" :to="{ path:'/starmap', query:{ ...(requestedSource !== 'auto' ? { mode:requestedSource } : {}), ...(recentStars ? {} : { list:'recent' }) } }">{{ recentStars ? '返回星图' : '最近收藏' }}</router-link>
        <router-link v-if="cetvia && requestedSource !== 'local'" class="btn" to="/starmap?mode=local">本机星图</router-link>
        <router-link v-if="requestedSource === 'local' && hasToken" class="btn" to="/starmap">伙伴星图</router-link>
        <button type="button" class="btn" :disabled="frameLoading" @click="refresh">刷新</button>
        <button type="button" class="btn" @click="openWindow">新窗口打开</button>
      </div>
    </div>
    <p v-if="actionError && !record" role="alert" class="degrade">{{ actionError }}</p>
    <dialog v-if="record" ref="recordDialog" class="memory-dialog" aria-labelledby="star-record-title" @cancel.prevent="!saving && clearAction()">
      <h2 id="star-record-title">{{ recordMode === 'edit' ? '更正记忆' : '当时的对话' }}</h2>
      <template v-if="recordMode === 'edit'">
        <label>标题<input v-model="correctedTitle" maxlength="160" :disabled="saving"></label>
        <label>记忆内容<textarea v-model="correctedContent" maxlength="4000" rows="6" :disabled="saving"></textarea></label>
      </template>
      <ol v-else class="origin-messages">
        <li v-for="(message, index) in record.origin?.messages" :key="index">
          <strong>{{ message.role === 'user' ? '你' : '伙伴' }}</strong>
          <time v-if="message.at">{{ new Date(message.at).toLocaleString('zh-CN', { hour12: false }) }}</time>
          <p>{{ message.text }}</p>
        </li>
      </ol>
      <p v-if="actionError" role="alert" class="degrade">{{ actionError }}</p>
      <footer><button type="button" class="btn" :disabled="saving" @click="clearAction">{{ recordMode === 'edit' ? '取消' : '关闭' }}</button>
        <button v-if="recordMode === 'edit'" type="button" class="btn primary" :disabled="saving || !correctedContent.trim()" @click="saveCorrection">{{ saving ? '正在保存…' : '保存更正' }}</button>
        <button v-else type="button" class="btn primary" @click="continueFromOrigin">接着聊这件事</button></footer>
    </dialog>

    <div class="frame-wrap">
      <iframe
        v-if="frameUrl"
        ref="frame"
        class="starmap-frame"
        :src="frameUrl"
        title="记忆星图"
        sandbox="allow-scripts allow-same-origin"
        referrerpolicy="no-referrer"
        @load="frameLoaded"
      ></iframe>
      <p v-else class="frame-loading">{{ frameLoading ? '正在打开星图…' : '等待星图连接' }}</p>
    </div>
  </div>
</template>

<style scoped>
.memory-dialog {
  box-sizing: border-box; width: min(460px, calc(100vw - 32px)); max-height: calc(100dvh - 48px);
  padding: 22px; color: var(--wc-ink); background: #112737; border: 1px solid var(--wc-line);
  border-radius: var(--wc-radius-lg); box-shadow: var(--wc-shadow-pop); overflow: auto;
}
.memory-dialog::backdrop { background: #04121dc9; }
.memory-dialog h2 { margin: 0 0 15px; font-size: var(--wc-font-xl); }
.memory-dialog label { display: grid; gap: 6px; margin: 12px 0; }
.memory-dialog input, .memory-dialog textarea {
  padding: 9px; font: inherit; border-radius: var(--wc-radius-sm);
  background: #0d1e2b; color: inherit; border: 1px solid var(--wc-line); resize: vertical;
}
.memory-dialog footer { display: flex; justify-content: flex-end; gap: 8px; margin-top: 16px; }
.memory-dialog .primary { color: var(--wc-action-ink); background: var(--wc-action); }
.origin-messages { list-style: none; padding: 0; }
.origin-messages li { padding: 10px 0; border-bottom: 1px solid var(--wc-line); }
.origin-messages time { margin-left: 10px; font-size: var(--wc-font-xs); color: var(--wc-muted); }
.origin-messages p { white-space: pre-wrap; overflow-wrap: anywhere; margin: 6px 0; }
.frame-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 10px;
  font-size: 12px;
}
.acts {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.frame-wrap {
  /* 占满内容区：视口减去顶栏 + 上下内边距 + 工具条；窄屏给它一个下限 */
  height: max(420px, calc(100vh - 240px));
  border: 1px solid rgba(160, 200, 245, 0.30);
  border-radius: var(--wc-radius-lg);
  overflow: hidden;
  background: #04060c;
  box-shadow: var(--wc-shadow);
}
.starmap-frame {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
.frame-loading { padding: 20px; color: #b6d5ed; }
.muted {
  color: var(--wc-muted-2);
}
.degrade {
  margin: 0 0 10px;
  padding: 8px 14px;
  font-size: 12px;
  color: var(--wc-alert-ink);
  background: var(--wc-alert-bg);
  border: 1px solid var(--wc-alert-line);
  border-radius: var(--wc-radius-md);
}
.btn {
  border: 1px solid rgba(160, 200, 245, 0.38);
  background: var(--wc-panel);
  backdrop-filter: var(--wc-glass-filter);
  color: #d3e5f7;
  padding: 6px 14px;
  border-radius: 9px;
  font-size: 12.5px;
  cursor: pointer;
  font-family: inherit;
  text-decoration: none;
  display: inline-block;
  transition: filter 0.12s, background 0.12s;
}
.btn:hover {
  background: var(--wc-warm);
}
</style>
