<script setup lang="ts">
defineEmits<{ appearance: [] }>()
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { bridgeReads } from '@/api/panelCache'
import { panelRefreshEvent, refreshablePanels, statusKey, statusReads } from '@/api/panelReads'
import { useAuthStore } from '@/stores/auth'
import CetviaChatLaunch from './CetviaChatLaunch.vue'
import { cetvia, type ChatStatus } from '@/cetvia'

const route = useRoute()
const auth = useAuthStore()
const chatStatus = shallowRef<ChatStatus | null>(null)
const usesDesktopChatStatus = computed(() => route.path === '/chat' && !!cetvia?.chatStatus)
const canRefresh = computed(() => route.path !== '/chat' && refreshablePanels.has(route.path))
let stopChatStatus: (() => void) | undefined

/** 页标题 + 描述（来自路由 meta） */
const title = computed(() => String(route.meta.title ?? 'Cetvia'))
const desc = computed(() => String(route.meta.desc ?? ''))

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
      <p v-if="desc">{{ desc }}</p>
    </div>
    <div class="top-right">
      <div v-if="usesDesktopChatStatus" class="chat-states" role="status" aria-atomic="true">
        <span v-if="chatStatus?.connectionText" class="chat-state" :data-tone="chatStatus.connectionTone">
          <span class="dot" aria-hidden="true"></span>{{ chatStatus.connectionText }}
        </span>
        <span v-if="chatStatus?.deliveryText" class="chat-state" :data-tone="chatStatus.deliveryTone">{{ chatStatus.deliveryText }}</span>
      </div>
      <CetviaChatLaunch v-if="route.path !== '/chat'" />
      <router-link v-if="!usesDesktopChatStatus && !auth.loggedIn" class="status-line" to="/login">连接本机桥接</router-link>
      <span v-else-if="!usesDesktopChatStatus" class="status-line">
        <span class="dot" :class="bridgeUp ? 'ok' : 'off'"></span>
        {{ bridgeUp ? '在线' : '离线' }}
      </span>
      <button v-if="canRefresh" class="top-action" type="button" @click="refreshAll">重新读取</button>
      <button class="top-action top-appearance" type="button" @click="$emit('appearance')">外观与壁纸</button>
    </div>
  </header>
</template>

<style scoped>
.top {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px 18px;
  padding: 16px var(--wc-content-gutter);
  border-bottom: 1px solid var(--wc-line);
  background: var(--wc-top-surface);
  backdrop-filter: var(--wc-glass-filter);
}
.top-txt {
  min-width: 0;
}
.top h1 {
  margin: 0;
  font-size: clamp(18px, 1.55vw, 24px);
  font-weight: 650;
  line-height: 1.32;
  color: var(--wc-ink);
  text-shadow: var(--wc-text-shadow);
}
.top p {
  margin: 3px 0 0;
  font-size: 12px;
  color: var(--wc-muted);
  text-shadow: var(--wc-text-shadow);
}
.top-right {
  margin-left: auto;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 7px;
  min-width: 0;
}
.chat-states { display: flex; align-items: center; justify-content: flex-end; flex-wrap: wrap; gap: 6px; }
.chat-states:empty { display: none; }
.chat-state {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border-radius: 999px;
  border: 1px solid currentColor;
  padding: 4px 8px;
  font-size: 12px;
  color: #c8def2;
  text-shadow: 0 1px 4px #101820;
  overflow-wrap: anywhere;
}
.chat-state[data-tone="online"], .chat-state[data-tone="delivered"] { color: #baf1d9; }
.chat-state[data-tone="offline"], .chat-state[data-tone="down"] { color: #ffdcaa; }
.chat-state .dot { width: 6px; height: 6px; background: currentColor; }
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  background: #7b8fa3;
  flex: 0 0 auto;
}
.dot.ok {
  background: #6cbf6f;
  box-shadow: 0 0 0 3px rgba(108, 191, 111, 0.22);
}
.status-line {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding-inline: 6px;
  font-size: 12px;
  color: var(--wc-ink-2);
  text-shadow: var(--wc-text-shadow);
}
.top-action {
  border: 1px solid var(--wc-line);
  background: var(--wc-warm);
  color: var(--wc-ink);
  min-height: 34px;
  padding: 5px 12px;
  border-radius: 9px;
  font-size: 12.5px;
  cursor: pointer;
  font-family: inherit;
  white-space: nowrap;
  text-shadow: var(--wc-text-shadow);
}
.top-action:hover {
  border-color: var(--wc-accent-2);
  background: rgb(123 167 220 / 0.22);
}
.top-appearance { border-color: rgb(138 185 231 / 0.44); }
@media (max-width: 900px) {
  .top-right { margin-inline-start: 0; justify-content: flex-start; }
}
</style>
