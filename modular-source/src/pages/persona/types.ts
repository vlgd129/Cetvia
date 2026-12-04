/**
 * 人格卡页本地类型：GET /api/roles/content 与 POST /api/roles/update 的返回子集。
 * 角色名由本机角色文件名与个性化设置决定。
 */

export interface PersonaContentResult {
  content: string
}

export interface PersonaUpdateResult {
  warnings: string[]
  chars?: number
}

export function parsePersonaContent(raw: unknown): PersonaContentResult {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  return { content: typeof o.content === 'string' ? o.content : '' }
}

export function parsePersonaUpdate(raw: unknown): PersonaUpdateResult {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {}
  const warnings = Array.isArray(o.warnings)
    ? o.warnings.filter((w): w is string => typeof w === 'string')
    : []
  return {
    warnings,
    chars: typeof o.chars === 'number' ? o.chars : undefined,
  }
}
