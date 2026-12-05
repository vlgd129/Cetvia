import { createRouter, createWebHashHistory } from 'vue-router'
import type { RouteRecordRaw } from 'vue-router'
import { cetvia } from '@/cetvia'
import { useAuthStore } from '@/stores/auth'
import { shouldPromptExistingBridgeLogin } from './startup'
import { ensureSetup, setupComplete } from '@/stores/onboarding'
import { isQqPage, loadQqIntegration, qqEnabled } from '@/stores/qqIntegration'
import CetviaSetupPage from '@/pages/setup/CetviaSetupPage.vue'

import StatusPage from '@/pages/status/StatusPage.vue'
import LoginPage from '@/pages/login/LoginPage.vue'
import SnowlumaLoginPage from '@/pages/login/SnowlumaLoginPage.vue'
import AccountsPage from '@/pages/accounts/AccountsPage.vue'
import StarmapPage from '@/pages/starmap/StarmapPage.vue'
import MemoriesPage from '@/pages/memories/MemoriesPage.vue'
import PersonaPage from '@/pages/persona/PersonaPage.vue'
import DiaryPage from '@/pages/diary/DiaryPage.vue'
import LettersPage from '@/pages/letters/LettersPage.vue'
import ParamsPage from '@/pages/params/ParamsPage.vue'
import MaintPage from '@/pages/maint/MaintPage.vue'
import FuncsPage from '@/pages/funcs/FuncsPage.vue'
import AshuPage from '@/pages/ashu/AshuPage.vue'
import SeeNowPage from '@/pages/see/SeeNowPage.vue'
import CetviaChatPage from '@/pages/chat/CetviaChatPage.vue'
import CetviaAboutPage from '@/pages/about/CetviaAboutPage.vue'
import CetviaQqPage from '@/pages/qq/CetviaQqPage.vue'
import CetviaDashboardPage from '@/pages/dashboard/CetviaDashboardPage.vue'
import CetviaLocalMemoryPage from '@/pages/memories/CetviaLocalMemoryPage.vue'
import CetviaPersonalizationPage from '@/pages/personalization/CetviaPersonalizationPage.vue'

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
  { path: '/dashboard', name: 'dashboard', component: CetviaDashboardPage, meta: { title: '仪表盘', desc: '实时 Token 用量、估算花费与 DSH 账号余额。' } },
  { path: '/setup', name: 'setup', component: CetviaSetupPage, meta: { title: '首次设置', desc: '为你的 Cetvia 选择连接与本机资料。' } },
  { path: '/about', name: 'about', component: CetviaAboutPage, meta: { title: '关于 Cetvia' } },
  { path: '/personalization', name: 'personalization', component: CetviaPersonalizationPage, meta: { title: '个性化', desc: '设置伙伴的名字、副标题、生日与头像。' } },
  { path: '/qq', name: 'qq', component: CetviaQqPage, meta: { title: 'QQ 连接' } },
  { path: '/local-memory', name: 'local-memory', component: CetviaLocalMemoryPage, meta: { title: '本机记忆' } },
  { path: '/status', name: 'status', component: StatusPage, meta: { title: '状态', desc: '现在活着没有、记忆多少、情绪怎样。' } },
  // /login 是控制台自己的**令牌门禁**页（不在这里动）。
  // 旧面板 page=login 渲染的是 SnowLuma 的「登录 / 管理」视图 —— 那件事搬到独立的 /snowluma。
  { path: '/login', name: 'login', component: LoginPage, meta: { title: '登录', desc: '输入控制台访问令牌，验证通过后进入面板。' } },
  { path: '/snowluma', name: 'snowluma', component: SnowlumaLoginPage, meta: { title: 'SnowLuma 管理', desc: '查看网关状态、启停服务或扫码登录 QQ。' } },
  { path: '/accounts', name: 'accounts', component: AccountsPage, meta: { title: '账号与白名单', desc: '谁能找她说话、谁被挡在外面。' } },
  { path: '/starmap', name: 'starmap', component: StarmapPage, meta: { title: '记忆星图', desc: '她自己那颗记忆星海。只读：这里只能看，不能改里面的文字。' } },
  { path: '/starmap/star', name: 'starmap-star', component: StarmapPage, meta: { title: '记忆星图' } },
  { path: '/starmap/galaxy', name: 'starmap-galaxy', component: StarmapPage, meta: { title: '记忆星图' } },
  { path: '/memories', name: 'memories', component: MemoriesPage, meta: { title: '我的记忆', desc: '她那本 memory（meow-memory）里的条目：事实、教训、话题、规则、项目。只读。' } },
  { path: '/persona', name: 'persona', component: PersonaPage, meta: { title: '人格卡', desc: '她是谁——这一页改的是「人」，不是参数。' } },
  { path: '/diary', name: 'diary', component: DiaryPage, meta: { title: '日记', desc: '她自己写下的东西，按天归档。只读。' } },
  { path: '/letters', name: 'letters', component: LettersPage, meta: { title: '信', desc: '你们两个人之间的信。只读。' } },
  { path: '/params', name: 'params', component: ParamsPage, meta: { title: '参数', desc: '她的大脑数值都在这里。改完点保存，下一次心跳（≤20 分钟）生效。' } },
  { path: '/maint', name: 'maint', component: MaintPage, meta: { title: '维护', desc: '检查服务状态、备份配置和查看日志。' } },
  { path: '/funcs', name: 'funcs', component: FuncsPage, meta: { title: '功能', desc: '管理小鲸的能力与本机工具。' } },
  { path: '/see', name: 'see', component: SeeNowPage, meta: { title: '看屏幕', desc: '她正在看你的屏幕时说的话；也可以在这里直接跟她讲。' } },
  { path: '/ashu', name: 'ashu', component: AshuPage, meta: { title: '阿枢', desc: '阿枢——电脑这边那个自己：经验与判断（ashu_memory）。只读。' } },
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
