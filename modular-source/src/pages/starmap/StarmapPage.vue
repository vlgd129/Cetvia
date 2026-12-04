<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { apiClient } from '@/api/client'
import { bridgeReads } from '@/api/panelCache'
import { usePanelRefresh } from '@/api/panelReads'
import { cetvia } from '@/cetvia'
import { resolveStarmapSource } from './source'
import { surfaceAppearance } from '@/stores/appearance'

const props = withDefaults(defineProps<{ active?: boolean }>(), { active: true })
const route = useRoute()
const hasToken = computed(() => {
  void bridgeReads.generation.value
  return Boolean(apiClient.token && apiClient.baseUrl)
})
const localMode = computed(() => route?.query.mode === 'local')
const pagePath = computed(() => route?.path === '/starmap/star' ? '/starmap/star' : '/starmap/galaxy')
const frameUrl = ref('')
const frame = ref<HTMLIFrameElement>()
const frameError = ref('')
const frameLoading = ref(false)
const frameSource = ref<'bridge' | 'local'>()
let lastCheckAt = 0
let loadedPath = ''
let loadedLocalOnly = false
let enhancedFrame = false

async function openFrame(force = false) {
  if (!props.active || frameLoading.value) return
  const requestedPath = pagePath.value
  const requestedLocalOnly = localMode.value
  if (!force && frameUrl.value && Date.now() - lastCheckAt < 60_000 &&
      loadedPath === requestedPath && loadedLocalOnly === requestedLocalOnly) return
  frameLoading.value = true
  frameError.value = ''
  const session = bridgeReads.generation.value
  try {
    const localResult = async () => {
      if (!cetvia?.starmapOpen) throw Error('本机星图需要在 Cetvia 桌面应用中打开。')
      const result = await cetvia.starmapOpen()
      if (!result?.ok || !result.url) throw Error(result?.message || '内置星图暂时未就绪。')
      const base = new URL(result.url)
      if (base.protocol !== 'http:' || base.hostname !== '127.0.0.1' || base.username || base.password ||
          !/^\d+$/.test(base.port) || Number(base.port) < 1024 || Number(base.port) > 65535 ||
          base.pathname !== '/starmap/galaxy' || base.search || base.hash) throw Error('内置星图返回了无效入口。')
      return { base, bridgeUrl: result.bridgeUrl }
    }
    const chosen = await resolveStarmapSource({ bridgeAvailable: hasToken.value, localOnly: requestedLocalOnly,
      async bridgeUrl() {
        if (requestedPath === '/starmap/galaxy' && cetvia?.starmapOpen) {
          const local = await localResult().catch(() => null)
          if (local?.bridgeUrl) {
            const bridge = new URL(local.bridgeUrl)
            if (bridge.origin === local.base.origin && !bridge.username && !bridge.password && !bridge.search && !bridge.hash &&
                /^\/bridge\/[a-f0-9]{48}\/starmap\/galaxy$/.test(bridge.pathname)) return bridge.href
          }
        }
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
    if (session === bridgeReads.generation.value) {
      frameUrl.value = chosen.url
      frameSource.value = chosen.source
      enhancedFrame = chosen.source === 'local' || /^\/bridge\/[a-f0-9]{48}\//.test(new URL(chosen.url).pathname)
      loadedPath = requestedPath
      loadedLocalOnly = requestedLocalOnly
      lastCheckAt = Date.now()
    }
  } catch (error) {
    if (session === bridgeReads.generation.value) frameError.value = error instanceof Error ? error.message : '暂时无法打开星图。'
  } finally {
    if (session === bridgeReads.generation.value) {
      frameLoading.value = false
      if (props.active && (requestedPath !== pagePath.value || requestedLocalOnly !== localMode.value)) void openFrame()
    }
  }
}

function refresh() {
  if (postFrame('refresh')) return
  void openFrame(true)
}

function postFrame(action: 'refresh' | 'resume' | 'pause') {
  if (!frame.value?.contentWindow || !frameUrl.value) return false
  const url = new URL(frameUrl.value)
  if (enhancedFrame && url.pathname.endsWith('/starmap/galaxy')) {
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

function frameLoaded() {
  syncGlass()
  postFrame(props.active ? 'resume' : 'pause')
}

watch(surfaceAppearance, syncGlass)

watch([pagePath, localMode, hasToken], () => { if (props.active) void openFrame() })
watch(() => props.active, active => {
  if (active) {
    postFrame('resume')
    void openFrame()
  } else postFrame('pause')
})
onMounted(() => { if (props.active) void openFrame() })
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
      <span class="muted">记忆星图 · {{ frameSource === 'bridge' ? '现有桥接' : '本机记忆' }} · 只读</span>
      <div class="acts">
        <router-link v-if="cetvia && !localMode" class="btn" to="/starmap?mode=local">本机星图</router-link>
        <router-link v-if="localMode && hasToken" class="btn" to="/starmap">桥接优先</router-link>
        <button type="button" class="btn" :disabled="frameLoading" @click="refresh">刷新</button>
        <button type="button" class="btn" @click="openWindow">新窗口打开</button>
      </div>
    </div>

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
.frame-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin: 0 0 10px;
  font-size: 12px;
}
.acts {
  display: flex;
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
  color: #8a6a3b;
  background: #faf3e3;
  border: 1px solid #ead9b0;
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
