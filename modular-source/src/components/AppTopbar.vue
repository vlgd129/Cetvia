<script setup lang="ts">
defineEmits<{ appearance: []; search: [] }>()
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { bridgeReads } from '@/api/panelCache'
import { panelRefreshEvent, refreshablePanels, statusKey, statusReads } from '@/api/panelReads'
import { useAuthStore } from '@/stores/auth'
import CetviaChatLaunch from './CetviaChatLaunch.vue'
import ChatContextPanel from './ChatContextPanel.vue'
import { cetvia, type ChatStatus } from '@/cetvia'

const route = useRoute()
const auth = useAuthStore()
const chatStatus = shallowRef<ChatStatus | null>(null)
const usesDesktopChatStatus = computed(() => route.path === '/chat' && !!cetvia?.chatStatus)
const detailsOpen = ref(false)
const statusButton = ref<HTMLButtonElement>()
function closeDetails() {
  detailsOpen.value = false
  void nextTick(() => statusButton.value?.focus())
}
watch(() => route.path, () => { detailsOpen.value = false })
const canRefresh = computed(() => route.path !== '/chat' && refreshablePanels.has(route.path))
let stopChatStatus: (() => void) | undefined

/** 页标题 + 描述（来自路由 meta） */
const title = computed(() => route.path === '/memories' ? (auth.loggedIn ? '伙伴的记忆条目' : '我的文字笔记') : String(route.meta.title ?? 'Cetvia'))
const desc = computed(() => route.path === '/memories' ? (auth.loggedIn ? '查看伙伴记下的事实、话题与规则。' : '把想留下的文字写在这台电脑上。') : String(route.meta.desc ?? ''))

/** 在线点使用同一份 60 秒缓存，切页不会单独探测。 */
const conn = bridgeReads.view<Awaited<ReturnType<typeof statusReads.conn>>>(statusKey('conn'))
const bridgeUp = computed(() => !!conn.value.data && !conn.value.error)
const canCheckHealth = computed(() => auth.loggedIn && !auth.verifying)
let timer: ReturnType<typeof setInterval> | undefined
function syncHealthPolling() {
  clearInterval(timer)
  timer = undefined
  if (!canCheckHealth.value || document.hidden) return
  const checkHealth = () => { void bridgeReads.load(statusKey('conn'), statusReads.conn) }
  checkHealth()
  timer = setInterval(checkHealth, 30_000)
}
watch(canCheckHealth, syncHealthPolling)
onMounted(() => {
  document.addEventListener('visibilitychange', syncHealthPolling)
  syncHealthPolling()
  let received = false
  stopChatStatus = cetvia?.onChatStatusChanged?.(status => {
    received = true
    chatStatus.value = status
  })
  void cetvia?.chatStatus?.().then(status => {
    if (!received) chatStatus.value = status
  }).catch(() => {})
})
onBeforeUnmount(() => {
  clearInterval(timer)
  document.removeEventListener('visibilitychange', syncHealthPolling)
  stopChatStatus?.()
})

/** 重新读取：心跳 + 状态页数据 */
function refreshAll() {
  if (refreshablePanels.has(route.path)) {
    window.dispatchEvent(new CustomEvent(panelRefreshEvent, { detail: route.path }))
    return
  }
}
</script>

<template>
  <header class="top">
    <div class="top-txt">
      <h1>{{ title }}</h1>
      <p v-if="desc && !['/dashboard','/personalization','/funcs'].includes(route.path)">{{ desc }}</p>
    </div>
    <div class="top-right">
      <div v-if="usesDesktopChatStatus" class="chat-states" role="status" aria-atomic="true">
        <button v-if="cetvia?.chatContext" ref="statusButton" type="button" class="chat-state context-trigger"
          :data-tone="chatStatus?.connectionTone" :aria-expanded="detailsOpen" aria-controls="cetvia-chat-context"
          title="查看聊天连接详情" @click="detailsOpen = !detailsOpen" @keydown.esc="closeDetails">
          <span class="dot" aria-hidden="true"></span>{{ chatStatus?.connectionText || '聊天连接' }}<i aria-hidden="true"></i>
        </button>
        <span v-else-if="chatStatus?.connectionText" class="chat-state" :data-tone="chatStatus.connectionTone">
          <span class="dot" aria-hidden="true"></span>{{ chatStatus.connectionText }}
        </span>
        <span v-if="chatStatus?.deliveryText" class="chat-state" :data-tone="chatStatus.deliveryTone">{{ chatStatus.deliveryText }}</span>
      </div>
      <router-link v-if="!usesDesktopChatStatus && !auth.loggedIn" class="status-line status-link" to="/login" title="连接本机桥接">
        <span class="dot off" aria-hidden="true"></span>连接本机桥接
      </router-link>
      <span v-else-if="!usesDesktopChatStatus" class="status-line">
        <span class="dot" :class="bridgeUp ? 'ok' : 'off'" aria-hidden="true"></span>
        {{ bridgeUp ? '在线' : '离线' }}
      </span>
      <div class="actions">
        <button class="top-action" type="button" aria-label="全局搜索" title="全局搜索 (Ctrl+K)" aria-keyshortcuts="Control+K" @click="$emit('search')">
          <span class="search-icon" aria-hidden="true"></span><span class="action-label">搜索</span>
        </button>
        <CetviaChatLaunch v-if="route.path !== '/chat'" class="chat-shortcut" />
        <button v-if="canRefresh" class="top-action" type="button" title="重新读取" aria-label="重新读取" @click="refreshAll">
          <span class="refresh-icon" aria-hidden="true">↻</span>
          <span class="action-label">重新读取</span>
        </button>
        <button class="top-action" type="button" title="外观与壁纸" aria-label="外观与壁纸" @click="$emit('appearance')">
          <span class="surface-icon" aria-hidden="true"></span>
          <span class="action-label">外观与壁纸</span>
        </button>
      </div>
    </div>
    <ChatContextPanel v-if="detailsOpen && usesDesktopChatStatus" @close="closeDetails" />
  </header>
</template>

<style scoped>
.top {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 20px;
  padding: 17px var(--wc-content-gutter);
  background: var(--wc-top-surface);
  border: 1px solid var(--wc-line);
  backdrop-filter: var(--wc-glass-filter);
  text-shadow: var(--wc-text-shadow);
  container: toolbar / inline-size;
}
.top-txt { flex: 1 1 min-content; min-width: min(160px, 100%); }
.top h1 {
  margin: 0;
  font-size: clamp(20px, 1.5vw, 25px);
  font-weight: 620;
  line-height: 1.32;
  letter-spacing: -.025em;
  color: var(--wc-ink);
}
.top p {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.55;
  color: var(--wc-muted);
}
.top-right, .actions, .chat-states {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  min-width: 0;
  max-width: 100%;
}
.top-right { justify-content: flex-end; gap: 8px 13px; }
.actions { gap: 6px; }
@media (min-width: 800px) and (min-height: 570px) {
  .top { margin: 12px 13px 0 7px; padding: 12px 20px; border-radius: 17px; }
}
.chat-states { gap: 5px 9px; }
.chat-states:empty { display: none; }
.chat-state, .status-line {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  color: var(--wc-ink-2);
  font-size: 12px;
  line-height: 1.45;
  overflow-wrap: anywhere;
  max-width: 100%;
}
.chat-state + .chat-state { padding-inline-start: 10px; border-inline-start: 1px solid var(--wc-line); }
.context-trigger { padding: 5px 3px; font-family: inherit; border: 0; background: transparent; cursor: pointer; }
.context-trigger:hover, .context-trigger:focus-visible { color: var(--wc-focus); }
.context-trigger i { width: 6px; height: 6px; border: solid currentColor; border-width: 0 1px 1px 0; transform: translateY(-2px) rotate(45deg); }
.context-trigger[aria-expanded=true] i { transform: translateY(1px) rotate(225deg); }
.chat-state[data-tone="online"], .chat-state[data-tone="delivered"] { color: #b1eed4; }
.chat-state[data-tone="offline"], .chat-state[data-tone="down"] { color: #f0c98b; }
.status-link { padding-block: 5px; text-decoration: none; }
.status-link:hover { text-decoration: underline; text-underline-offset: 3px; }
.dot {
  flex: 0 0 auto;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}
.dot.ok { background: var(--wc-ok); }
.dot.off { background: transparent; border: 1.5px solid var(--wc-muted); }
.top-action, .actions .chat-shortcut {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 33px;
  padding: 6px 11px;
  border: 1px solid var(--wc-line);
  border-radius: 8px;
  color: var(--wc-ink-2);
  background: transparent;
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  text-shadow: inherit;
  cursor: pointer;
  transition: color .14s, background-color .14s, border-color .14s;
}
.actions .chat-shortcut {
  color: var(--wc-focus);
  border-color: color-mix(in srgb, var(--wc-focus) 34%, transparent);
  background: color-mix(in srgb, var(--wc-focus) 9%, transparent);
  font-weight: 600;
}
.top-action:hover, .actions .chat-shortcut:hover {
  color: var(--wc-ink);
  border-color: color-mix(in srgb, var(--wc-focus) 55%, transparent);
  background: var(--wc-warm);
}
.refresh-icon { font: 19px/14px 'Segoe UI Symbol', sans-serif; }
.search-icon { position: relative; width: 12px; height: 12px; border: 1.4px solid currentColor; border-radius: 50%; margin-right: 2px; }
.search-icon::after { content: ''; position: absolute; bottom: -3px; right: -3px; width: 6px; height: 1.4px; background: currentColor; transform: rotate(45deg); }
.surface-icon {
  width: 14px;
  height: 14px;
  border: 1.4px solid currentColor;
  border-radius: 50%;
  background: linear-gradient(120deg, transparent 50%, currentColor 51%);
}
@container toolbar (max-width: 670px) {
  .action-label { display: none; }
  .top-action { width: 33px; padding-inline: 0; }
  .top-right { gap: 6px 9px; }
}
@container toolbar (max-width: 410px) {
  .top-txt { flex-basis: 100%; }
  .top-right { width: 100%; justify-content: flex-start; }
}
@media (max-height: 760px) {
  .top { padding-block: 12px; }
}
@media (prefers-reduced-motion: reduce) {
  .top-action, .actions .chat-shortcut { transition: none; }
}
</style>
