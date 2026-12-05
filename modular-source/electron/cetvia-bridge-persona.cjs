'use strict'

const path = require('node:path')
const { readJson, readFileBounded } = require('./cetvia-external-send.cjs')

// The external bridge selects its role globally in state/current-role.json.
// config.role contains prompt-injection settings, not the name of the selected card.
async function readBridgePersona(local) {
  const result = { page: 'persona', source: 'external', readOnly: true }
  const failed = error => ({ ...result, ok: false, error })
  try {
    const settings = await readJson(path.join(local, 'cetvia-config.json'), 4096, true)
    if (!settings || (!settings.existingBridge && (settings.mode ?? 'bundled-dsh') === 'bundled-dsh')) return null
    const bridge = settings.existingBridge
    const configPath = bridge?.bridgeConfig
    if (settings.mode !== 'existing-bridge' || typeof configPath !== 'string' ||
        !/^[a-z]:[\\/]/i.test(configPath) || path.basename(configPath).toLowerCase() !== 'config.json' ||
        typeof bridge.origin !== 'string' || !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}\/?$/.test(bridge.origin)) {
      return failed('无法识别本机桥接配置，请检查 Cetvia 的连接设置。')
    }
    const cfg = await readJson(configPath, 1024 * 1024)
    const owner = String(cfg.ownerQQ ?? '').trim()
    const port = Number(new URL(bridge.origin).port)
    if (!/^\d+$/.test(owner) || !Number.isSafeInteger(Number(owner)) || Number(owner) <= 0 ||
        (bridge.key !== undefined && bridge.key !== 'private:' + Number(owner)) ||
        port < 1024 || port === 3335 || Number(cfg.consolePort ?? 3100) !== port) {
      return failed('当前连接与本机桥接配置不匹配，请核对桥接地址和会话。')
    }
    const root = path.dirname(configPath)
    const statePath = path.join(root, 'state', 'current-role.json')
    const selected = await readJson(statePath, 4096, true)
    const roleName = selected?.role
    if (roleName == null || roleName === '') return failed('本机桥接尚未选择人格卡。')
    if (typeof roleName !== 'string' || !/^[\w\u4e00-\u9fff-]{1,40}$/.test(roleName) ||
        /^(README|CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(roleName)) {
      return failed('桥接记录的人格卡名称无效。请在桥接中重新选择一张卡。')
    }
    const bytes = await readFileBounded(path.join(root, 'roles', roleName + '.md'), 64 * 1024, { optional: true })
    if (bytes === null) return failed('桥接选中的人格卡文件已移走或不存在。')
    if ((await readJson(statePath, 4096, true))?.role !== roleName) {
      return failed('桥接刚刚切换了人格卡，请重新读取。')
    }
    return { ...result, ok: true, roleName, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch {
    return failed('无法读取本机桥接人格卡，请检查配置、文件大小和读取权限。')
  }
}

module.exports = { readBridgePersona }
