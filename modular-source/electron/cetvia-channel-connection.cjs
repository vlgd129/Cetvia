'use strict'

const path = require('node:path')
const { execFile } = require('node:child_process')
const { promisify } = require('node:util')
const { setTimeout: delay } = require('node:timers/promises')
const runFile = promisify(execFile)

// Use the application's Windows installer record and launch its normal desktop entry point.
// No path, command or argument comes from the renderer or the bridge configuration.
async function openDsh(activate = false) {
  if (process.platform !== 'win32') return 'unavailable'
  const powershell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  const script = `
    $ErrorActionPreference = 'Stop'
    $activate = ${activate === true ? '$true' : '$false'}
    $product = '1bf39983-50d0-5fe0-9ef4-cece76f67c5e'
    foreach ($registry in @('HKCU:\\Software', 'HKLM:\\Software', 'HKLM:\\Software\\WOW6432Node')) {
      $entry = Get-ItemProperty -LiteralPath "$registry\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\$product" -ErrorAction SilentlyContinue
      if (!$entry -or $entry.DisplayName -notmatch '^DeepSeek Harness(?: |$)') { continue }
      $dir = $entry.InstallLocation
      if (!$dir -or $dir -notmatch '^[A-Za-z]:[\\\\/]') { continue }
      $exe = [IO.Path]::Combine($dir, 'DeepSeek Harness.exe')
      if ((([string]$entry.DisplayIcon -replace ',0$', '').Trim('"')) -ne $exe) { continue }
      if (!(Test-Path -LiteralPath $exe -PathType Leaf)) { continue }
      $file = Get-Item -LiteralPath $exe
      if ($file.VersionInfo.ProductName -ne 'DeepSeek Harness' -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { continue }
      function Get-DshProcess {
        Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Where-Object Path -eq $exe
      }
      $running = @(Get-DshProcess).Count -gt 0
      if ($running -and !$activate) { 'running'; exit }
      # Its single-instance entry restores the primary window even when it is in the tray.
      $launch = Start-Process -FilePath $exe -WorkingDirectory $dir -PassThru
      if (!$activate) { 'started'; exit }
      if ($running) { [void]$launch.WaitForExit(2500) }
      for ($i = 0; $i -lt 24; $i++) {
        $instances = @(Get-DshProcess)
        if ($launch.HasExited -and $launch.ExitCode -ne 0) { 'failed'; exit }
        if ($instances | Where-Object { $_.MainWindowHandle -ne 0 }) {
          if ($running) { 'activated' } else { 'started' }
          exit
        }
        if ($launch.HasExited -and !$instances.Count) { 'failed'; exit }
        Start-Sleep -Milliseconds 250
      }
      if (@(Get-DshProcess).Count) { 'pending' } else { 'failed' }
      exit
    }
    'unavailable'
  `
  try {
    const { stdout } = await runFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64')], { windowsHide: true, timeout: 14000, maxBuffer: 16384 })
    const status = stdout.trim()
    return ['started', 'running', 'activated', 'pending', 'unavailable'].includes(status) ? status : 'failed'
  } catch { return 'failed' }
}

function pairingRow(pair, knownMap) {
  const allowed = pair.allowed
  if (!knownMap && ['ready', 'scope', 'partial'].includes(pair.state)) {
    return ['attention', 'DSH 已响应，但无法读取当前桥接的会话清单。请核对本机桥接配置。']
  }
  switch (pair.state) {
    case 'ready': return ['ok', `已验证 ${allowed} 个已授权会话的实时连接。`]
    case 'partial': return ['attention', `已连接 ${allowed} 个已授权会话，另有 ${pair.total - allowed} 个会话尚未授权。`]
    case 'scope': return ['attention', pair.total ? 'DSH 配对有效，当前桥接的会话尚未获准使用。' : 'DSH 配对有效，当前桥接还没有可验证的会话。']
    case 'missing': return ['attention', '此设备需要在 DSH 中完成配对。']
    case 'offline': return ['error', 'DSH 没有回应配对握手。请打开 DSH 后重试；若已打开，可到「Cetvia 本机配对」点「重新连接」。']
    default: return ['error', '无法验证本机配对或会话响应。请检查 DSH 设置中的「Cetvia 本机配对」。']
  }
}

function createChannelConnection({ bridge, pairing, ensureDsh = openDsh, wait = delay }) {
  let active
  let opening
  function openDesktop() {
    if (!opening) {
      opening = Promise.resolve().then(() => ensureDsh(true)).then(status => {
        switch (status) {
          case 'activated': return { ok: true, message: '已请 DSH 显示现有窗口。' }
          case 'started': return { ok: true, message: 'DSH 窗口已打开。' }
          case 'pending': return { ok: false, message: 'DSH 进程已运行，窗口尚未就绪。请稍等片刻再试。' }
          case 'unavailable': return { ok: false, message: '未找到本机安装的 DeepSeek Harness。请检查 DSH 安装位置或从开始菜单打开。' }
          default: throw new Error('DSH launch failed')
        }
      }).catch(() => ({ ok: false, message: 'DSH 启动未完成。请从开始菜单打开 DeepSeek Harness，检查能否正常启动。' }))
        .finally(() => { opening = undefined })
    }
    return opening
  }
  async function run(action) {
    const actions = []
    let live = await bridge.inspect()
    async function restore(which, name, start) {
      if (live[which]?.state !== 'offline') return
      const requested = await start().catch(() => false)
      if (requested) {
        for (let i = 0; i < 5; i++) {
          await wait(1000)
          live = await bridge.inspect()
          if (live[which]?.state !== 'offline') break
        }
      }
      if (live[which]?.state === 'ok') actions.push(name + '已恢复，并通过复检。')
      else actions.push(requested ? name + '已收到启动请求，请查看下方复检结果。' : '无法自动启动' + name + '，请按检查结果中的提示操作。')
    }

    if (action === 'connect') {
      await restore('bridge', '当前桥接', () => bridge.startBridge())
      await restore('gateway', 'QQ 网关', () => bridge.startGateway())
    }
    const inspectPair = () => pairing.inspect(live.mappedIds ?? [])
    let pair = await inspectPair()
    const shouldOpen = action !== 'check' && (['offline', 'missing'].includes(pair.state) ||
      (action === 'connect' && live.dsh?.state === 'error'))
    if (shouldOpen) {
      const desktop = await ensureDsh()
      const launched = desktop === 'started' || desktop === 'running'
      if (!launched) actions.push('请从 Windows 开始菜单打开 DeepSeek Harness。')
      if (desktop === 'started') actions.push('已打开 DeepSeek Harness。')
      if (launched && (pair.state === 'offline' || live.dsh?.state === 'error')) {
        // The production bridge checks its own DSH connection at five-second intervals.
        await wait(5500)
        live = await bridge.inspect()
        pair = await inspectPair()
      }
    }
    let request
    if (pair.state === 'missing' && action !== 'check') {
      try {
        request = await pairing.request()
        actions.push('本机配对请求已就绪。')
      } catch {
        // A decision may arrive between inspect and request. Show the new state.
        pair = await inspectPair()
        if (pair.state === 'missing') actions.push('配对请求暂未生成，请检查本机配对目录后再试。')
      }
    }
    if (action === 'connect' && ['ready', 'partial'].includes(pair.state)) actions.push('已使用现有授权重新握手，并验证会话响应。')
    if (action === 'pair' && pair.state === 'ready') actions.push('设备已有有效授权。可在 DSH 设置的「Cetvia 本机配对」中调整授权会话。')

    const [state, detail] = pairingRow(pair, Array.isArray(live.mappedIds))
    const checks = [['bridge', '当前桥接'], ['gateway', 'QQ 网关'], ['dsh', '桥接到 DSH']].filter(([id]) => live[id]).map(([id, label]) => ({
      id, label, state: live[id].state === 'offline' ? 'error' : live[id].state, detail: live[id].detail,
    }))
    const ok = checks.every(item => item.state === 'ok') &&
      Array.isArray(live.mappedIds) && ['ready', 'partial'].includes(pair.state)
    checks.push({ id: 'pairing', label: 'Cetvia 会话授权', state, detail })
    const scope = Array.isArray(live.mappedIds) && pair.total > 0 && ['scope', 'partial'].includes(pair.state)
    const summary = ok
      ? pair.state === 'partial' ? '通道在线，已选会话可以使用。' : '通道在线，已授权会话连接正常。'
      : '通道检查完成，请查看下方需要处理的项目。'
    return { ok, summary, checks, actions, needsApproval: pair.state === 'missing' || scope,
      ...(scope ? { approvalKind: 'scope' } : pair.state === 'missing' ? { approvalKind: 'pair' } : {}),
      ...(request ? { fingerprint: request.fingerprint, expiresAt: request.expiresAt } : {}) }
  }

  function execute(action) {
    if (!['check', 'connect', 'pair'].includes(action)) return Promise.resolve({ ok: false, summary: '未知的通道操作。', checks: [] })
    if (active) return active.action === action ? active.promise :
      Promise.resolve({ ok: false, summary: '另一项通道操作正在进行，请稍后重试。', checks: [] })
    const promise = run(action).catch(() => ({ ok: false, summary: '无法完成检查。请核对本机桥接与 DSH 配对设置，再点「一键自检」。', checks: [] }))
      .finally(() => { active = undefined })
    active = { action, promise }
    return promise
  }
  return { execute, openDesktop }
}

module.exports = { createChannelConnection, openDsh }
