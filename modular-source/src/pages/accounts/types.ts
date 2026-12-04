/**
 * 账号与白名单页本地类型。
 * 结构照旧版 renderAccounts()：/api/whitelist 的 allow/deny/ownerQQ，字段名不改。
 */

export type IdBucket = 'allow' | 'deny'
export type IdField = 'private' | 'groups'

export interface IdLists {
  private: Array<string | number>
  groups: Array<string | number>
}

export interface WhitelistData {
  allow: IdLists
  deny: IdLists
  ownerQQ: string | number | null
}

export function emptyWhitelist(): WhitelistData {
  return { allow: { private: [], groups: [] }, deny: { private: [], groups: [] }, ownerQQ: null }
}

function toIdList(v: unknown): Array<string | number> {
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string | number => typeof x === 'string' || typeof x === 'number')
}

function toIdLists(v: unknown): IdLists {
  const o = v && typeof v === 'object' ? (v as Record<string, unknown>) : {}
  return { private: toIdList(o.private), groups: toIdList(o.groups) }
}

/** 把后端返回收紧为 WhitelistData：列表只留字符串/数字，ownerQQ 只留字符串/数字/空 */
export function parseWhitelist(raw: unknown): WhitelistData {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const owner = o.ownerQQ
  return {
    allow: toIdLists(o.allow),
    deny: toIdLists(o.deny),
    ownerQQ: typeof owner === 'string' || typeof owner === 'number' ? owner : null,
  }
}
