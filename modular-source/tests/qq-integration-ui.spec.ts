import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { beforeEach, expect, it, vi } from 'vitest'
import router from '../src/router'
import { useAuthStore } from '../src/stores/auth'
import { loadQqIntegration, qqBusy, qqEnabled, qqError, setQqIntegration } from '../src/stores/qqIntegration'
import QqIntegrationCard from '../src/pages/funcs/QqIntegrationCard.vue'
import AppSidebar from '../src/components/AppSidebar.vue'
import { useStatusStore } from '../src/stores/status'
import { apiClient } from '../src/api/client'

const ipc = vi.hoisted(() => ({
  integrationQqStatus: vi.fn(async () => ({ enabled: false })),
  integrationQqSetEnabled: vi.fn(async (enabled: boolean) => ({ enabled })),
  workspaceRead: vi.fn(),
}))
vi.mock('@/cetvia', () => ({ cetvia: ipc }))
vi.mock('vue-router', async (original) => {
  const actual = await original<typeof import('vue-router')>()
  return { ...actual, createWebHashHistory: actual.createMemoryHistory }
})

beforeEach(async () => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  useAuthStore().initialized = true
  await loadQqIntegration(true)
})

async function render(component: typeof AppSidebar | typeof QqIntegrationCard) {
  const app = createSSRApp(component)
  app.use(createPinia()).use(router)
  return renderToString(app)
}

it('gates saved links and reveals the three management entries only after enabling the tool', async () => {
  const pages = ['/qq', '/snowluma', '/accounts']
  await router.push('/params')
  expect(router.currentRoute.value.path).toBe('/funcs')
  for (const page of pages) {
    await router.push(page)
    expect(router.currentRoute.value.path).toBe('/funcs')
  }
  const offSidebar = await render(AppSidebar)
  const offCard = await render(QqIntegrationCard)
  expect(offCard).toContain('启用 QQ 接入')
  expect(offCard).toContain('已关闭')
  for (const page of pages) expect(offSidebar + offCard).not.toContain('href="' + page + '"')

  await setQqIntegration(true)
  const onSidebar = await render(AppSidebar)
  const onCard = await render(QqIntegrationCard)
  await router.push('/params')
  expect(router.currentRoute.value.path).toBe('/params')
  for (const page of pages) {
    expect(onSidebar).toContain('href="' + page + '"')
    expect(onCard).toContain('href="' + page + '"')
    await router.push(page)
    expect(router.currentRoute.value.path).toBe(page)
  }
  await setQqIntegration(false)
  await router.push('/snowluma/?from=old')
  expect(router.currentRoute.value.path).toBe('/funcs')
})

it('uses the confirmed state and allows retrying after a failed change', async () => {
  ipc.integrationQqSetEnabled.mockRejectedValueOnce(Error('保存未完成'))
  await setQqIntegration(true)
  expect(qqError.value).toBe('保存未完成')
  expect(qqEnabled.value).toBe(false)
  expect(qqBusy.value).toBe(false)
  await setQqIntegration(true)
  expect(qqEnabled.value).toBe(true)
  expect(qqError.value).toBe('')
})

it('refreshes core status without polling the gateway until QQ is enabled', async () => {
  const request = vi.spyOn(apiClient, 'request').mockResolvedValue({})
  try {
    const status = useStatusStore()
    await status.refresh(true)
    expect(request.mock.calls.map(([path]) => path)).toContain('/api/panel/context')
    expect(request.mock.calls.map(([path]) => path)).not.toContain('/api/panel/snowluma')
    await setQqIntegration(true)
    await status.refresh(true)
    expect(request.mock.calls.map(([path]) => path)).toContain('/api/panel/snowluma')
  } finally { request.mockRestore() }
})
