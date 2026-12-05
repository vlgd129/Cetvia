import { createRenderer, markRaw, nextTick } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import FuncsPage from '../src/pages/funcs/FuncsPage.vue'
import ModuleRegistry from '../src/pages/funcs/ModuleRegistry.vue'
import ModuleAbilities from '../src/pages/funcs/ModuleAbilities.vue'
import { actionPayload, configPayload, createModulePayload, frameDocument, localStarMapPage, localToolPurposes, type ModuleCard, type TrashModule } from '../src/pages/funcs/registryModel'
import { bridgeToolDescriptions } from '../src/pages/funcs/bridgeToolDescriptions'

const { bridge, credentials } = vi.hoisted(() => ({
  bridge: vi.fn(), credentials: { origin: 'http://127.0.0.1:3100', token: 'test-token' },
}))
vi.mock('@/cetvia', () => ({ cetvia: { tools: bridge } }))
vi.mock('@/api/client', () => ({ apiClient: { baseUrl: credentials.origin, token: credentials.token } }))
vi.mock('@/stores/auth', () => ({ useAuthStore: () => ({ loggedIn: true }) }))

class Element extends EventTarget {
  children: Element[] = []
  parent: Element | null = null
  props: Record<string, any> = {}
  contentWindow = markRaw({ postMessage: vi.fn() })
  value = ''
  selected = false
  multiple = false
  constructor(public tagName: string, public text = '') { super(); markRaw(this) }
  get options() { return this.children.filter(el => el.tagName === 'OPTION') }
  get textContent(): string { return this.text + this.children.map(el => el.textContent).join('') }
  findNamed(name: string): Element | undefined {
    if (this.props.name === name) return this
    for (const child of this.children) {
      const match = child.findNamed(name)
      if (match) return match
    }
  }
  find(tag: string, text = ''): Element | undefined {
    if (this.tagName === tag && this.textContent.includes(text)) return this
    for (const child of this.children) {
      const match = child.find(tag, text)
      if (match) return match
    }
  }
}
function remove(node: Element) {
  if (node.parent) node.parent.children.splice(node.parent.children.indexOf(node), 1)
  node.parent = null
}
function insert(node: Element, parent: Element, anchor: Element | null = null) {
  remove(node)
  parent.children.splice(anchor ? parent.children.indexOf(anchor) : parent.children.length, 0, node)
  node.parent = parent
}
const renderer = createRenderer<Element, Element>({
  insert, remove,
  patchProp(node, key, _old, value) { node.props[key] = value; if (key === 'value') node.value = value },
  createElement: tag => new Element(tag.toUpperCase()),
  createText: text => new Element('#text', text),
  createComment: () => new Element('#comment'),
  parentNode: node => node.parent,
  nextSibling: node => node.parent?.children[node.parent.children.indexOf(node) + 1] ?? null,
  setText(node, text) { node.text = text },
  setElementText(node, text) { node.children = []; node.text = text },
  insertStaticContent(html, parent, anchor) {
    const el = new Element('#static', html)
    insert(el, parent, anchor)
    return [el, el]
  },
})
async function settle() { await new Promise(resolve => setImmediate(resolve)); await nextTick() }
let root: Element
let app: ReturnType<typeof renderer.createApp> | undefined
let events: EventTarget
let notes: ModuleCard
let registered: ModuleCard[]
let offline: boolean
let approve: boolean
async function mount(page: 'abilities' | 'functions' | 'tools' = 'tools') {
  if (page === 'abilities') app = renderer.createApp(ModuleAbilities, { bridgeConnected: true })
  else app = renderer.createApp(page === 'functions' ? FuncsPage : ModuleRegistry)
  root = new Element('ROOT')
  app.mount(root)
  await settle()
}
async function click(label: string) {
  const button = root.find('BUTTON', label)
  expect(button, label).toBeDefined()
  expect(button!.props.disabled, label).toBeFalsy()
  button!.props.onClick(new Event('click'))
  await settle()
}
async function message(source: unknown, action: string, origin = 'null') {
  const data = { type: 'cetvia:module-action', requestId: 'request-1', action, args: { text: '晚上好' } }
  const event = Object.assign(new Event('message'), { source, data, origin })
  events.dispatchEvent(event)
  await settle()
}
beforeEach(() => {
  events = Object.assign(new EventTarget(), { location: { hash: '#/funcs' } })
  vi.stubGlobal('window', events)
  vi.stubGlobal('document', { activeElement: null })
  offline = false
  approve = false
  notes = { id: 'notes', name: '便签', source: 'builtin', description: '保存笔记', icon: '✎', version: '1', apiVersion: 1,
    permissions: ['fs:write'], authorized: true, fingerprint: 'v1', status: 'ok', actions: [
      { name: 'write', label: '保存便签', args: { text: 'string' } },
    ], config: [{ key: 'token', type: 'password', label: '密钥', secret: true, required: true }], ui: 'page.html' }
  registered = [notes]
  bridge.mockReset().mockImplementation(async (operation, input) => {
    if (operation === 'abilityRegistry') return { apiVersion: 1, modules: [], blocked24h: 0 }
    if (operation === 'lifecycle') return { trash: [] }
    if (operation === 'settings') return { toolsMode: 'external', externalGateway: 'http://127.0.0.1:3342' }
    if (operation === 'registry' && offline) throw Error("Error invoking remote method 'cetvia:tools': Error: 服务不在线")
    if (['registry', 'rescan', 'start'].includes(operation)) return { modules: structuredClone(registered), mode: 'external', externalError: '外部模块源超时' }
    if (operation === 'detail') return { module: structuredClone(notes), values: {}, secretConfigured: { token: true } }
    if (operation === 'page') return '<main>便签</main>'
    if (operation === 'grant' || operation === 'revoke') { if (approve) notes.authorized = operation === 'grant'; return approve }
    if (operation === 'invoke') return { written: input.args.text }
    if (operation === 'config' || operation === 'leave') return true
    throw Error('Unexpected operation ' + operation)
  })
})

describe('能力模块', () => {
  it('创建功能失败后保留填写内容，重试后安装并打开详情', async () => {
    const action = { name: 'run', label: '返回常用内容', args: {} }
    const custom: ModuleCard = { ...notes, id: 'custom-test', source: 'user', name: '日报说明',
      description: '日报的提交时间', authorized: true, permissions: [], actions: [action], config: [], ui: undefined }
    const existing = bridge.getMockImplementation()!
    let failed = false
    bridge.mockImplementation(async (operation, input) => {
      if (operation === 'create') {
        if (!failed) {
          failed = true
          throw Error('模块 ID 已存在')
        }
        registered.push({ ...custom, id: input.id })
        return { id: input.id, module: registered.at(-1), replaced: false }
      }
      if (operation === 'detail' && input.id !== notes.id) {
        return { module: registered.find(item => item.id === input.id), values: {}, secretConfigured: {} }
      }
      return existing(operation, input)
    })
    await mount('abilities')
    await click('创建功能')
    expect(root.find('H3', '创建自定义功能')).toBeDefined()
    for (const [name, value] of [['name', '日报说明'], ['description', '日报的提交时间'], ['text', '每天下午五点前提交。']]) {
      const field = root.findNamed(name)!
      field.value = value
      field.dispatchEvent(new Event('input'))
    }
    const form = root.find('FORM', '创建自定义功能')!
    form.props.onSubmit(new Event('submit'))
    await settle()
    expect(root.textContent).toContain('模块 ID 已存在')
    expect(root.findNamed('text')!.value).toBe('每天下午五点前提交。')
    form.props.onSubmit(new Event('submit'))
    await settle()
    expect(bridge).toHaveBeenCalledWith('create', { id: expect.stringMatching(/^custom-[a-f0-9]{8}$/),
      name: '日报说明', description: '日报的提交时间', template: 'text', text: '每天下午五点前提交。' })
    expect(root.textContent).toContain('已创建并安装「日报说明」。伙伴可在聊天中调用。')
    expect(root.find('H2', '日报说明')).toBeDefined()
    expect(root.find('BUTTON', '执行动作')).toBeDefined()
  })

  it('验证模板占位符和查表项，并仅提交所选模板需要的字段', () => {
    const draft = { id: 'custom-weekly', name: ' 周报 ', description: '', rows: [], text: '整理每周成果' }
    expect(() => createModulePayload({ ...draft, template: 'format' })).toThrow('{{text}}')
    expect(createModulePayload({ ...draft, template: 'format', text: '进展：{{text}}' })).toEqual({
      id: 'custom-weekly', name: '周报', description: '', template: 'format', text: '进展：{{text}}',
    })
    const row = { key: ' 截止日期 ', value: ' 周五 ' }
    expect(() => createModulePayload({ ...draft, template: 'lookup', rows: [row, { ...row, key: '截止日期' }] })).toThrow('重复')
    expect(createModulePayload({ ...draft, template: 'lookup', rows: [row] })).toEqual({
      id: 'custom-weekly', name: '周报', description: '', template: 'lookup', entries: { 截止日期: '周五' },
    })
  })

  it('功能页保留两个模块入口，并在顶栏重新读取时刷新当前视图', async () => {
    await mount('functions')
    expect(root.find('BUTTON', '桥接开关')).toBeUndefined()
    expect(root.find('BUTTON', '能力模块')?.props['aria-pressed']).toBe(true)
    expect(root.find('BUTTON', '创建功能')).toBeDefined()
    expect(root.find('BUTTON', '导入功能')).toBeDefined()
    bridge.mockClear()
    events.dispatchEvent(new CustomEvent('cetvia:panel-refresh', { detail: '/funcs' }))
    await settle()
    expect(bridge).toHaveBeenCalledWith('abilityRegistry', credentials)
    expect(bridge).toHaveBeenCalledWith('registry', undefined)
    await click('功能模块')
    expect(root.find('BUTTON', '功能模块')?.props['aria-pressed']).toBe(true)
    expect(root.find('BUTTON', '导入功能')).toBeUndefined()
    bridge.mockClear()
    events.dispatchEvent(new CustomEvent('cetvia:panel-refresh', { detail: '/funcs' }))
    await settle()
    expect(bridge).toHaveBeenCalledWith('registry', undefined)
    expect(bridge.mock.calls.some(([operation]) => operation === 'abilityRegistry')).toBe(false)
  })

  it('安装并打开插件详情，停用保留卡片，卸载到回收站后恢复', async () => {
    const user: ModuleCard = { ...notes, id: 'counter', name: '倒数', source: 'user', authorized: false, enabled: true }
    let trash: TrashModule[] = []
    const existing = bridge.getMockImplementation()!
    bridge.mockImplementation(async (operation, input) => {
      if (operation === 'lifecycle') return { trash }
      if (operation === 'install') {
        if (input.source === 'file') return false
        registered.push(user)
        return { id: user.id, module: user, replaced: false }
      }
      if (operation === 'detail' && input.id === user.id) return { module: structuredClone(user), values: {}, secretConfigured: {} }
      if (operation === 'enable') { user.enabled = input.enabled; user.status = user.enabled ? 'ok' : 'disabled'; return true }
      if (operation === 'uninstall') {
        registered = registered.filter(item => item.id !== input.id)
        trash = [{ trashId: 'trash-1', id: user.id, name: user.name, version: user.version, at: '',
          reason: 'uninstalled', restorable: true }]
        return true
      }
      if (operation === 'restore') { registered.push(user); trash = []; return true }
      return existing(operation, input)
    })
    await mount('abilities')
    await click('导入功能')
    await click('安装模块')
    expect(bridge).toHaveBeenCalledWith('install', { source: 'file' })
    expect(root.textContent).not.toContain('已安装「倒数」')
    await click('导入功能')
    await click('从文件夹安装')
    expect(root.textContent).toContain('已安装「倒数」')
    expect(root.textContent).toContain('请在详情中授权')
    expect(root.textContent).toContain('此插件的动作可由你在功能页调用。')
    await click('停用')
    expect(root.textContent).toContain('调用这个模块时会收到已停用提示')
    await click('返回模块列表')
    expect(root.find('BUTTON', '倒数')?.props['data-state']).toBe('disabled')
    await click('倒数')
    await click('启用')
    expect(bridge).toHaveBeenCalledWith('enable', { id: 'counter', fingerprint: 'v1', enabled: true })
    await click('卸载')
    expect(bridge.mock.calls.some(call => call[0] === 'uninstall')).toBe(false)
    await click('继续卸载')
    expect(bridge).toHaveBeenCalledWith('uninstall', { id: 'counter', fingerprint: 'v1', purgeConfig: false })
    expect(root.textContent).toContain('插件回收站 · 1')
    await click('恢复')
    expect(bridge).toHaveBeenCalledWith('restore', { trashId: 'trash-1' })
    expect(root.textContent).toContain('已恢复「倒数」')
  })

  it('桥接能力根据接口状态显示开关、已卸载和被拦截的记录', async () => {
    const entry = { at: '2026-12-03T12:00:00Z', tool: 'dy_view', moduleId: 'douyin', message: '这个能力现在是关闭的' }
    const douyin = { id: 'douyin', name: '刷抖音', tools: ['dy_view', 'dy_search', 'dy_next', 'future_video_tool'], risk: 'high', installed: true, enabled: true, blocked24h: 2, lastError: entry }
    bridge.mockImplementation(async (operation, input) => {
      if (operation === 'abilityRegistry') return { apiVersion: 1, modules: [{ ...douyin }], blocked24h: 2 }
      if (operation === 'abilityAudit') return { entries: [entry] }
      if (operation === 'abilityUpdate' && input.id === douyin.id) {
        if (typeof input.enabled === 'boolean') douyin.enabled = input.enabled
        if (typeof input.installed === 'boolean') douyin.enabled = douyin.installed = input.installed
        return { module: { ...douyin } }
      }
      return { modules: [], mode: 'bundled', trash: [] }
    })
    await mount('abilities')
    expect(bridge).toHaveBeenCalledWith('abilityRegistry', credentials)
    const disclosure = root.find('SUMMARY', '查看工具')?.parent
    expect(disclosure?.tagName).toBe('DETAILS')
    expect(disclosure?.find('STRONG', bridgeToolDescriptions.dy_view.title)).toBeDefined()
    expect(disclosure?.find('P', bridgeToolDescriptions.dy_view.description)).toBeDefined()
    expect(disclosure?.find('CODE', 'dy_view')).toBeDefined()
    expect(disclosure?.find('STRONG', '搜索抖音视频')).toBeDefined()
    expect(disclosure?.find('STRONG', '看下一条抖音')).toBeDefined()
    expect(disclosure?.find('LI', 'future_video_tool')?.textContent).toContain('尚未提供此工具的中文说明')
    expect(root.textContent).toContain('近 24 小时拦截 2 次')
    expect(root.find('P', '最近拦截')?.textContent).toContain('dy_view')
    await click('关闭')
    expect(bridge).toHaveBeenCalledWith('abilityUpdate', { ...credentials, id: 'douyin', enabled: false })
    expect(root.textContent).toContain('关闭后，调用此能力会收到已关闭提示。')
    await click('卸载')
    await click('确认卸载')
    expect(root.textContent).toContain('已卸载的桥接能力 · 1')
    expect(root.find('SUMMARY', '已卸载的桥接能力')?.parent?.find('P', bridgeToolDescriptions.dy_view.description)).toBeDefined()
    await click('重新安装')
    expect(bridge).toHaveBeenCalledWith('abilityUpdate', { ...credentials, id: 'douyin', installed: true })
    expect(root.textContent).toContain('已开启')
    await click('拦截记录')
    expect(bridge).toHaveBeenCalledWith('abilityAudit', credentials)
    expect(root.textContent).toContain('这个能力现在是关闭的')
  })
})
afterEach(() => { app?.unmount(); app = undefined; vi.unstubAllGlobals() })

describe('功能模块', () => {
  it('展开工具用途时显示内置说明，并保留插件作者的动作文字', async () => {
    notes.actions = [{ name: 'read', label: '读取便签', args: {} }, { name: 'save', label: '保存便签', args: { text: 'string' } }]
    await mount()
    await click('便签')
    const details = root.find('SUMMARY', '查看工具')?.parent
    expect(details?.find('LI', '保存便签')?.textContent).toContain('替换当前便签')
    expect(details?.find('LI', '读取便签')?.textContent).toContain('最近保存的便签内容')
    expect(bridge.mock.calls.some(([operation]) => operation === 'invoke')).toBe(false)
    const custom = { ...notes, source: 'user' as const, actions: [
      { name: 'save', label: '存为草稿', description: '保存草稿，供本插件下次继续编辑。', args: {} },
      { name: 'read', label: '加载', args: {} },
    ] }
    expect(localToolPurposes(custom)).toEqual([
      { id: 'save', title: '存为草稿', description: custom.actions[0].description },
      { id: 'read', title: '加载', description: '插件作者尚未提供此工具的用途说明。' },
    ])
    const starmap = { ...notes, id: 'starmap', name: '记忆星图', description: '在星空中查看本机记忆。', actions: [] }
    expect(localToolPurposes(starmap)).toEqual([{ id: 'starmap', title: '记忆星图', description: starmap.description }])
  })
  it('可从离线重新连接，按名称和 ID 搜索，扫描后显示新卡片并移除旧卡片', async () => {
    offline = true
    await mount()
    expect(root.textContent).toContain('能力服务未启动')
    expect(root.textContent).toContain('服务不在线')
    expect(root.textContent).not.toContain('remote method')
    await click('重新连接')
    expect(root.textContent).toContain('外部模块源超时')
    expect(root.find('BUTTON', '便签')).toBeDefined()
    const search = root.find('INPUT')!
    for (const [value, found] of [['不匹配', false], ['NOTES', true], ['便签', true]] as const) {
      search.value = value
      search.dispatchEvent(new Event('input'))
      await settle()
      expect(!!root.find('BUTTON', '便签')).toBe(found)
    }
    search.value = ''
    search.dispatchEvent(new Event('input'))
    registered = [{ ...notes, id: 'fresh', name: '新模块', apiVersion: 99, source: 'user' }]
    await click('重新扫描')
    expect(root.find('BUTTON', '便签')).toBeUndefined()
    expect(root.find('BUTTON', '新模块')?.textContent).toContain('待更新')
    expect(root.textContent).toContain('扫描完成，共 1 个模块')
  })
  it('只展示当前沙箱声明的动作，用户确认后调用，退出详情后销毁监听', async () => {
    await mount()
    await click('便签')
    const iframe = root.find('IFRAME')!
    expect(iframe.props.name).toBe('cetvia-module-page')
    expect(iframe.props.sandbox).toBe('allow-scripts')
    expect(iframe.props.srcdoc).toContain("frame-src 'none'")
    const source = iframe.contentWindow
    await message({}, 'write')
    await message(source, 'write', 'https://example.test')
    expect(root.find('BUTTON', '确认执行')).toBeUndefined()
    await message(source, 'unlisted')
    expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ok: false }), '*')
    await message(source, 'write')
    expect(root.textContent).toContain('晚上好')
    await click('取消')
    expect(bridge.mock.calls.filter(call => call[0] === 'invoke')).toHaveLength(0)
    await message(source, 'write')
    await click('确认执行')
    const handle = bridge.mock.calls.find(call => call[0] === 'detail')![1]
    expect(handle.view).toEqual(expect.any(String))
    expect(bridge).toHaveBeenCalledWith('invoke', { ...handle, action: 'write', args: { text: '晚上好' } })
    expect(source.postMessage).toHaveBeenCalledWith(expect.objectContaining({ ok: true, data: { written: '晚上好' } }), '*')
    await click('返回模块列表')
    expect(bridge).toHaveBeenCalledWith('leave', handle)
    await message(source, 'write')
    expect(root.find('BUTTON', '确认执行')).toBeUndefined()
    expect(bridge.mock.calls.filter(call => call[0] === 'invoke')).toHaveLength(1)
  })
  it('配置保留已存密钥，原生确认框取消保持授权，撤销后卸载模块页面', async () => {
    await mount()
    await click('便签')
    const form = root.find('FORM', '模块设置')!
    form.props.onSubmit(new Event('submit'))
    await settle()
    expect(bridge).toHaveBeenCalledWith('config', { id: 'notes', fingerprint: 'v1', view: expect.any(String), values: {} })
    await click('撤销授权')
    expect(root.find('IFRAME')).toBeDefined()
    approve = true
    await click('撤销授权')
    expect(root.find('IFRAME')).toBeUndefined()
    expect(root.textContent).toContain('尚未授权')
    await click('授权')
    expect(root.find('IFRAME')).toBeDefined()
  })
  it('表单按字段类型传递值，只有声明本地访问的内置星图可嵌入本机星图', () => {
    const action = { name: 'typed', label: '', args: { a: 'array', b: 'boolean', c: 'integer' } }
    expect(actionPayload(action, { a: '[1]', b: true, c: '2' })).toEqual({ a: [1], b: true, c: 2 })
    expect(() => actionPayload(action, { a: '{}', b: true, c: '2' })).toThrow('JSON 数组')
    expect(() => configPayload(notes.config, {}, {})).toThrow('请填写密钥')
    const star = { ...notes, id: 'starmap', permissions: ['net:local'] }
    const local = { url: 'http://127.0.0.1:3336/starmap/galaxy' }
    expect(localStarMapPage(star, local)).toBe(local.url)
    expect(localStarMapPage({ ...star, source: 'user' }, local)).toBeUndefined()
    expect(localStarMapPage(star, { url: local.url + '?x=y' })).toBeUndefined()
    expect(frameDocument('<main>')).toContain("frame-src 'none'")
  })
})
