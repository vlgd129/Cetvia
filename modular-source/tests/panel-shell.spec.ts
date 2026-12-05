import { createPinia, type Pinia } from 'pinia'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter } from 'vue-router'
import { expect, it } from 'vitest'
import AppSidebar from '../src/components/AppSidebar.vue'
import LoginPage from '../src/pages/login/LoginPage.vue'
import { useAuthStore } from '../src/stores/auth'

function shell(component: typeof AppSidebar | typeof LoginPage) {
  const names = {
    '/chat': '聊天',
    '/dashboard': '仪表盘',
    '/qq': 'QQ 连接',
    '/about': '关于 Cetvia',
    '/status': '状态',
    '/snowluma': 'SnowLuma 管理',
    '/persona': '人格卡',
    '/see': '看屏幕',
    '/starmap': '记忆',
    '/memories': '我的记忆',
    '/local-memory': '本机记忆',
    '/diary': '日记',
    '/letters': '信',
    '/accounts': '账号与白名单',
    '/params': '参数',
    '/personalization': '个性化',
    '/maint': '维护',
    '/funcs': '功能',
    '/ashu': '阿枢',
  }
  const placeholder = { render: () => null }
  const routes = Object.keys(names).map(path => ({ path, component: placeholder }))
  const router = createRouter({ history: createMemoryHistory(), routes: [...routes, { path: '/login', component: placeholder }] })
  const app = createSSRApp(component)
  const pinia = createPinia()
  app.use(pinia)
  app.use(router)
  return { app, names, pinia }
}

it('Cetvia 主界面保留原控制台全部面板入口', async () => {
  const { app, names } = shell(AppSidebar)
  const html = await renderToString(app)
  expect(html).toMatch(/<b\b[^>]*>Cetvia<\/b>/)
  expect(html).toContain('连接本机桥接')
  expect(html).not.toContain('href="/local-memory"')
  expect(html).not.toContain('href="/memories"')
  for (const [path, name] of Object.entries(names).filter(([path]) => !['/local-memory', '/memories'].includes(path))) {
    const link = html.split('href="' + path + '"')[1]?.split('</a>')[0]
    expect(link).toContain(name)
  }
})

it('Cetvia 连接页提供本机桥接地址和访问令牌', async () => {
  const { app, pinia } = shell(LoginPage)
  const auth = useAuthStore(pinia as Pinia)
  auth.initialized = true
  auth.loginReason = '找不到桥接令牌文件；可手动填写访问令牌。'
  const html = await renderToString(app)
  expect(html).toMatch(/<h2\b[^>]*>Cetvia<\/h2>/)
  expect(html).toContain('placeholder="http://127.0.0.1:3100"')
  expect(html).toContain('type="url"')
  expect(html).toContain('type="password"')
  expect(html).toContain('aria-label="访问令牌"')
})

it('Cetvia 自动连接完成前显示启动提示，不提前显示手动令牌框', async () => {
  const { app } = shell(LoginPage)
  const html = await renderToString(app)
  expect(html).toContain('正在读取本机桥接令牌并自动连接…')
  expect(html).not.toContain('aria-label="访问令牌"')
})
