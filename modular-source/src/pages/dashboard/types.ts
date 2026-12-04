export interface UsageTotals {
  tokens: number | null; input: number | null; output: number | null
  cacheMiss: number | null; cacheHit: number | null; cacheWrite: number | null
  cost: number | null; turns: number | null; steps: number | null
}
export interface UsageRow extends UsageTotals { at: number | null; key?: string; model?: string; turn?: number | null; step?: number | null }
export interface UsageSnapshot {
  ok: boolean; stale?: boolean; source?: 'local' | 'bridge'; updatedAt?: number; empty?: boolean
  currency?: 'CNY' | 'USD' | null; totals?: UsageTotals | null; estimated?: boolean; message?: string
  series?: { from: number; to: number; bucketMs: number; totals: UsageTotals; buckets: UsageRow[]; offChartTokens?: number | null } | null
  recent?: UsageRow[]
  conversations?: Array<UsageTotals & { key: string; models: string[] }>
}
export interface AccountBalance {
  ok: boolean; stale?: boolean; status?: 'ready' | 'signed-out' | 'unavailable'
  updatedAt?: number; message?: string
  wallets?: Array<{ currency: 'CNY' | 'USD'; balance: string }>
  bonusWallets?: Array<{ currency: 'CNY' | 'USD'; balance: string }>
}
export function formatTokens(value?: number | null) {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('zh-CN') : '—'
}
export function formatMoney(value?: number | null, currency?: string | null) {
  return typeof value === 'number' && Number.isFinite(value) && ['CNY','USD'].includes(currency ?? '')
    ? new Intl.NumberFormat('zh-CN', { style:'currency', currency:currency!, minimumFractionDigits:2, maximumFractionDigits:4 }).format(value) : '—'
}
export function formatWallet(value: string, currency: 'CNY' | 'USD') {
  const n = Number(value)
  if (!Number.isFinite(n)) return '—'
  const symbol = currency === 'CNY' ? '¥' : '$'
  if (n > 0 && n < 0.01) return '<'+symbol+'0.01'
  return formatMoney(n, currency)
}
