/**
 * 信页本地类型。
 * 结构照旧版 renderLetters()：/api/panel/letters 返回 { threads:[...] }，
 * 每个 thread：id / title / status / at / letter / replies（/ fromQueue）。
 * - letter 可能为 null：那封「回信」没配上任何来信，后端单独列出来；
 * - replies 里的 name 是回信文件名，text 是正文；
 * - fromQueue=true 表示这条来自「信-待处理.md」里她的请求，letter.name 固定是那个文件。
 */

export interface LetterFile {
  name: string
  text: string
  mtime: number
}

export interface LetterReply {
  name: string
  text: string
  mtime: number
}

export interface LetterThread {
  id: string
  title: string
  status: string
  /** 毫秒时间戳（来信与最新回信中较晚的那个） */
  at: number
  letter: LetterFile | null
  replies: LetterReply[]
  fromQueue: boolean
}

/** 首屏安全初始值：空数组，模板先走空态 */
export function emptyLetters(): LetterThread[] {
  return []
}

function str(v: unknown): string {
  return typeof v === 'string' ? v : v == null ? '' : String(v)
}

function parseFile(v: unknown): LetterFile | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  return { name: str(o.name), text: str(o.text), mtime: Number(o.mtime) || 0 }
}

function parseFileList(v: unknown): LetterReply[] {
  if (!Array.isArray(v)) return []
  return v.map((row) => {
    const o = row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
    return { name: str(o.name), text: str(o.text), mtime: Number(o.mtime) || 0 }
  })
}

/** 把后端返回收紧为 LetterThread[]：letter 允许 null，replies 一律数组 */
export function parseLetters(raw: unknown): LetterThread[] {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const list = Array.isArray(o.threads) ? o.threads : []
  return list.map((row, i) => {
    const t = row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
    const title = str(t.title)
    return {
      id: str(t.id) || 'thread-' + i,
      title,
      status: str(t.status),
      at: Number(t.at) || 0,
      letter: parseFile(t.letter),
      replies: parseFileList(t.replies),
      fromQueue: t.fromQueue === true,
    }
  })
}

/** 卡片头的时间：旧版 `new Date(t.at).toLocaleString('zh-CN')`（这里统一 24 小时制） */
export function formatAt(at: number): string {
  if (!at) return ''
  const d = new Date(at)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleString('zh-CN', { hour12: false })
}
