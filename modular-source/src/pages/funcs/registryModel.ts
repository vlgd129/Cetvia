import { cetvia } from '@/cetvia'

export type Mode = 'bundled' | 'external'
export type FieldValue = string | number | boolean
export interface Field {
  key: string
  label: string
  type: 'text' | 'password' | 'number' | 'boolean'
  default?: FieldValue
  required?: boolean
  secret?: boolean
}
export interface Action { name: string; label: string; description?: string; args: Record<string, string> }
export interface ModuleCard {
  id: string
  name: string
  description: string
  source: 'builtin' | 'user' | 'external'
  icon: string
  version: string
  apiVersion: number
  permissions: string[]
  authorized: boolean
  fingerprint: string
  status: 'ok' | 'unconfigured' | 'missing_deps' | 'error' | 'disabled'
  enabled?: boolean
  statusDetail?: string
  lastCall?: { ts: string; ok: boolean; ms: number }
  actions: Action[]
  config: Field[]
  ui?: string
}
export interface Registry { modules: ModuleCard[]; mode: Mode; externalError?: string }
export interface Detail { module: ModuleCard; values: Record<string, FieldValue>; secretConfigured: Record<string, boolean> }
export interface TrashModule { trashId: string; id: string; name: string; version: string; at: string; reason: 'uninstalled' | 'replaced'; restorable: boolean }
export interface Lifecycle { trash: TrashModule[] }
export interface ModuleInstallation { id: string; replaced: boolean; module: ModuleCard }
export type ModuleTemplate = 'text' | 'format' | 'lookup'
export interface LookupRow { key: string; value: string }
type ModuleCreationBase = { id: string; name: string; description: string }
export type ModuleCreation = ModuleCreationBase & (
  { template: 'text' | 'format'; text: string } |
  { template: 'lookup'; entries: Record<string, string> }
)

export function createModulePayload(input: ModuleCreationBase & { template: ModuleTemplate; text: string; rows: LookupRow[] }): ModuleCreation {
  const { id, template } = input
  const name = input.name.trim()
  const description = input.description.trim()
  if (!name || name.length > 100) throw Error('请输入 1 至 100 个字符的功能名称。')
  if (description.length > 800) throw Error('用途说明最多 800 个字符。')
  if (!/^[a-z][a-z0-9_-]{0,47}$/.test(id)) throw Error('模块 ID 需以小写字母开头，最多 48 个字符。')
  if (template === 'lookup') {
    if (!input.rows.length || input.rows.length > 32) throw Error('请填写 1 至 32 项查询内容。')
    const pairs = input.rows.map(row => [row.key.trim(), row.value.trim()] as const)
    if (pairs.some(([key, value]) => !key || !value || key.length > 100 || value.length > 800)) {
      throw Error('每项都要填写关键词和对应内容。')
    }
    if (new Set(pairs.map(([key]) => key)).size !== pairs.length) throw Error('查询表里的关键词不能重复。')
    return { id, name, description, template, entries: Object.fromEntries(pairs) }
  }
  if (!input.text.trim() || input.text.length > 8000) throw Error('请填写 1 至 8000 个字符的内容。')
  if (template === 'format' && !input.text.includes('{{text}}')) throw Error('请在模板中用 {{text}} 标明文字插入的位置。')
  return { id, name, description, template, text: input.text }
}
export interface ToolPurpose { id: string; title: string; description: string }

const builtinActionDescriptions: Record<string, string> = {
  'notes/read': '读取这台电脑上最近保存的便签内容。',
  'notes/save': '用输入的文字替换当前便签，并保存到这台电脑。',
  'screenshot/capture': '截取当前 Windows 桌面，保存为 PNG 图片并返回文件路径。',
}
export function localToolPurposes(module: ModuleCard): ToolPurpose[] {
  if (!module.actions.length && module.ui) {
    return [{ id: module.id, title: module.name, description: module.description || '插件作者尚未提供页面说明。' }]
  }
  return module.actions.map(action => {
    const builtin = module.source === 'builtin' ? builtinActionDescriptions[module.id + '/' + action.name] : undefined
    return { id: action.name, title: action.label || action.name,
      description: action.description || builtin || '插件作者尚未提供此工具的用途说明。' }
  })
}
export function modelEligible(module: ModuleCard) {
  return module.source === 'user' && module.permissions.length === 0 && !module.config.some(field => field.secret) && module.actions.length > 0
}
export const sources = { builtin: '内置', user: '我的', external: '外部' }
export const statuses = { ok: '正常', unconfigured: '没配', missing_deps: '缺组件', error: '报错', disabled: '已停用' }
export const permissions: Record<string, string> = {
  'fs:read': '读取文件', 'fs:write': '写入文件', 'fs:delete': '删除文件', 'proc:list': '读取进程列表',
  'proc:kill': '结束进程', 'net:public': '访问互联网', 'net:local': '访问本机服务', 'ui:open': '打开页面', 'ui:notify': '发送通知',
}
type ToolBridge = (operation: string, input?: Record<string, unknown>) => Promise<unknown>
const bridge = (cetvia as { tools?: ToolBridge } | undefined)?.tools
export const hasRegistry = typeof bridge === 'function'
export async function tool<T>(op: string, input?: Record<string, unknown>): Promise<T> {
  if (!bridge) throw Error('模块服务接口不可用。')
  return await bridge(op, input) as T
}
export const failure = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '').slice(0, 300)
export function configPayload(fields: Field[], draft: Record<string, FieldValue>, secrets: Record<string, boolean>) {
  const values: Record<string, FieldValue> = {}
  for (const field of fields) {
    const value = draft[field.key]
    if (value === '' || value === undefined) {
      if (field.required && !(field.secret && secrets[field.key])) throw Error('请填写' + field.label + '。')
      if (field.secret || field.type === 'number') continue
    }
    if (field.type === 'number') {
      if (!Number.isFinite(Number(value))) throw Error(field.label + '需要填写数字。')
      values[field.key] = Number(value)
    } else values[field.key] = value
  }
  return values
}
export function actionPayload(action: Action, fields: Record<string, string | boolean>) {
  const args: Record<string, unknown> = {}
  for (const [key, kind] of Object.entries(action.args)) {
    const value = fields[key] ?? ''
    if (kind === 'boolean') args[key] = value === true
    else if (kind === 'string') args[key] = String(value)
    else if (kind === 'integer' || kind === 'number') {
      if (!String(value).trim() || !Number.isFinite(Number(value)) || (kind === 'integer' && !Number.isSafeInteger(Number(value)))) throw Error(key + ' 的数值无效。')
      args[key] = Number(value)
    } else {
      try {
        const parsed = JSON.parse(String(value))
        if (kind === 'array' ? !Array.isArray(parsed) : !parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw Error()
        args[key] = parsed
      } catch { throw Error(key + (kind === 'array' ? ' 需要 JSON 数组。' : ' 需要 JSON 对象。')) }
    }
  }
  return args
}
export function frameDocument(html: string) {
  const csp = "default-src 'none'; base-uri 'none'; form-action 'none'; connect-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; frame-src 'none'"
  return '<!doctype html><meta http-equiv="Content-Security-Policy" content="' + csp + '">' + html
}

export function localStarMapPage(card: ModuleCard, value: unknown): string | undefined {
  if (card.id !== 'starmap' || card.source !== 'builtin' || !card.permissions.includes('net:local') || !card.authorized ||
      !value || typeof value !== 'object' || !('url' in value) || typeof value.url !== 'string') return
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/starmap\/galaxy$/.test(value.url)) return
  try { return new URL(value.url).href } catch { return }
}

