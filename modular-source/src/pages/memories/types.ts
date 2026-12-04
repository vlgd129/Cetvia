/**
 * 我的记忆页本地类型。
 * 结构照旧版 renderMemories()：/api/panel/memories 返回 { items, counts }，字段名不改。
 * 后端每行来自 meow-memory 的 SQLite：id / title / content / keywords / status / project /
 * importance / updated_at，再补一个 level（表名）。
 */

/** 8 个 level tab：key 与中文名照抄旧版 MEM_LEVELS（含「全部」） */
export const MEM_LEVELS: ReadonlyArray<readonly [string, string]> = [
  ['all', '全部'],
  ['fact', '事实'],
  ['lesson', '教训'],
  ['topic', '话题'],
  ['project', '项目'],
  ['rules', '规则'],
  ['user', '关于你'],
  ['soul', '她自己'],
]

export interface MemoryItem {
  /** 各表主键，可能是数字或字符串（旧版直接拼进 HTML，这里统一转字符串） */
  id: string
  level: string
  title: string
  content: string
  keywords: string
  project: string
  importance: number | null
  status: string
  /** 毫秒时间戳；0 表示后端没给 */
  updatedAt: number
}

export interface MemoriesData {
  items: MemoryItem[]
  counts: Record<string, number>
}

/** 首屏安全初始值：模板只拿这个形状的数据渲染 */
export function emptyMemories(): MemoriesData {
  return { items: [], counts: {} }
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

function num(v: unknown): number | null {
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** 把后端返回收紧为 MemoriesData：items 逐条补默认值，counts 只留有限数字 */
export function parseMemories(raw: unknown): MemoriesData {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const list = Array.isArray(o.items) ? o.items : []
  const items: MemoryItem[] = list.map((row) => {
    const r = row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
    return {
      id: str(r.id),
      level: str(r.level),
      title: str(r.title),
      content: str(r.content),
      keywords: str(r.keywords),
      project: str(r.project),
      importance: num(r.importance),
      status: str(r.status),
      updatedAt: Number(r.updated_at) || 0,
    }
  })
  const counts: Record<string, number> = {}
  const rawCounts = o.counts && typeof o.counts === 'object' ? (o.counts as Record<string, unknown>) : {}
  for (const key of Object.keys(rawCounts)) {
    const n = num(rawCounts[key])
    if (n !== null) counts[key] = n
  }
  return { items, counts }
}

/** 列表里的时间：旧版 `new Date(Number(m.updated_at) || Date.now())` + zh-CN 24 小时制 */
export function formatUpdatedAt(ts: number): string {
  return new Date(ts || Date.now()).toLocaleString('zh-CN', { hour12: false })
}
