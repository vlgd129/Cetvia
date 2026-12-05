<script setup lang="ts">
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import CetviaProfileAvatar from './CetviaProfileAvatar.vue'
import { useProfileStore } from '@/stores/profile'
import { isQqPage, qqEnabled } from '@/stores/qqIntegration'
import { cetvia } from '@/cetvia'

interface NavItem {
  to: string
  icon: string
  glyph: string
  label: string
}
interface NavGroup {
  name: string
  items: NavItem[]
}

const groups: NavGroup[] = [
  {
    name: '常用',
    items: [
      { to: '/chat', icon: '☏', glyph: '\ue8f2', label: '聊天' },
      { to: '/dashboard', icon: '◫', glyph: '\ue9d9', label: '仪表盘' },
      { to: '/funcs', icon: '⊞', glyph: '\ue71d', label: '功能' },
      { to: '/qq', icon: '∞', glyph: '\ue71b', label: 'QQ 连接' },
    ],
  },
  {
    name: '伙伴',
    items: [
      { to: '/status', icon: '◉', glyph: '\ue95e', label: '状态' },
      // 旧面板「登录管理」= SnowLuma 登录 / 管理视图；控制台自己的令牌门禁仍只在 /login
      { to: '/snowluma', icon: '⌑', glyph: '\ue968', label: 'SnowLuma 管理' },
      { to: '/persona', icon: '◇', glyph: '\ue8d4', label: '人格卡' },
      // 看屏幕：原来那个独立小窗收进控制台（球已删）
      { to: '/see', icon: '◎', glyph: '\ue7f4', label: '看屏幕' },
    ],
  },
  {
    name: '记忆',
    items: [
      { to: '/starmap', icon: '✧', glyph: '\ue734', label: '记忆' },
    ],
  },
  {
    name: '内容',
    items: [
      { to: '/diary', icon: '▣', glyph: '\ue8bf', label: '日记' },
      { to: '/letters', icon: '✉︎', glyph: '\ue715', label: '信' },
    ],
  },
  {
    name: '管理',
    items: [
      { to: '/accounts', icon: '♙', glyph: '\ue716', label: '账号与白名单' },
      { to: '/params', icon: '≡', glyph: '\ue912', label: '参数' },
      { to: '/personalization', icon: '◈', glyph: '\ue790', label: '个性化' },
      { to: '/maint', icon: '⚙︎', glyph: '\ue90f', label: '维护' },
      { to: '/ashu', icon: '▱', glyph: '\ue756', label: '阿枢' },
      { to: '/about', icon: 'ⓘ', glyph: '\ue946', label: '关于 Cetvia' },
    ],
  },
]

const router = useRouter()
const route = useRoute()
const windowsIcons = typeof navigator !== 'undefined' && /Windows/i.test(navigator.userAgent)
const auth = useAuthStore()
const profile = useProfileStore()
function isCurrent(to: string) {
  return route.path === to || route.path.startsWith(to + '/') ||
    (to === '/starmap' && (route.path === '/local-memory' || route.path === '/memories'))
}
const visibleGroups = computed(() => groups.map(group => ({
  ...group, items: group.items.filter(item =>
    qqEnabled.value || !isQqPage(item.to, Boolean(cetvia?.workspaceRead && !auth.loggedIn))),
})))

function logout() {
  if (!window.confirm('清除本机保存的访问令牌，回到登录页？')) return
  auth.logout()
  void router.push('/login')
}
</script>

<template>
  <aside class="side" :class="{ 'native-icons': windowsIcons }">
    <router-link class="brand" to="/personalization" title="个性化设置" aria-label="打开伙伴个性化设置">
      <CetviaProfileAvatar class="logo" />
      <div class="brand-txt">
        <b>Cetvia</b>
        <span>{{ profile.subtitle || profile.displayName }}</span>
      </div>
    </router-link>
    <nav class="nav" aria-label="主导航">
      <div v-for="g in visibleGroups" :key="g.name" class="nav-group" role="group" :aria-label="g.name">
        <div v-if="g.items.length > 1" class="grp" aria-hidden="true">{{ g.name }}</div>
        <router-link v-for="it in g.items" :key="it.to" class="nav-item" :to="it.to"
          :class="{ 'router-link-active': isCurrent(it.to) }"
          :aria-current="isCurrent(it.to) ? 'page' : undefined"
          :aria-label="it.label" :title="it.label">
          <span class="ico" aria-hidden="true">{{ windowsIcons ? it.glyph : it.icon }}</span>
          <span class="item-label">{{ it.label }}</span>
        </router-link>
      </div>
    </nav>
    <div class="side-foot">
      <button v-if="auth.loggedIn" class="nav-foot" type="button" aria-label="退出登录" title="退出登录" @click="logout">
        <span class="ico" aria-hidden="true">{{ windowsIcons ? '\ue8bb' : '↗' }}</span>
        <span class="item-label">退出登录</span>
      </button>
      <button v-else class="nav-foot" type="button" aria-label="连接本机桥接" title="连接本机桥接" @click="router.push('/login')">
        <span class="ico" aria-hidden="true">{{ windowsIcons ? '\ue71b' : '∞' }}</span>
        <span class="item-label">连接本机桥接</span>
      </button>
    </div>
  </aside>
</template>

<style scoped>
.side {
  display: flex;
  flex-direction: column;
  width: 100%;
  min-width: 0;
  background: var(--wc-sidebar);
  backdrop-filter: var(--wc-glass-filter);
  border-inline-end: 1px solid var(--wc-line);
  text-shadow: var(--wc-text-shadow);
  container: navigation / inline-size;
}
.brand {
  display: flex;
  align-items: center;
  gap: 12px;
  margin: 0 16px;
  padding: 19px 3px 18px;
  color: inherit;
  text-decoration: none;
  border-bottom: 1px solid var(--wc-line);
}
.logo {
  flex: 0 0 auto;
  width: 39px;
  height: 39px;
  border-radius: 13px;
  box-shadow: 0 0 0 1px rgb(223 249 251 / .26);
}
.brand-txt { min-width: 0; }
.brand-txt b, .brand-txt span, .item-label {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.brand-txt b {
  color: var(--wc-ink);
  font: italic 500 32px/.96 var(--wc-display);
  letter-spacing: -.055em;
}
.brand-txt span { margin-top: 3px; font-size: 11px; color: var(--wc-muted); }
.nav {
  flex: 1;
  min-height: 0;
  overflow: auto;
  overscroll-behavior: contain;
  padding: 4px 11px 14px;
}
.grp {
  padding: 13px 12px 4px;
  font-size: 10px;
  line-height: 16px;
  letter-spacing: .1em;
  font-weight: 650;
  color: var(--wc-muted);
}
.nav-item, .nav-foot {
  position: relative;
  display: flex;
  align-items: center;
  gap: 11px;
  width: 100%;
  min-height: 33px;
  padding: 5px 12px;
  border: 1px solid transparent;
  border-radius: 8px;
  color: var(--wc-ink-2);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-decoration: none;
  text-shadow: inherit;
  transition: background-color .14s, border-color .14s, color .14s;
}
.ico {
  flex: 0 0 17px;
  text-align: center;
  color: var(--wc-muted);
  font: 16px/1 'Segoe UI Symbol', sans-serif;
}
.native-icons .ico { font-family: 'Segoe Fluent Icons', 'Segoe MDL2 Assets', sans-serif; }
.nav-item:hover, .nav-foot:hover { color: var(--wc-ink); background: var(--wc-warm); }
.nav-item:hover .ico, .nav-foot:hover .ico { color: currentColor; }
.nav-item.router-link-active {
  color: var(--wc-ink);
  overflow: hidden;
  background: linear-gradient(100deg, rgb(181 228 216 / .22), rgb(181 228 216 / .07));
  border-color: rgb(190 229 215 / .23);
  font-weight: 650;
}
.nav-item.router-link-active::before {
  position: absolute;
  content: '';
  inset-inline-start: 0;
  top: 50%;
  width: 2px;
  height: 14px;
  border-radius: 3px;
  transform: translateY(-50%);
  background: var(--wc-champagne);
}
.nav-item.router-link-active .ico { color: var(--wc-focus); }
.side-foot {
  margin: 0 13px;
  padding: 9px 0 11px;
  border-top: 1px solid var(--wc-line);
}
.nav-foot { background: transparent; font-size: 12px; cursor: pointer; }
@media (min-width: 800px) and (min-height: 570px) {
  .side { margin: 12px 5px 12px 10px; width: calc(100% - 15px); border: 1px solid var(--wc-line); border-radius: 21px; box-shadow: var(--wc-shadow); }
}
@media (prefers-reduced-motion: no-preference) {
  :root[data-interface-motion='on'] .nav-item.router-link-active::after {
    position: absolute; content: ''; inset: 0; pointer-events: none;
    background: linear-gradient(110deg, transparent 18%, rgb(214 250 236 / .14) 43%, transparent 68%);
    animation: nav-light 460ms ease-out both;
  }
}
@keyframes nav-light {
  from { transform: translateX(-95%); opacity: 0; }
  25% { opacity: 1; }
  to { transform: translateX(95%); opacity: 0; }
}
@container navigation (max-width: 185px) {
  .brand { gap: 9px; margin-inline: 11px; }
  .nav { padding-inline: 7px; }
  .nav-item, .nav-foot { gap: 8px; padding-inline: 8px; }
  .grp { padding-inline: 8px; }
  .side-foot { margin-inline: 8px; }
}
@container navigation (max-width: 125px) {
  .brand { justify-content: center; margin-inline: 7px; padding-block: 17px; }
  .brand-txt, .item-label, .grp { display: none; }
  .nav { padding-block: 0; }
  .nav-group { padding-block: 5px; }
  .nav-group + .nav-group { border-top: 1px solid var(--wc-line); }
  .nav-item, .nav-foot { justify-content: center; }
}
@media (max-height: 760px) {
  .brand { padding-block: 14px; }
  .grp { padding-top: 9px; }
  .nav-item { min-height: 30px; padding-block: 3px; }
}
@media (prefers-reduced-motion: reduce) {
  .nav-item, .nav-foot { transition: none; }
}
</style>
