import { afterEach, expect, it, vi } from 'vitest'
import WorkspacePage from '../src/pages/local/CetviaWorkspacePage.vue'
import { mountPanel, unmountPanels } from './support/mountPanel'

const ipc = vi.hoisted(() => ({ workspaceRead: vi.fn(), workspaceSave: vi.fn() }))
vi.mock('@/cetvia', () => ({ cetvia: ipc }))
vi.mock('@/api/panelReads', async () => {
  const { onMounted } = await import('vue')
  return { usePanelActivation(load: () => void) { onMounted(load); return { markFresh() {} } } }
})
afterEach(() => { unmountPanels(); vi.resetAllMocks() })

const local = { ok: true, source: 'local', roleName: '本地角色', text: '本地卡', revision: 'r1' }
const bridge = { ok: true, source: 'external', readOnly: true, roleName: '桥接角色', text: '桥接卡' }
const mountPersona = () => mountPanel(WorkspacePage, { page: 'persona' })

it('opens the actual bridge card read-only and preserves the local editor draft across sources', async () => {
  ipc.workspaceRead.mockResolvedValueOnce(bridge).mockResolvedValueOnce(local).mockResolvedValueOnce(bridge)
  const page = await mountPersona()
  expect(ipc.workspaceRead).toHaveBeenCalledWith('persona', { source: 'current' })
  expect(page.bridgeCard).toEqual(bridge)
  await page.selectPersona('local')
  expect(page.text).toBe('本地卡')
  page.text = '本地草稿'
  await page.selectPersona('current')
  expect(page.editable).toBe(false)
  await page.save()
  expect(ipc.workspaceSave).not.toHaveBeenCalled()
  await page.selectPersona('local')
  expect(ipc.workspaceRead).toHaveBeenCalledTimes(3)
  expect(page.text).toBe('本地草稿')
  ipc.workspaceSave.mockResolvedValueOnce({ ...local, text: page.text, revision: 'r2' })
  await page.save()
  expect(ipc.workspaceSave).toHaveBeenCalledWith('persona', { revision: 'r1', text: '本地草稿' })
})

it('shows bridge read failures and retries without substituting a local card', async () => {
  ipc.workspaceRead.mockResolvedValueOnce(bridge)
    .mockResolvedValueOnce({ ok: false, source: 'external', error: '读取失败' })
    .mockResolvedValueOnce(bridge)
  const page = await mountPersona()
  await page.load(true)
  expect(page.error).toBe('读取失败')
  expect(page.bridgeCard).toBeUndefined()
  expect(page.editable).toBe(false)
  await page.load(true)
  expect(page.bridgeCard).toEqual(bridge)
})

it('opens the regular local editor in bundled mode', async () => {
  ipc.workspaceRead.mockResolvedValueOnce(local)
  const page = await mountPersona()
  expect(page.showLocal).toBe(true)
  expect(page.editable).toBe(true)
  expect(page.snapshot.roleName).toBe('本地角色')
  expect(page.text).toBe('本地卡')
})
