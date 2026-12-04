/**
 * 面板接口清单 —— 前端只允许调这些接口（与旧版 panel-page.js 实测一致）。
 * 参数与返回先用 Record<string, any> 宽容定义，迁移时在有 types.ts 的页面里逐页收紧。
 * 所有请求统一走 apiClient（鉴权头、默认 20 秒超时、错误归一）。
 */
import { apiClient } from './client'
import { cetvia, type CetviaBridgeMaintenanceAction } from '@/cetvia'

const JSON_HEADERS: Record<string, string> = { 'content-type': 'application/json' }

function post(path: string, payload: Record<string, any>): Promise<Record<string, any>> {
  return apiClient.request(path, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  })
}

async function bridgeMaintenance(action: CetviaBridgeMaintenanceAction, onWeb: () => Promise<Record<string, any>>) {
  if (!cetvia?.bridgeMaintenance) return onWeb()
  const result = await cetvia.bridgeMaintenance(action, { origin: apiClient.baseUrl, token: apiClient.token })
  if (!result?.ok) throw new Error(result?.error || '维护操作未完成。')
  return result
}

/** 状态：桥接在线、DSH 就绪、模式与身体数值（body.fatigue / body.debtHours）。GET */
export function panelConn(timeoutMs?: number): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/conn', {}, { timeoutMs })
}

/** 活动：她最近在干什么 —— activity 行 + 最近工具调用 calls。GET */
export function panelActivity(): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/activity')
}

/** 上下文：占用（tokens/limit/percent）、sizes、rotations、心情 mood 与身体 body。GET */
export function panelContext(): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/context')
}

/** 备份：备份配置与人格卡，返回 {copied:[...]}。POST {} */
export function panelBackup(): Promise<Record<string, any>> {
  return bridgeMaintenance('backup', () => post('/api/panel/backup', {}))
}

/** 功能开关：读取当前开关表 {features}。GET */
export function panelFeatures(): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/features')
}

/** 功能开关：仅提交需要修改的键。POST {features} */
export function panelFeaturesSave(features: Record<string, any>): Promise<Record<string, any>> {
  return post('/api/panel/features', { features })
}

/**
 * 维护：今日健康卡。GET
 * 返回 { health: {at,total,archived,counts,starmap,persona,pending,ledger,ledgerOut,line} | null,
 *        logMB, backups:[{name,mb,at}], starmap:{memories,messages,entities,episodes}, now }
 */
export function panelHealth(): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/health')
}

/** 维护：重新体检。POST {} */
export function panelHealthRun(): Promise<Record<string, any>> {
  return bridgeMaintenance('health', () => apiClient.request(
    '/api/panel/health/run',
    { method: 'POST', headers: JSON_HEADERS, body: '{}' },
    { timeoutMs: 130_000 },
  ))
}

/** 维护：桥接日志尾部 {tail}。GET ?lines=（后端夹在 20~400 行） */
export function panelLogs(lines = 120): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/logs?lines=' + encodeURIComponent(String(lines)))
}

/** 模式：切静默/正常（mode: 'silent' | 'active'，桥接另有 'reserved2'）。POST {mode} */
export function panelModeSet(mode: string): Promise<Record<string, any>> {
  return post('/api/panel/mode', { mode })
}

/** 参数：读取大脑参数 {params}。GET */
export function panelParams(): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/params')
}

/** 参数：保存全量参数，下一次心跳生效。POST {params} */
export function panelParamsSave(params: Record<string, any>): Promise<Record<string, any>> {
  return post('/api/panel/params', { params })
}

/** SnowLuma 网关：读取进程/连接状态与 WebUI 端口。GET */
export function panelSnowluma(): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/snowluma')
}

/** SnowLuma 网关：start / restart / stop。POST {action} */
export function panelSnowlumaAction(action: 'start' | 'restart' | 'stop'): Promise<Record<string, any>> {
  return post('/api/panel/snowluma', { action })
}

export function panelStartManagedSnowluma(): Promise<Record<string, any>> {
  return bridgeMaintenance('snowlumaStart', () => panelSnowlumaAction('start'))
}

/** 唤醒：不等消息，直接让她醒来说话。POST {} */
export function panelWake(): Promise<Record<string, any>> {
  return post('/api/panel/wake', {})
}

/** 重启桥接：看门狗会在 2 分钟内拉回来。POST {} */
export function panelRestart(): Promise<Record<string, any>> {
  return post('/api/restart', {})
}

export function panelRestartFromMaintenance(): Promise<Record<string, any>> {
  return bridgeMaintenance('restart', panelRestart)
}

/** 人格卡：更新角色卡正文。POST {name, content}，返回 {warnings, chars} */
export function rolesUpdate(name: string, content: string): Promise<Record<string, any>> {
  return post('/api/roles/update', { name, content })
}

/** 人格卡：读取角色卡正文。GET ?name= */
export function rolesContent(name: string): Promise<Record<string, any>> {
  return apiClient.request('/api/roles/content?name=' + encodeURIComponent(name))
}

/** 记忆星图：只读统计（stats.memories / stats.messages / stats.entities）。GET */
export function starmapView(): Promise<Record<string, any>> {
  return apiClient.request('/api/starmap/view')
}

/** 白名单：读取 {allow, deny, ownerQQ}。GET */
export function panelWhitelist(): Promise<Record<string, any>> {
  return apiClient.request('/api/whitelist')
}

/** 白名单：保存并立即生效。POST {allow, deny, ownerQQ?} */
export function panelWhitelistSave(payload: Record<string, any>): Promise<Record<string, any>> {
  return post('/api/whitelist', payload)
}

// ── 只读内容：我的记忆 / 日记 / 信 ──────────────────────────────────
// 记忆星图不在这里：它是一整页 iframe（/starmap/galaxy），地址用 apiClient.buildUrl() 拼。

/**
 * 我的记忆：只读列表 + 每个 level 的有效条数。
 * GET ?level=all|fact|lesson|topic|project|rules|user|soul &q=关键词 &status=active|all
 * 后端每层最多 60 条、合并后最多 180 条，不接受分页参数（与旧版一致）。
 */
export function panelMemories(
  level: string,
  q: string,
  status: string,
): Promise<Record<string, any>> {
  return apiClient.request(
    '/api/panel/memories?level=' +
      encodeURIComponent(level) +
      '&q=' +
      encodeURIComponent(q) +
      '&status=' +
      encodeURIComponent(status),
  )
}

/** 日记：各来源文件的正文与修改时间。GET */
export function panelDiary(): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/diary')
}

/** 信：来信与回信串成的 thread 列表。GET */
export function panelLetters(): Promise<Record<string, any>> {
  return apiClient.request('/api/panel/letters')
}
