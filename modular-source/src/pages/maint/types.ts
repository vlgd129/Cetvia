/**
 * 维护页数据形态（照旧版 renderMaint() 用到的字段，字段名不变）。
 *
 * GET /api/panel/health 返回：
 *   { ok, health: {...} | null, logMB, backups: [{name,mb,at}], starmap: {...}, now }
 * health 来自 state/memory-health.json：
 *   { at, total, archived, counts:{soul,user,project,fact,lesson,topic,rules},
 *     starmap:{memories,episodes,entities}, persona, memoryFile, pending, ledger, ledgerOut, line }
 *
 * 解析器一律返回**完整形状**：模板可以无条件读深层字段，数据没到也不会抛错（首屏安全）。
 */

export interface HealthCounts {
  soul: number
  user: number
  project: number
  fact: number
  lesson: number
  topic: number
  rules: number
}

export interface HealthStarmap {
  memories: number
  episodes: number
  entities: number
}

/** memory-health.json 的体检记录；没有文件时后端给 health: null */
export interface HealthLedger {
  at: string
  total: number
  archived: number
  counts: HealthCounts
  starmap: HealthStarmap
  persona: number
  memoryFile: number
  pending: number
  /** 体检与归档对账结果，近期桥接额外返回 UNKNOWN。 */
  ledger: string
  ledgerOut: string
  line: string
  warnings: string[]
}

export interface BackupItem {
  name: string
  mb: number
  at: number
}

/** 星图表的计数（后端直查 starmap.db） */
export interface StarmapCounts {
  memories: number
  messages: number
  entities: number
  episodes: number
}

export interface HealthPayload {
  health: HealthLedger | null
  /** bridge.log 体积（MB）；读不到时 null → 页面显示 — */
  logMB: number | null
  backups: BackupItem[]
  starmap: StarmapCounts
}

/** 首屏空形状：所有深层字段都已就位 */
export function emptyHealthPayload(): HealthPayload {
  return {
    health: null,
    logMB: null,
    backups: [],
    starmap: { memories: 0, messages: 0, entities: 0, episodes: 0 },
  }
}

function num(v: unknown, fallback = 0): number {
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}

function str(v: unknown, fallback = ''): string {
  return typeof v === 'string' ? v : v == null ? fallback : String(v)
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

function parseLedger(raw: unknown): HealthLedger | null {
  const h = record(raw)
  if (!Object.keys(h).length) return null
  const counts = record(h.counts)
  const starmap = record(h.starmap)
  return {
    at: str(h.at),
    total: num(h.total),
    archived: num(h.archived),
    counts: {
      soul: num(counts.soul),
      user: num(counts.user),
      project: num(counts.project),
      fact: num(counts.fact),
      lesson: num(counts.lesson),
      topic: num(counts.topic),
      rules: num(counts.rules),
    },
    starmap: {
      memories: num(starmap.memories),
      episodes: num(starmap.episodes),
      entities: num(starmap.entities),
    },
    persona: num(h.persona),
    memoryFile: num(h.memoryFile),
    pending: num(h.pending),
    ledger: str(h.ledger, '—'),
    ledgerOut: str(h.ledgerOut),
    line: str(h.line),
    warnings: Array.isArray(h.warnings) ? h.warnings.filter((value): value is string => typeof value === 'string' && Boolean(value.trim())) : [],
  }
}

function parseBackups(raw: unknown): BackupItem[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((b) => {
      const o = record(b)
      if (!Object.keys(o).length) return null
      return { name: str(o.name, '(未命名)'), mb: num(o.mb), at: num(o.at) }
    })
    .filter((b): b is BackupItem => b !== null)
}

/** 宽容解析：怪形状/字段缺失都回落成完整结构 */
export function parseHealthPayload(raw: unknown): HealthPayload {
  const o = record(raw)
  const sm = record(o.starmap)
  return {
    health: parseLedger(o.health),
    logMB: o.logMB == null ? null : num(o.logMB, 0),
    backups: parseBackups(o.backups),
    starmap: {
      memories: num(sm.memories),
      messages: num(sm.messages),
      entities: num(sm.entities),
      episodes: num(sm.episodes),
    },
  }
}

/** 日志端点：{tail}；没有内容时给 '(空)'（与旧版一致） */
export function parseLogTail(raw: unknown): string {
  const tail = record(raw).tail
  if (typeof tail !== 'string') return '(空)'
  return tail || '(空)'
}

/** 「最近一次 N 小时前」：老代码是按整小时四舍五入的 */
export function hoursAgo(atMs: number, nowMs: number = Date.now()): number | null {
  if (!Number.isFinite(atMs) || atMs <= 0) return null
  return Math.round((nowMs - atMs) / 3_600_000)
}
