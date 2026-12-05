<script setup lang="ts">
import { computed, defineAsyncComponent, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ResizableSidebar from '@/components/ResizableSidebar.vue'
import AppTopbar from '@/components/AppTopbar.vue'
import AppToast from '@/components/AppToast.vue'
import { pendingChatResult, type SearchResult } from '@/api/appSearch'
import WallpaperBackground from '@/components/WallpaperBackground.vue'
import CetviaChatLaunch from '@/components/CetviaChatLaunch.vue'
import CachedPanel from '@/components/CachedPanel.vue'
import MemoryNavigation from '@/components/MemoryNavigation.vue'
import { cetvia } from '@/cetvia'
import { ocean, quietStatus, surfaceAppearance } from '@/stores/appearance'
import { bridgeReads } from '@/api/panelCache'
import { setupPanelPrefetch } from '@/api/panelReads'
import { useAuthStore } from '@/stores/auth'
import { useProfileStore } from '@/stores/profile'
import { isQqPage, qqEnabled } from '@/stores/qqIntegration'

const OceanSettings = defineAsyncComponent(() => import('@/components/OceanSettings.vue'))
const AppSearch = defineAsyncComponent(() => import('@/components/AppSearch.vue'))
const StarmapPage = defineAsyncComponent(() => import('@/pages/starmap/StarmapPage.vue'))
const AshuPage = defineAsyncComponent(() => import('@/pages/ashu/AshuPage.vue'))
const CetviaWorkspacePage = defineAsyncComponent(() => import('@/pages/local/CetviaWorkspacePage.vue'))

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
watch([qqEnabled, () => auth.loggedIn], ([enabled, loggedIn]) => {
  if (!enabled && isQqPage(route.path, Boolean(cetvia?.workspaceRead && !loggedIn))) void router.replace('/funcs')
})
void useProfileStore().refresh()
const isStarmap = computed(() => route.path === '/starmap' || route.path.startsWith('/starmap/'))
const localPages = new Set(['/status', '/snowluma', '/persona', '/see', '/memories', '/diary', '/letters', '/accounts', '/params', '/maint', '/ashu'])
const localPanel = computed(() => Boolean(cetvia?.workspaceRead && !auth.loggedIn && localPages.has(route.path)))
const localView = computed(() => h(CetviaWorkspacePage, { page: route.path.slice(1) }))
const visitedStarmap = ref(false)
const visitedAshu = ref(false)
const stopQuietEvents = cetvia?.onFullscreenQuiet?.(status => { quietStatus.value = status })
watch(() => ocean.fullscreenQuiet, enabled => cetvia?.setFullscreenQuiet?.(enabled), { immediate: true })
onBeforeUnmount(() => stopQuietEvents?.())
const windowVisible = ref(typeof document === 'undefined' || !document.hidden)
function syncVisibility() { windowVisible.value = !document.hidden }
onMounted(() => {
  document.addEventListener('visibilitychange', syncVisibility)
  syncVisibility()
})
onBeforeUnmount(() => document.removeEventListener('visibilitychange', syncVisibility))
watch([isStarmap, bridgeReads.generation],
  ([starmap, session], previous) => {
    if (session !== previous?.[1]) visitedStarmap.value = false
    if (starmap) visitedStarmap.value = true
  }, { immediate: true })
watch([() => route.path, () => auth.loggedIn, bridgeReads.generation], ([path, loggedIn, session], previous) => {
  if (!loggedIn || session !== previous?.[2]) visitedAshu.value = false
  if (path === '/ashu' && loggedIn) visitedAshu.value = true
}, { immediate: true })
setupPanelPrefetch(() => route.path, () => windowVisible.value && auth.loggedIn && !auth.verifying)
// 登录页独占全屏（无侧栏/顶栏），其余页面走「侧栏 + 顶栏 + 内容」布局
const isLogin = computed(() => route.path === '/login' || route.path === '/setup')
const isChat = computed(() => route.path === '/chat')
// Keep drawer state after its first visit, including pending wallpaper selections.
const oceanOpen = ref<boolean>()
const settingFocus = ref('')
const searchOpen = ref(false)
const overlayOpen = computed(() => Boolean(oceanOpen.value || searchOpen.value))
let stopShortcut: (() => void) | undefined
function openSearch() {
  if (!isLogin.value && !document.querySelector('dialog[open]:not(.search-panel)')) searchOpen.value = true
}
function searchKey(event: KeyboardEvent) {
  if (event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    openSearch()
  }
}
onMounted(() => {
  stopShortcut = cetvia?.onSearchShortcut?.(openSearch)
  window.addEventListener('keydown', searchKey)
})
onBeforeUnmount(() => { stopShortcut?.(); window.removeEventListener('keydown', searchKey) })
watch(isLogin, value => { if (value) searchOpen.value = false })
async function chooseSearch(row: SearchResult) {
  searchOpen.value = false
  if (row.kind === 'setting') {
    settingFocus.value = row.key
    oceanOpen.value = true
  } else {
    oceanOpen.value = false
    if (row.kind === 'chat') {
      pendingChatResult.value = row.key
      await router.push('/chat')
      if (route.path !== '/chat') pendingChatResult.value = undefined
    } else if (row.kind === 'star') {
      await router.push({ path: '/starmap', query: { mode: 'local', focus: row.key } })
    } else await router.push(row.key)
  }
}
watch([surfaceAppearance, () => ocean.interfaceMotion && !ocean.powerSave && !quietStatus.value.active], ([appearance, motion]) => {
  cetvia?.chatGlass?.({ ...appearance, motion })
}, { immediate: true })
watch([overlayOpen, isChat], ([open, chat]) => {
  if (chat) window.dispatchEvent(new CustomEvent('cetvia:appearance-drawer', { detail: Boolean(open) }))
}, { flush: 'post' })
</script>

<template>
  <WallpaperBackground :covered="isStarmap" :quiet="quietStatus.active" :preview="oceanOpen" />
  <div class="app-shell" :class="{ 'app-shell--chat': isChat }">
    <ResizableSidebar v-if="!isLogin" />
    <div class="app-main">
      <AppTopbar v-if="!isLogin" @appearance="settingFocus = ''; oceanOpen = true" @search="openSearch" />
      <main class="app-content" :class="{ 'app-chat': isChat }">
        <MemoryNavigation v-if="isStarmap || route.path === '/local-memory' || route.path === '/memories'" />
        <div v-if="isStarmap || visitedStarmap" v-show="isStarmap" class="retained-starmap"
          :key="bridgeReads.generation.value">
          <StarmapPage :active="isStarmap && windowVisible && !quietStatus.active" />
        </div>
        <div v-if="auth.loggedIn && (route.path === '/ashu' || visitedAshu)" v-show="route.path === '/ashu'" class="retained-starmap"
          :key="'ashu:' + bridgeReads.generation.value">
          <AshuPage />
        </div>
        <router-view v-slot="{ Component }">
          <KeepAlive :key="bridgeReads.generation.value" :max="24">
            <CachedPanel v-if="Component && !isStarmap && !isLogin && (route.path !== '/ashu' || localPanel)" :key="route.path + (localPanel ? ':local' : ':bridge')"
              :view="localPanel ? localView : Component" :page="route.path" />
          </KeepAlive>
          <component v-if="isLogin" :is="Component" />
        </router-view>
      </main>
    </div>
    <AppToast v-if="!quietStatus.active" />
  </div>
  <div v-if="route.path === '/login'" class="login-quick-chat">
    <CetviaChatLaunch />
  </div>
  <OceanSettings v-if="oceanOpen !== undefined" :open="oceanOpen" :focus-section="settingFocus" @focused="settingFocus = ''" @close="oceanOpen = false" />
  <AppSearch v-if="searchOpen" @close="searchOpen = false" @choose="chooseSearch" />
</template>

<style>
.login-quick-chat { position: fixed; top: 18px; right: 20px; z-index: 5; }
/* 全局基础样式；设计变量在 design/tokens.css */
* {
  box-sizing: border-box;
}
/* HIDE_SCROLLBAR_V1：滚动条一律隐藏（仍可滚轮/触控板滚动），让画面像原生应用 */
* {
  scrollbar-width: none; /* Firefox */
  -ms-overflow-style: none; /* 旧 Edge */
}
*::-webkit-scrollbar {
  width: 0;
  height: 0;
  display: none;
}
html,
body,
#app {
  margin: 0;
  height: 100%;
  overflow: hidden;
}
body {
  /* 背景由 OceanBackground（WebGL 实时海洋）绘制；这里只留兜底底色 */
  background: var(--wc-bg);
  color: var(--wc-ink);
  font: 14px/1.65 var(--wc-font-ui);
  -webkit-font-smoothing: antialiased;
}
#app {
  position: relative;
  z-index: 1;
}
.app-shell {
  position: relative;
  z-index: 1;
  display: flex;
  height: 100%;
  min-width: 0;
}
.app-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.app-content {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 0;
}
.retained-starmap { flex: 1; min-height: 0; overflow: auto; padding: 20px var(--wc-content-gutter) 42px; }
.app-chat { padding: 0; overflow: hidden; }
.app-shell--chat .app-main { overflow: hidden; }
</style>
