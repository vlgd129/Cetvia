/**
 * 日记页本地类型。
 * 结构照旧版 renderDiary()：/api/panel/diary 返回 { items:[{ who, exists, text, mtime }] }。
 * 来源名称与顺序由后端决定。
 */

export interface DiarySource {
  who: string
  exists: boolean
  text: string
  /** 文件修改时间（毫秒）；0 表示文件不存在或后端没给 */
  mtime: number
}

/** 首屏安全初始值：空数组，模板先走空态 */
export function emptyDiary(): DiarySource[] {
  return []
}

/** 把后端返回收紧为 DiarySource[]：缺字段一律补默认值，不信任形状 */
export function parseDiary(raw: unknown): DiarySource[] {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const list = Array.isArray(o.items) ? o.items : []
  return list.map((row) => {
    const r = row && typeof row === 'object' ? (row as Record<string, unknown>) : {}
    return {
      who: typeof r.who === 'string' ? r.who : '未知',
      exists: r.exists === true,
      text: typeof r.text === 'string' ? r.text : '',
      mtime: Number(r.mtime) || 0,
    }
  })
}

/**
 * 行数：按真实换行分隔（`\n`，先去掉 `\r`）。
 * 注意旧版写的是 `text.split('\\n')`（源码里是字面反斜杠+n），实际永远得到 1 行 —— 这里修掉。
 */
export function countLines(text: string): number {
  const t = String(text || '').replace(/\r/g, '')
  if (!t) return 0
  return t.split('\n').length
}

/** 文件修改时间：与旧版一样用 zh-CN 本地时间（这里统一 24 小时制） */
export function formatMtime(mtime: number): string {
  if (!mtime) return ''
  return new Date(mtime).toLocaleString('zh-CN', { hour12: false })
}
