import { shallowRef } from 'vue'
import type { CetviaSearchHit } from '@/cetvia'

export type ResultKind = 'page' | 'setting' | 'chat' | 'star'
export type SearchResult = CetviaSearchHit & { kind: ResultKind }
export const pendingChatResult = shallowRef<string>()
export const modelChatSearch = shallowRef<(query: string) => CetviaSearchHit[]>()

const settings = [
  ['wallpaper-title', '全局壁纸', '图片、视频与 Wallpaper Engine 创意工坊壁纸'],
  ['glass-title', '界面底板', '透明、毛玻璃、色调、不透明度与模糊强度'],
  ['appearance-interface-motion', '界面动效', '开关界面动画与过渡效果'],
  ['appearance-fullscreen-quiet', '全屏时自动安静', '游戏、全屏应用、暂停动态壁纸和星图、免打扰'],
  ['ocean-title', '实时海洋', '时刻、波浪强度、流动速度与日光强度'],
  ['appearance-auto-time', '跟随真实时间', '实时海洋跟随系统时钟'],
  ['appearance-power-save', '省电模式', '降低实时海洋分辨率与帧率'],
  ['appearance-cycle', '自动昼夜循环', '实时海洋自动变换昼夜'],
] as const

const pageKeywords: Record<string, string> = {
  '/funcs': '能力 安装 卸载 工具 模块',
  '/maint': 'DSH通道 DSH 通道 配对 重连 自检 自动修复 伙伴备份',
  '/personalization': '个性化 伙伴头像 裁剪 昵称',
  '/persona': '本机人格卡 角色 设定',
  '/local-memory': '本机记忆 记住',
}

export function searchNavigation(pages: { path: string; meta: { title?: unknown; desc?: unknown } }[],
  query: string, customWallpaper: boolean, supportsQuiet: boolean): SearchResult[] {
  const term = query.trim().toLowerCase()
  const pagesFound = pages.flatMap(({ path, meta }) => {
    if (typeof meta.title !== 'string' || ['/', '/setup', '/login'].includes(path) || path.startsWith('/starmap/')) return []
    const detail = typeof meta.desc === 'string' ? meta.desc : ''
    const keywords = [meta.title, detail, pageKeywords[path] || ''].join(' ').toLowerCase()
    if (term ? !keywords.includes(term) : !['/chat', '/starmap', '/funcs', '/maint'].includes(path)) return []
    return [{ kind: 'page' as const, key: path, title: meta.title, detail }]
  }).sort((a, b) => Number(b.title.toLowerCase().includes(term)) - Number(a.title.toLowerCase().includes(term)))
  const availableSettings = settings.filter(([id], index) => (index < 4 || !customWallpaper) &&
    (id !== 'appearance-fullscreen-quiet' || supportsQuiet))
  const matches = term ? availableSettings.filter(([, title, detail]) =>
    ('外观设置 ' + title + ' ' + detail).toLowerCase().includes(term)) : availableSettings.slice(0, 2)
  return [...pagesFound.slice(0, 8), ...matches.map(([key, title, detail]) => ({ kind: 'setting' as const, key, title, detail }))]
}

export function findModelMessages(rows: { id: string; role: string; content: string }[], partner: string, query: string): CetviaSearchHit[] {
  const lower = query.trim().toLowerCase()
  if (!lower) return []
  const hits: CetviaSearchHit[] = []
  for (let i = rows.length - 1; i >= 0 && hits.length < 8; i--) {
    const row = rows[i]
    const text = row.content.replace(/\s+/gu, ' ').trim()
    const index = text.toLowerCase().indexOf(lower)
    if (index < 0) continue
    const start = Math.max(0, index - 25)
    const end = start + Math.max(100, lower.length + 36)
    hits.push({ key: row.id, title: row.role === 'user' ? '我' : partner,
      detail: (start ? '…' : '') + text.slice(start, end) + (text.length > end ? '…' : '') })
  }
  return hits
}
