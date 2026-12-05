<script setup lang="ts">
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import ResizableSidebar from '@/components/ResizableSidebar.vue'
import AppTopbar from '@/components/AppTopbar.vue'
import AppToast from '@/components/AppToast.vue'
import WallpaperBackground from '@/components/WallpaperBackground.vue'
import OceanSettings from '@/components/OceanSettings.vue'
import CetviaChatLaunch from '@/components/CetviaChatLaunch.vue'
import CachedPanel from '@/components/CachedPanel.vue'
import StarmapPage from '@/pages/starmap/StarmapPage.vue'
import AshuPage from '@/pages/ashu/AshuPage.vue'
import CetviaWorkspacePage from '@/pages/local/CetviaWorkspacePage.vue'
import { cetvia } from '@/cetvia'
import { surfaceAppearance } from '@/stores/appearance'
import { bridgeReads } from '@/api/panelCache'
import { setupPanelPrefetch } from '@/api/panelReads'
import { useAuthStore } from '@/stores/auth'
import { useProfileStore } from '@/stores/profile'
import { isQqPage, qqEnabled } from '@/stores/qqIntegration'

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
const oceanOpen = ref(false)
watch(surfaceAppearance, appearance => {
  cetvia?.chatGlass?.(appearance)
}, { immediate: true })
watch([oceanOpen, isChat], ([open, chat]) => {
  if (chat) window.dispatchEvent(new CustomEvent('cetvia:appearance-drawer', { detail: open }))
}, { flush: 'post' })
</script>

<template>
  <WallpaperBackground :covered="isStarmap" :preview="oceanOpen" />
  <div class="app-shell" :class="{ 'app-shell--chat': isChat }">
    <ResizableSidebar v-if="!isLogin" />
    <div class="app-main">
      <AppTopbar v-if="!isLogin" @appearance="oceanOpen = true" />
      <main class="app-content" :class="{ 'app-chat': isChat }">
        <div v-if="isStarmap || visitedStarmap" v-show="isStarmap" class="retained-starmap"
          :key="bridgeReads.generation.value">
          <StarmapPage :active="isStarmap && windowVisible" />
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
    <AppToast />
  </div>
  <div v-if="route.path === '/login'" class="login-quick-chat">
    <CetviaChatLaunch />
  </div>
  <OceanSettings :open="oceanOpen" @close="oceanOpen = false" />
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
  font: 14px/1.7 "Microsoft YaHei", "Segoe UI", sans-serif;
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
/* 页面切换过渡：淡入 + 6px 上浮，离开更快一点（切换才算"丝滑"） */
.page-enter-active {
  transition: opacity 0.2s ease, transform 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.page-leave-active {
  transition: opacity 0.12s ease, transform 0.12s ease;
}
.page-enter-from {
  opacity: 0;
  transform: translateY(7px);
}
.page-leave-to {
  opacity: 0;
  transform: translateY(-4px);
}
/* 系统开了「减少动态效果」就关掉动画 */
@media (prefers-reduced-motion: reduce) {
  .page-enter-active,
  .page-leave-active {
    transition: none;
  }
}
</style>
