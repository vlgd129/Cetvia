/**
 * 功能页常量与解析（照旧版 panel-page.js 的 FEATURE_LABELS / FEATURE_GROUPS 逐字抄来）。
 *
 * FEATURE_LABELS：开关 key → [标题, 说明]；key 的插入顺序 = 旧版 Object.keys() 顺序。
 * FEATURE_GROUPS：分组名 → 开关 key 列表；顺序即页面渲染顺序。
 *
 * 语义照旧版：`features[k] !== false` 视为「开」（后端缺字段时默认开）。
 */

export type FeatureLabel = [string, string]

export const FEATURE_LABELS: Record<string, FeatureLabel> = {
  sendMessage: ['能主动发消息', '关掉她就只能回、不能主动开口'],
  sticker: ['能用收藏表情', '发 QQ 收藏表情的能力'],
  imageSend: ['能发图片', '截图 / 表情包图'],
  collectSticker: ['能收别人的表情', '看到好图可以偷'],
  biliRead: ['能看 B 站', '搜索 / 看视频 / 读评论'],
  biliWrite: ['能发 B 站评论', '评论、回复、动态'],
  pc: ['能用主人电脑', '命令 / 鼠标键盘 / 截图 / 听声音'],
  voice: ['能听声音', 'pc_listen 语音转文字'],
  crossWindowToken: ['能跨窗口说话', '私聊的钥匙也能往群里发'],
  shareMemoryAcrossScopes: ['记忆全窗口共享', '关掉则各窗口只记得自己那份'],
  proactive: ['会主动找你', '安静一会儿会自己开口'],
  // FEATURES_V2（2026-11-04）
  douyinImWatch: ['抖音私信会叫我', '每 3 分钟查一次，有新私信通过 QQ 通知她'],
  ashuRole: ['认得「阿枢」', '你在 QQ 喊阿枢，她切到电脑这边的人格来答'],
  sharedSession: ['群聊和私聊是同一个她', '群消息和私聊共用一段对话记忆'],
}

/** 功能分组（顺序即页面顺序） */
export const FEATURE_GROUPS: Array<[string, string[]]> = [
  ['说话与表情', ['sendMessage', 'sticker', 'imageSend', 'collectSticker']],
  ['记忆', ['shareMemoryAcrossScopes', 'crossWindowToken']],
  ['看与听', ['biliRead', 'biliWrite', 'voice', 'pc']],
  ['主动', ['proactive']],
  ['抖音与身份', ['douyinImWatch', 'ashuRole', 'sharedSession']],
]

/** 全部开关 key（FEATURE_LABELS 的键序） */
export function featureKeys(): string[] {
  return Object.keys(FEATURE_LABELS)
}

/**
 * 完整空模型：首屏就能安全渲染（模板读 model[k] 不会是 undefined）。
 * 默认 false 只是占位，真正默认「开」由 parseFeatures 决定。
 */
export function emptyFeatureModel(): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const k of featureKeys()) out[k] = false
  return out
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/** 解析 GET /api/panel/features：未知 key 忽略，缺字段按「开」处理（与旧版 !== false 一致） */
export function parseFeatures(raw: unknown): Record<string, boolean> {
  const f = record(record(raw).features)
  const out = emptyFeatureModel()
  for (const k of featureKeys()) out[k] = f[k] !== false
  return out
}

/** 提交体：全部 key 的布尔值（旧版也是全量提交） */
export function collectFeatures(model: Record<string, boolean>): Record<string, boolean> {
  const out: Record<string, boolean> = {}
  for (const k of featureKeys()) out[k] = model[k] !== false
  return out
}

/** 当前开着几项 / 共几项 */
export function countEnabled(model: Record<string, boolean>): { on: number; total: number } {
  const keys = featureKeys()
  return { on: keys.filter((k) => model[k] !== false).length, total: keys.length }
}
