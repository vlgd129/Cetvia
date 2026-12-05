<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import CetviaProfileAvatar from './CetviaProfileAvatar.vue'
import { useProfileStore } from '@/stores/profile'
import { isQqPage, qqEnabled } from '@/stores/qqIntegration'
import { cetvia } from '@/cetvia'

interface NavItem {
  to: string
  icon: string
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
      { to: '/chat', icon: '☏', label: '聊天' },
      { to: '/dashboard', icon: '◫', label: '仪表盘' },
      { to: '/funcs', icon: '⊞', label: '功能' },
      { to: '/qq', icon: '∞', label: 'QQ 连接' },
    ],
  },
  {
    name: '她',
    items: [
      { to: '/status', icon: '◉', label: '状态' },
      // 旧面板「登录管理」= SnowLuma 登录 / 管理视图；控制台自己的令牌门禁仍只在 /login
      { to: '/snowluma', icon: '⌑', label: 'SnowLuma 管理' },
      { to: '/persona', icon: '◇', label: '人格卡' },
      // 看屏幕：原来那个独立小窗收进控制台（球已删）
      { to: '/see', icon: '◎', label: '看屏幕' },
    ],
  },
  {
    name: '记忆',
    items: [
      { to: '/starmap', icon: '✧', label: '记忆星图' },
      { to: '/local-memory', icon: '▤', label: '本机记忆' },
      { to: '/memories', icon: '▥', label: '我的记忆' },
    ],
  },
  {
    name: '内容',
    items: [
      { to: '/diary', icon: '▣', label: '日记' },
      { to: '/letters', icon: '✉︎', label: '信' },
    ],
  },
  {
    name: '管理',
    items: [
      { to: '/accounts', icon: '♙', label: '账号与白名单' },
      { to: '/params', icon: '≡', label: '参数' },
      { to: '/personalization', icon: '◈', label: '个性化' },
      { to: '/maint', icon: '⚙︎', label: '维护' },
      { to: '/ashu', icon: '▱', label: '阿枢' },
      { to: '/about', icon: 'ⓘ', label: '关于 Cetvia' },
    ],
  },
]

const router = useRouter()
const auth = useAuthStore()
const profile = useProfileStore()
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
  <aside class="side">
    <div class="brand">
      <CetviaProfileAvatar class="logo" />
      <div class="brand-txt">
        <b>Cetvia</b>
        <span>{{ profile.subtitle || profile.displayName }}</span>
      </div>
    </div>
    <nav class="nav" aria-label="主导航">
      <template v-for="g in visibleGroups" :key="g.name">
        <div class="grp">{{ g.name }}</div>
        <router-link v-for="it in g.items" :key="it.to" class="nav-item" :to="it.to">
          <span class="ico" aria-hidden="true">{{ it.icon }}</span>{{ it.label }}
        </router-link>
      </template>
    </nav>
    <div class="side-foot">
      <button v-if="auth.loggedIn" class="nav-foot" type="button" @click="logout">
        <span class="ico" aria-hidden="true">↗</span>退出登录
      </button>
      <button v-else class="nav-foot" type="button" @click="router.push('/login')">
        <span class="ico" aria-hidden="true">∞</span>连接本机桥接
      </button>
    </div>
  </aside>
</template>

<style scoped>
.side {
  width: var(--wc-sidebar-w);
  flex: 0 0 var(--wc-sidebar-w);
  background: var(--wc-sidebar);
  backdrop-filter: var(--wc-glass-filter);
  border-right: 1px solid var(--wc-line);
  display: flex;
  flex-direction: column;
}
.brand {
  display: flex;
  gap: 11px;
  align-items: center;
  padding: 18px 17px 15px;
}
.logo {
  width: 40px;
  height: 40px;
  border-radius: 12px;
  object-fit: cover;
  display: block;
  box-shadow: 0 0 0 1px rgb(193 224 251 / .28), 0 4px 12px rgb(5 18 30 / .28);
  flex: 0 0 auto;
  background: linear-gradient(160deg, #8fb6e8, #5f8fd0);
}
.brand-txt {
  min-width: 0;
}
.brand-txt b, .brand-txt span {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.brand-txt b {
  font-size: 16px;
  line-height: 1.25;
  color: var(--wc-ink);
}
.brand-txt span {
  font-size: 12px;
  color: var(--wc-muted);
}
.nav {
  flex: 1;
  overflow: auto;
  padding: 2px 11px 16px;
}
.grp {
  font-size: 11px;
  color: var(--wc-muted);
  padding: 13px 10px 4px;
  letter-spacing: .06em;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  text-decoration: none;
  color: var(--wc-ink-2);
  padding: 8px 10px;
  border-radius: 9px;
  font-size: 13px;
  position: relative;
  transition: background 0.16s ease, color 0.16s ease;
}
/* 选中项的左侧蓝条：从 0 长出来，切换时跟着走 */
.nav-item::before {
  content: '';
  position: absolute;
  left: 2px;
  top: 50%;
  width: 3px;
  height: 0;
  border-radius: 2px;
  background: var(--wc-focus);
  transform: translateY(-50%);
  transition: height 0.2s cubic-bezier(0.22, 1, 0.36, 1);
}
.nav-item.router-link-active::before {
  height: 16px;
}
.nav-item .ico {
  width: 20px;
  text-align: center;
  color: var(--wc-muted);
  font: 17px/1 "Segoe UI Symbol", sans-serif;
  flex: 0 0 auto;
}
.nav-item:hover {
  background: var(--wc-warm);
  color: var(--wc-ink);
}
.nav-item.router-link-active {
  background: linear-gradient(90deg, rgb(132 187 233 / .27), rgb(132 187 233 / .11));
  color: #ffffff;
  font-weight: 650;
  box-shadow: 0 0 0 1px rgb(167 208 247 / .24) inset;
}
.nav-item.router-link-active .ico { color: var(--wc-focus); }
.brand-txt, .grp, .nav-item, .nav-foot { text-shadow: var(--wc-text-shadow); }
.side-foot {
  padding: 8px 10px 14px;
  border-top: 1px solid var(--wc-line);
}
.nav-foot {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  border: 0;
  background: transparent;
  color: var(--wc-muted);
  padding: 8px 10px;
  border-radius: 9px;
  font-size: 12.5px;
  cursor: pointer;
  font-family: inherit;
}
.nav-foot .ico {
  width: 20px;
  text-align: center;
  font-size: 13px;
  flex: 0 0 auto;
}
.nav-foot:hover {
  background: var(--wc-warm);
  color: var(--wc-ink);
}
@media (prefers-reduced-motion: reduce) {
  .nav-item, .nav-item::before { transition: none; }
}
</style>
