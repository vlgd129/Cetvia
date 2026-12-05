'use strict'

const path = require('node:path')
const { readJson, readFileBounded } = require('./cetvia-external-send.cjs')
const { readBridgePersona } = require('./cetvia-bridge-persona.cjs')
const { firstRole } = require('./cetvia-profile.cjs')

const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,254}$/
const clean = value => typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 160) : ''
const optional = async operation => { try { return await operation() } catch { return null } }

function enabledGroups(data) {
  if (data?.apiVersion !== 1 || !Array.isArray(data.modules)) return null
  return [...new Set(data.modules.filter(item => item?.enabled === true && item.installed !== false &&
    Array.isArray(item.tools) && item.tools.length).map(item => clean(item.name)).filter(Boolean))]
}

async function localPersona(local) {
  const role = firstRole(local)
  const file = role ? path.join(local, 'roles', role) : path.join(local, 'persona.md')
  const bytes = await readFileBounded(file, 256 * 1024, { optional: true })
  if (!bytes || !new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()) return '尚未配置'
  return role ? path.parse(role).name : '本机人格卡（persona.md）'
}

async function readChatContext({ local, provider, readSettings, bridgeContext, registry, extensions, trial }, selection) {
  if (provider.providerChat) {
    const picked = selection && /^[a-z][a-z0-9_-]{0,47}$/.test(selection.id) &&
      (selection.module === undefined || typeof selection.module === 'boolean')
    const tools = picked ? await optional(() => trial({ id: selection.id, module: selection.module === true })) : []
    return { mode: '独立模型', session: clean(provider.savedModel?.model) || '当前窗口的对话',
      persona: clean(provider.partnerName) || '默认伙伴', personaSource: '独立聊天设定',
      confirmed: tools && tools.map(tool => clean(tool.label && tool.label !== tool.name ? tool.label : tool.name)).filter(Boolean),
      toolNote: picked ? '此草稿选定的能力会随下一条消息提交给模型。' : '此草稿未选择工具。可从功能页点「试用能力」带入聊天。' }
  }

  const settings = await readSettings(local)
  if (settings?.mode === 'existing-bridge') {
    const cfg = settings.existingBridge
    if (typeof cfg?.origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/?$/.test(cfg.origin) ||
        !/^[a-z]:[\\/]/i.test(cfg.bridgeConfig || '') || path.basename(cfg.bridgeConfig).toLowerCase() !== 'config.json') throw Error('桥接配置无效。')
    const reference = await readJson(cfg.bridgeConfig, 1024 * 1024)
    const owner = String(reference.ownerQQ ?? '').trim()
    if (!/^\d+$/.test(owner) || !Number.isSafeInteger(Number(owner)) || Number(owner) < 1 ||
        Number(reference.consolePort ?? 3100) !== Number(new URL(cfg.origin).port)) throw Error('桥接配置与连接不符。')
    const key = 'private:' + Number(owner)
    if (cfg.key && cfg.key !== key) throw Error('当前桥接会话与配置不符。')
    const [context, groups, plugins, role] = await Promise.all([
      optional(() => bridgeContext(cfg)), optional(() => registry(cfg)), optional(extensions), readBridgePersona(local),
    ])
    let session = '桥接未报告当前会话'
    if (context?.ok === true && context.key === key) {
      if (typeof context.sessionId === 'string' && idPattern.test(context.sessionId)) session = context.sessionId
      else if (context.sessionId === '') session = '尚未创建 DSH 会话'
    }
    return { mode: '外接 DSH 桥接', session,
      persona: role?.ok ? role.roleName : '当前卡暂不可读', personaSource: '本机桥接',
      published: enabledGroups(groups), plugins: Array.isArray(plugins) ? plugins.map(item => clean(item?.name)).filter(Boolean) : null,
      toolNote: '桥接和插件网关报告各自开放的能力。DSH 当前连接未提供逐会话的工具清单。' }
  }
  if (settings?.mode !== 'bundled-dsh') throw Error('未知聊天模式。')
  const [receipt, name, groups] = await Promise.all([
    optional(() => readJson(path.join(local, 'cetvia-session-blank.json'), 2048, true)),
    optional(() => localPersona(local)), optional(() => registry(null)),
  ])
  const verified = typeof receipt?.sessionId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(receipt.sessionId) &&
    typeof receipt.marker === 'string' && /^[a-zA-Z0-9_-]{24}$/.test(receipt.marker)
  return { mode: '内置 DSH', session: verified ? receipt.sessionId : '尚无已记录的会话编号',
    persona: name || '当前卡暂不可读', personaSource: 'Cetvia 本地',
    published: enabledGroups(groups), toolNote: '显示本机当前开启的能力。DSH 在调用时检查会话与服务状态。' }
}

module.exports = { readChatContext }
