/**
 * 参数页本地类型与数据。
 * FIELDS 照抄旧版 panel-page.js renderParams()：字段名、中文标签、说明、默认值、单位一字不改。
 */

export type ParamGroupKey = 'memory' | 'emotion' | 'cognition' | 'relation'

export interface ParamFieldDef {
  id: string
  label: string
  hint: string
  def: number | boolean
  unit: string
}

/** 后端 params 的值域：数字或布尔 */
export type ParamValue = number | boolean

/** 后端 /api/panel/params 的 params：组名 → 字段名 → 值 */
export type ParamsData = Record<string, Record<string, ParamValue>>

/** 编辑模型：数字字段以输入框原文（string）保存，提交时 Number() 转换（与旧版 collect() 的 Number(el.value) 一致） */
export type EditableValue = number | boolean | string

export type ParamsModel = Record<string, Record<string, EditableValue>>

export const FIELDS: Record<ParamGroupKey, ParamFieldDef[]> = {
  memory: [
    { id: 'forgetHalfLifeDays', label: '遗忘半衰期（天）', hint: '数值越大，旧事忘得越慢', def: 90, unit: '天' },
    { id: 'recallDecayWeight', label: '召回权重衰减', hint: '越小越容易翻出很久以前的事', def: 1.47, unit: '' },
    { id: 'roleCardMaxChars', label: '角色卡最大字数', hint: '超过这个数就懒得读完', def: 3000, unit: '字' },
    { id: 'roleCardBudget', label: '角色卡注入预算', hint: '每轮最多塞进去多少字', def: 3200, unit: '字' },
    { id: 'moodMemoryBoost', label: '心情对记忆加成', hint: '心情好时更容易想起愉快的事', def: 1.35, unit: '倍' },
    { id: 'moodMemorySuppress', label: '心情对记忆抑制', hint: '心情差时反而想不起好事', def: 0.7, unit: '倍' },
    { id: 'oldMemoryBoost', label: '旧事加权', hint: '越老的事被提起时份量越重', def: 1.6, unit: '倍' },
  ],
  emotion: [
    { id: 'undercurrentFade', label: '暗流每分钟消退', hint: '每次心跳乘这个系数', def: 0.993, unit: '系数' },
    { id: 'undercurrentShow', label: '暗流出现阈值', hint: '超过这个分数才会写出来', def: 35, unit: '点' },
    { id: 'undercurrentBurst', label: '暗流爆发阈值', hint: '超过就「快藏不住了」', def: 70, unit: '点' },
    { id: 'coldWarThreshold', label: '冷战阈值', hint: '跑到这个值就进入回避模式', def: 78, unit: '点' },
    { id: 'fatigueThreshold', label: '疲惫阈值', hint: '低于它就开始「懒得动」', def: 30, unit: '点' },
    { id: 'resilienceRecover', label: '韧性自然恢复/次', hint: '每次心跳恢复多少', def: 0.15, unit: '点/次' },
    { id: 'fatigueResilienceDrop', label: '疲惫韧性下降/次', hint: '疲惫时每次掉多少', def: 0.5, unit: '点/次' },
  ],
  cognition: [
    { id: 'thinkUndercurrent', label: '切换思考的暗流阈值', hint: '暗流超过这个值才需要动脑子', def: 45, unit: '点' },
    { id: 'thinkWake', label: '切换思考的唤醒阈值', hint: '聊得多深才进入深想', def: 45, unit: '点' },
    { id: 'innerMeeting', label: '内部会议', hint: '自己跟自己对一遍（开关）', def: true, unit: '' },
    { id: 'showAnxiety', label: '显示焦虑', hint: '把紧张说出来（开关）', def: true, unit: '' },
    { id: 'reviewValidHours', label: '复盘有效期（小时）', hint: '多久之内还能拿来改口气', def: 30, unit: '小时' },
    { id: 'dreamValidHours', label: '梦的有效期（小时）', hint: '梦里的事多久内还算新鲜', def: 14, unit: '小时' },
    { id: 'afterglowRefresh', label: '余韵刷新间隔', hint: '多久重新感受一次上次的事', def: 10, unit: '分钟' },
  ],
  relation: [
    { id: 'affectionHigh', label: '好感高分界', hint: '到了这就算「很喜欢」', def: 70, unit: '点' },
    { id: 'affectionLow', label: '好感低分界', hint: '低于它是「有点疏远」', def: 30, unit: '点' },
    { id: 'anticipationBoost', label: '期待瘾加成', hint: '越期待越容易想念', def: 2, unit: '倍' },
    { id: 'coldnessMultiplier', label: '好感低时冷淡倍率', hint: '冷淡时的语气乘数', def: 0.5, unit: '倍' },
    { id: 'attachmentHours', label: '依赖激活所需小时', hint: '多久没说话会开始惦记', def: 6, unit: '小时' },
  ],
}

export const GROUP_NAMES: Record<ParamGroupKey, string> = {
  memory: '记忆系统',
  emotion: '情绪系统',
  cognition: '认知',
  relation: '情感关系',
}

/** 把后端返回的 params 收紧为 ParamsData（组与字段只保留对象/数字/布尔，其余丢弃） */
export function parseParamsData(raw: unknown): ParamsData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const out: ParamsData = {}
  for (const [g, fields] of Object.entries(raw as Record<string, unknown>)) {
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue
    const grp: Record<string, ParamValue> = {}
    for (const [k, v] of Object.entries(fields as Record<string, unknown>)) {
      if (typeof v === 'number' || typeof v === 'boolean') grp[k] = v
    }
    out[g] = grp
  }
  return out
}
