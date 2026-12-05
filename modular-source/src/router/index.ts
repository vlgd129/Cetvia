import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { cetvia } from '@/cetvia'
import { useAuthStore } from '@/stores/auth'
import { shouldPromptExistingBridgeLogin } from './startup'
import { ensureSetup, setupComplete } from '@/stores/onboarding'
import { isQqPage, loadQqIntegration, qqEnabled } from '@/stores/qqIntegration'
import CetviaChatPage from '@/pages/chat/CetviaChatPage.vue'

const loadStarmap = () => import('@/pages/starmap/StarmapPage.vue')

/** hash 模式（Electron file:// 兼容）。meta.title/desc 供顶栏显示 */
const routes: RouteRecordRaw[] = [
  { path: '/', component: { render: () => null }, beforeEnter: async () => {
    const auth = useAuthStore()
    await auth.initialize()
    if (!cetvia?.workspaceRead && shouldPromptExistingBridgeLogin(Boolean(cetvia?.consoleAccess), auth.loggedIn, auth.loginReason)) {
      return { path: '/login', query: { redirect: '/chat' } }
    }
    return '/chat'
  } },
  { path: '/chat', name: 'chat', component: CetviaChatPage, meta: { title: 'Cetvia 聊天' } },
  { path: '/dashboard', name: 'dashboard', component: () => import('@/pages/dashboard/CetviaDashboardPage.vue'), meta: { title: '仪表盘', desc: '实时 Token 用量、估算花费与 DSH 账号余额。' } },
  { path: '/setup', name: 'setup', component: () => import('@/pages/setup/CetviaSetupPage.vue'), meta: { title: '首次设置', desc: '为你的 Cetvia 选择连接与本机资料。' } },
  { path: '/about', name: 'about', component: () => import('@/pages/about/CetviaAboutPage.vue'), meta: { title: '关于 Cetvia' } },
  { path: '/personalization', name: 'personalization', component: () => import('@/pages/personalization/CetviaPersonalizationPage.vue'), meta: { title: '个性化', desc: '设置伙伴的名字、副标题、生日与头像。' } },
  { path: '/qq', name: 'qq', component: () => import('@/pages/qq/CetviaQqPage.vue'), meta: { title: 'QQ 连接' } },
  { path: '/local-memory', name: 'local-memory', component: () => import('@/pages/memories/CetviaLocalMemoryPage.vue'), meta: { title: '本机记忆' } },
  { path: '/status', name: 'status', component: () => import('@/pages/status/StatusPage.vue'), meta: { title: '状态', desc: '现在活着没有、记忆多少、情绪怎样。' } },
  // /login 是控制台自己的**令牌门禁**页（不在这里动）。
  // 旧面板 page=login 渲染的是 SnowLuma 的「登录 / 管理」视图 —— 那件事搬到独立的 /snowluma。
  { path: '/login', name: 'login', component: () => import('@/pages/login/LoginPage.vue'), meta: { title: '登录', desc: '输入控制台访问令牌，验证通过后进入面板。' } },
  { path: '/snowluma', name: 'snowluma', component: () => import('@/pages/login/SnowlumaLoginPage.vue'), meta: { title: 'SnowLuma 管理', desc: '查看网关状态、启停服务或扫码登录 QQ。' } },
  { path: '/accounts', name: 'accounts', component: () => import('@/pages/accounts/AccountsPage.vue'), meta: { title: '账号与白名单', desc: '谁能找她说话、谁被挡在外面。' } },
  { path: '/starmap', name: 'starmap', component: loadStarmap, meta: { title: '记忆星图', desc: '点开星辰阅读记忆，或与伙伴接着聊。' } },
  { path: '/starmap/star', name: 'starmap-star', component: loadStarmap, meta: { title: '记忆星图' } },
  { path: '/starmap/galaxy', name: 'starmap-galaxy', component: loadStarmap, meta: { title: '记忆星图' } },
  { path: '/memories', name: 'memories', component: () => import('@/pages/memories/MemoriesPage.vue'), meta: { title: '我的记忆', desc: '她那本 memory（meow-memory）里的条目：事实、教训、话题、规则、项目。只读。' } },
  { path: '/persona', name: 'persona', component: () => import('@/pages/persona/PersonaPage.vue'), meta: { title: '人格卡', desc: '她是谁——这一页改的是「人」，不是参数。' } },
  { path: '/diary', name: 'diary', component: () => import('@/pages/diary/DiaryPage.vue'), meta: { title: '日记', desc: '她自己写下的东西，按天归档。只读。' } },
  { path: '/letters', name: 'letters', component: () => import('@/pages/letters/LettersPage.vue'), meta: { title: '信', desc: '你们两个人之间的信。只读。' } },
  { path: '/params', name: 'params', component: () => import('@/pages/params/ParamsPage.vue'), meta: { title: '参数', desc: '她的大脑数值都在这里。改完点保存，下一次心跳（≤20 分钟）生效。' } },
  { path: '/maint', name: 'maint', component: () => import('@/pages/maint/MaintPage.vue'), meta: { title: '维护', desc: '检查服务状态、备份配置和查看日志。' } },
  { path: '/funcs', name: 'funcs', component: () => import('@/pages/funcs/FuncsPage.vue'), meta: { title: '功能', desc: '管理伙伴能力与本机工具。' } },
  { path: '/see', name: 'see', component: () => import('@/pages/see/SeeNowPage.vue'), meta: { title: '看屏幕', desc: '她正在看你的屏幕时说的话；也可以在这里直接跟她讲。' } },
  { path: '/ashu', name: 'ashu', component: () => import('@/pages/ashu/AshuPage.vue'), meta: { title: '阿枢', desc: '阿枢——电脑这边那个自己：经验与判断（ashu_memory）。只读。' } },
]

const router = createRouter({
  history: createWebHashHistory(),
  routes,
})

/** 本机聊天和关于页可直接打开，其余控制台功能沿用访问令牌登录。 */
router.beforeEach(async (to) => {
  await ensureSetup()
  if (cetvia?.onboardingStatus && !setupComplete.value && to.path !== '/setup') return '/setup'
  if (to.path === '/setup') return true
  const auth = useAuthStore()
  await auth.initialize()
  await loadQqIntegration()
  if (!qqEnabled.value && isQqPage(to.path, Boolean(cetvia?.workspaceRead && !auth.loggedIn))) return '/funcs'
  if (!auth.loggedIn && !cetvia?.workspaceRead && !['/login', '/chat', '/about', '/personalization', '/qq', '/dashboard', '/local-memory', '/starmap', '/starmap/star', '/starmap/galaxy'].includes(to.path)) {
    return { path: '/login', query: { redirect: to.fullPath } }
  }
  if (auth.loggedIn && to.path === '/login') {
    return { path: '/status' }
  }
  return true
})

export default router
