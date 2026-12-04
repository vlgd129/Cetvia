import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRenderer, nextTick, ssrContextKey, type Component } from 'vue'
import { createDraftRead } from '../src/api/panelDraft'
import { panelBackup, panelConn, panelFeatures, panelFeaturesSave, panelHealth, panelHealthRun, panelLogs,
  panelParams, panelRestartFromMaintenance, panelStartManagedSnowluma, panelWhitelist, rolesContent, rolesUpdate } from '../src/api/endpoints'
import PersonaPage from '../src/pages/persona/PersonaPage.vue'
import ParamsPage from '../src/pages/params/ParamsPage.vue'
import BridgeFeatures from '../src/pages/funcs/BridgeFeatures.vue'
import AccountsPage from '../src/pages/accounts/AccountsPage.vue'
import MaintPage from '../src/pages/maint/MaintPage.vue'
import { applyProfile } from '../src/stores/profile'

vi.mock('../src/api/endpoints', () => ({
  rolesContent: vi.fn(), rolesUpdate: vi.fn(), panelParams: vi.fn(), panelParamsSave: vi.fn(),
  panelFeatures: vi.fn(), panelFeaturesSave: vi.fn(), panelWhitelist: vi.fn(), panelWhitelistSave: vi.fn(),
  panelBackup: vi.fn(), panelConn: vi.fn(), panelHealth: vi.fn(), panelHealthRun: vi.fn(), panelLogs: vi.fn(),
  panelRestartFromMaintenance: vi.fn(), panelStartManagedSnowluma: vi.fn(),
}))
vi.mock('../src/api/panelReads', async () => {
  const { onMounted, ref } = await import('vue')
  return { usePanelActivation(handler: () => unknown) {
    onMounted(handler)
    return { markFresh() {}, invalidate() {}, active: ref(true) }
  } }
})

describe('bridge maintenance', () => {
  it('health failure leaves logs readable and backup available with page confirmation', async () => {
    vi.mocked(panelHealth).mockRejectedValueOnce(Error('health offline')).mockResolvedValueOnce({
      health: null, backups: [{ name: 'new-backup', mb: 0.1, at: 1 }],
    })
    vi.mocked(panelLogs).mockResolvedValue({ tail: 'original log' })
    vi.mocked(panelBackup).mockResolvedValue({ copied: ['config.json'] })
    const page = await mount(MaintPage)
    expect(page.error).toContain('health offline')
    expect(page.logs).toBe('original log')
    await page.run('backup')
    expect(panelBackup).not.toHaveBeenCalled()
    await page.ask('backup', { currentTarget: null })
    await page.dismissConfirmation()
    expect(panelBackup).not.toHaveBeenCalled()
    await page.ask('backup', { currentTarget: null })
    await page.run('backup')
    expect(panelBackup).toHaveBeenCalledOnce()
    expect(page.feedback.message).toContain('已备份 1 个文件')
    expect(page.data.backups[0].name).toBe('new-backup')
  })

  it('waits for health reads before refreshing, keeps warnings, and stops concurrent mutations', async () => {
    const first = Promise.withResolvers<Record<string, unknown>>()
    const current = { health: { ledger: 'UNKNOWN', warnings: ['账本暂时无法访问'] } }
    vi.mocked(panelHealth).mockReturnValueOnce(first.promise).mockResolvedValueOnce(current)
    vi.mocked(panelLogs).mockResolvedValue({ tail: '' })
    vi.mocked(panelHealthRun).mockResolvedValueOnce(current)
    const page = await mount(MaintPage)
    const action = page.run('health')
    await page.run('snow')
    expect(panelStartManagedSnowluma).not.toHaveBeenCalled()
    first.resolve({ health: { ledger: 'OK' } })
    await action
    expect(panelHealth).toHaveBeenCalledTimes(2)
    expect(page.data.health.warnings).toEqual(['账本暂时无法访问'])
    expect(page.feedback.message).toContain('发现 1 项提示')
  })

  it('deduplicates log refresh and preserves its last result on failure', async () => {
    vi.mocked(panelHealth).mockResolvedValue({ health: null })
    vi.mocked(panelLogs).mockResolvedValueOnce({ tail: 'useful log' })
    const page = await mount(MaintPage)
    const refresh = Promise.withResolvers<Record<string, unknown>>()
    vi.mocked(panelLogs).mockReturnValueOnce(refresh.promise)
    const a = page.loadLogs()
    const b = page.loadLogs()
    expect(panelLogs).toHaveBeenCalledTimes(2)
    refresh.reject(Error('log offline'))
    await Promise.all([a, b])
    expect(page.logs).toBe('useful log')
    expect(page.logError).toContain('log offline')
  })

  it('confirms restart, polls for reachability, and refreshes the report when it returns', async () => {
    vi.mocked(panelHealth).mockResolvedValue({ health: null })
    vi.mocked(panelLogs).mockResolvedValue({ tail: 'bridge log' })
    vi.mocked(panelRestartFromMaintenance).mockResolvedValue({ ok: true })
    vi.mocked(panelConn).mockRejectedValueOnce(Error('offline')).mockResolvedValueOnce({ bridge: true })
    const page = await mount(MaintPage)
    vi.useFakeTimers()
    try {
      await page.ask('restart', { currentTarget: null })
      const restarted = page.run('restart')
      await vi.advanceTimersByTimeAsync(2000)
      await restarted
      expect(panelRestartFromMaintenance).toHaveBeenCalledOnce()
      expect(panelConn).toHaveBeenCalledWith(1800)
      expect(panelHealth).toHaveBeenCalledTimes(2)
      expect(panelLogs).toHaveBeenCalledTimes(2)
      expect(page.feedback.message).toBe('桥接已重新连通。')
    } finally { vi.useRealTimers() }
  })
})

interface HostNode { parent: HostNode | null; children: HostNode[]; text: string }
const node = (): HostNode => ({ parent: null, children: [], text: '' })
const renderer = createRenderer<HostNode, HostNode>({
  createElement: node, createText: node, createComment: node,
  parentNode: element => element.parent,
  nextSibling: element => element.parent?.children[element.parent.children.indexOf(element) + 1] ?? null,
  insert(element, parent, before) {
    if (element.parent) element.parent.children.splice(element.parent.children.indexOf(element), 1)
    element.parent = parent
    const index = before ? parent.children.indexOf(before) : -1
    if (index < 0) parent.children.push(element)
    else parent.children.splice(index, 0, element)
  },
  remove(element) {
    if (element.parent) element.parent.children.splice(element.parent.children.indexOf(element), 1)
    element.parent = null
  },
  setText(element, text) { element.text = text },
  setElementText(element, text) { element.text = text; element.children = [] },
  patchProp() {},
})
const mounted: Array<ReturnType<typeof renderer.createApp>> = []
beforeEach(() => applyProfile({ ok: true, profile: { name: '合成显示名', subtitle: '', birthday: '', avatar: '' }, roleName: '合成人格文件' }))
afterEach(() => { for (const app of mounted.splice(0)) app.unmount(); vi.resetAllMocks(); vi.unstubAllGlobals() })
async function mount(component: Component) {
  const app = renderer.createApp({ ...component as object, render: () => null })
  app.provide(ssrContextKey, { modules: new Set() })
  mounted.push(app)
  app.mount(node())
  await nextTick()
  await new Promise(resolve => setImmediate(resolve))
  // These tests operate the real compiled SFC setup rather than duplicating its load function.
  return app._instance!.setupState as Record<string, any>
}

describe('delayed panel refresh preserves edits made while the request is in flight', () => {
  it('personality text survives a delayed refresh and its last saved baseline remains intact', async () => {
    vi.mocked(rolesContent).mockResolvedValueOnce({ content: '原人格卡' })
    const page = await mount(PersonaPage)
    const response = Promise.withResolvers<{ content: string }>()
    vi.mocked(rolesContent).mockReturnValueOnce(response.promise)
    const refreshing = page.load()
    page.text = '正在输入、还未保存的人格卡'
    response.resolve({ content: '较迟到达的服务端内容' })
    await refreshing
    expect(page.text).toBe('正在输入、还未保存的人格卡')
    expect(page.loadedText).toBe('原人格卡')
    expect(page.dirty).toBe(true)
  })

  it('personality edits made during saving remain unsaved and the baseline matches only the submitted body', async () => {
    vi.mocked(rolesContent).mockResolvedValueOnce({ content: '原人格卡' })
    const page = await mount(PersonaPage)
    const response = Promise.withResolvers<{ warnings: string[]; chars: number }>()
    vi.mocked(rolesUpdate).mockReturnValueOnce(response.promise)
    page.text = '本次提交正文'
    const saving = page.save()
    expect(rolesUpdate).toHaveBeenCalledWith('合成人格文件', '本次提交正文')
    page.text = '保存请求期间继续输入的新正文'
    response.resolve({ warnings: [], chars: 6 })
    await saving
    expect(page.text).toBe('保存请求期间继续输入的新正文')
    expect(page.loadedText).toBe('本次提交正文')
    expect(page.dirty).toBe(true)
    expect(page.savedNote).toBe('已保存 · 6 字')
  })

  it('numeric parameter draft survives a delayed refresh without changing the baseline', async () => {
    vi.mocked(panelParams).mockResolvedValueOnce({ params: { memory: { forgetHalfLifeDays: 90 } } })
    const page = await mount(ParamsPage)
    const response = Promise.withResolvers<{ params: { memory: { forgetHalfLifeDays: number } } }>()
    vi.mocked(panelParams).mockReturnValueOnce(response.promise)
    const refreshing = page.load()
    page.model.memory.forgetHalfLifeDays = '123'
    response.resolve({ params: { memory: { forgetHalfLifeDays: 45 } } })
    await refreshing
    expect(page.model.memory.forgetHalfLifeDays).toBe('123')
    expect(page.baseline.memory.forgetHalfLifeDays).toBe(90)
    expect(page.hasChanges).toBe(true)
  })

  it('feature switch changes survive a delayed refresh', async () => {
    vi.mocked(panelFeatures).mockResolvedValueOnce({ features: {} })
    const page = await mount(BridgeFeatures)
    const response = Promise.withResolvers<{ features: Record<string, boolean> }>()
    vi.mocked(panelFeatures).mockReturnValueOnce(response.promise)
    const key = Object.keys(page.model)[0]
    const previous = page.model[key]
    const refreshing = page.load()
    page.model[key] = !previous
    response.resolve({ features: { [key]: previous } })
    await refreshing
    expect(page.model[key]).toBe(!previous)
    expect(page.baseline[key]).toBe(previous)
    expect(page.dirtyCount).toBe(1)
  })

  it('changing the Douyin notification leaves existing conversation and tool settings alone', async () => {
    vi.stubGlobal('window', { confirm: () => true, setTimeout: (callback: () => void) => callback() })
    vi.mocked(panelFeatures).mockResolvedValueOnce({ features: { douyinImWatch: true, sharedSession: true, pc: false } })
    vi.mocked(panelFeaturesSave).mockResolvedValueOnce({ ok: true })
    const page = await mount(BridgeFeatures)
    await page.save()
    expect(panelFeaturesSave).not.toHaveBeenCalled()
    page.model.douyinImWatch = false
    await page.save()
    expect(panelFeaturesSave).toHaveBeenCalledExactlyOnceWith({ douyinImWatch: false })
    expect(page.dirtyCount).toBe(0)
  })

  it('whitelist edits and an unfinished target field survive a delayed refresh', async () => {
    vi.mocked(panelWhitelist).mockResolvedValueOnce({ ownerQQ: '810061', allow: { private: ['810062'], groups: [] } })
    const page = await mount(AccountsPage)
    const response = Promise.withResolvers<{ ownerQQ: string; allow: { private: string[]; groups: string[] } }>()
    vi.mocked(panelWhitelist).mockReturnValueOnce(response.promise)
    const refreshing = page.load()
    page.ownerInput = '810063'
    page.addPriv = '810064'
    response.resolve({ ownerQQ: '810065', allow: { private: ['810066'], groups: [] } })
    await refreshing
    expect(page.ownerInput).toBe('810063')
    expect(page.addPriv).toBe('810064')
    expect(page.access.allow.private).toEqual(['810062'])
    expect(page.dirty).toBe(true)
  })

  it('an older overlapping read cannot replace a newer completed read', async () => {
    let draft = 'old'
    const read = createDraftRead(() => draft)
    const delayed = Promise.withResolvers<string>()
    const first = read(() => delayed.promise, value => { draft = value })
    expect(await read(async () => 'latest', value => { draft = value })).toBe(true)
    delayed.resolve('stale')
    expect(await first).toBe(false)
    expect(draft).toBe('latest')
  })
})
