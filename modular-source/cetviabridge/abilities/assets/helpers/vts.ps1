#!/usr/bin/env pwsh
# vts.ps1 —— VTube Studio 插件 API 客户端（.NET WebSocket 版；Node 的 undici 会丢后续响应，只能用这个）
# 用法: powershell -File vts.ps1 <state|models|hotkeys|trigger <hotkeyID>|param <id> <value>>
param(
  [string]$Cmd = 'state',
  [string]$Arg1 = '',
  [string]$Arg2 = ''
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8
$tokenFile = Join-Path $env:CETVIA_ABILITY_STATE 'vts-token.json'
$iconFile = Join-Path $env:CETVIA_ABILITY_STATE 'vts-icon.b64'
$ws = $null

function Out-Json($obj) { $obj | ConvertTo-Json -Compress -Depth 8 }

try {
  $tok = ''
  if (Test-Path $tokenFile) { $tok = (Get-Content $tokenFile -Encoding UTF8 | ConvertFrom-Json).authenticationToken }
  $icon = ''
  if (Test-Path $iconFile) { $icon = (Get-Content $iconFile -Encoding UTF8).Trim() }

  $ws = [System.Net.WebSockets.ClientWebSocket]::new()
  $cts = [Threading.CancellationTokenSource]::new(15000)
  $ws.ConnectAsync([Uri]'ws://127.0.0.1:8001', $cts.Token).Wait(15000) | Out-Null

  function Send-Msg([string]$id, [string]$type, $data) {
    $obj = [ordered]@{ apiName = 'VTubeStudioPublicAPI'; apiVersion = '1.0'; requestID = $id; messageType = $type }
    if ($null -ne $data) { $obj.data = $data }
    $bytes = [Text.Encoding]::UTF8.GetBytes((Out-Json $obj))
    $seg = [System.ArraySegment[byte]]::new($bytes)
    $ws.SendAsync($seg, [System.Net.WebSockets.WebSocketMessageType]::Text, $true, [Threading.CancellationToken]::None).Wait(15000) | Out-Null
  }

  function Recv-Msg([int]$timeoutMs = 15000) {
    $buf = [byte[]]::new(262144)
    $sb = [System.Text.StringBuilder]::new()
    $deadline = (Get-Date).AddMilliseconds($timeoutMs)
    do {
      $seg = [System.ArraySegment[byte]]::new($buf)
      $task = $ws.ReceiveAsync($seg, [Threading.CancellationToken]::None)
      $remain = [int][Math]::Max(500, ($deadline - (Get-Date)).TotalMilliseconds)
      if (-not $task.Wait($remain)) { return $null }
      $r = $task.Result
      if ($r.MessageType -eq [System.Net.WebSockets.WebSocketMessageType]::Close) { return $null }
      [void]$sb.Append([Text.Encoding]::UTF8.GetString($buf, 0, $r.Count))
    } while (-not $r.EndOfMessage)
    return $sb.ToString()
  }

  Send-Msg 's1' 'APIStateRequest' @{}
  $stateRaw = Recv-Msg 8000
  $state = if ($stateRaw) { $stateRaw | ConvertFrom-Json } else { $null }
  if ($Cmd -eq 'state') {
    Write-Output (Out-Json ([ordered]@{ ok = ($state.data.active -eq $true); vts = $state.data; hasToken = [bool]$tok }))
    $ws.Dispose(); exit 0
  }
  if (-not $tok) { Write-Output (Out-Json @{ ok = $false; error = '没有 token，先授权' }); $ws.Dispose(); exit 0 }

  Send-Msg 'a1' 'AuthenticationRequest' @{ pluginName = 'XiaoJingIcon'; pluginDeveloper = 'Ashu'; authenticationToken = $tok; pluginIcon = $icon }
  $authRaw = Recv-Msg 15000
  $auth = if ($authRaw) { $authRaw | ConvertFrom-Json } else { $null }
  if (-not $auth -or $auth.data.authenticated -ne $true) {
    Write-Output (Out-Json ([ordered]@{ ok = $false; error = '认证失败'; reason = $auth.data.reason }))
    $ws.Dispose(); exit 0
  }

  switch ($Cmd) {
    'models' {
      Send-Msg 'm1' 'AvailableModelsRequest' $null
      $r = (Recv-Msg) | ConvertFrom-Json
      $names = @($r.data.availableModels | ForEach-Object { $_.modelName })
      Write-Output (Out-Json ([ordered]@{ ok = $true; models = $names; current = @($r.data.availableModels | Where-Object { $_.modelLoaded } | ForEach-Object { $_.modelName }) }))
    }
    'hotkeys' {
      Send-Msg 'h1' 'HotkeysInCurrentModelRequest' $null
      $r = (Recv-Msg) | ConvertFrom-Json
      $list = @($r.data.availableHotkeys | ForEach-Object { [ordered]@{ name = $_.name; id = $_.hotkeyID; type = $_.type } })
      Write-Output (Out-Json ([ordered]@{ ok = $true; count = $list.Count; hotkeys = $list }))
    }
    'trigger' {
      Send-Msg 't1' 'HotkeyTriggerRequest' @{ hotkeyID = $Arg1 }
      $r = (Recv-Msg) | ConvertFrom-Json
      Write-Output (Out-Json ([ordered]@{ ok = $true; result = $r.data }))
    }
    'l2drange' {
      Send-Msg 'l2r1' 'Live2DParameterListRequest' $null
      $r = (Recv-Msg) | ConvertFrom-Json
      $want = @('LArm','RArm','LForearm','RForearm','LWrist','RWrist','LHand','RHand','ShoulderX','ShoulderY','ShoulderZ','ParamBodyAngleX','ParamBodyAngleZ')
      $rows = @()
      foreach ($p in $r.data.parameters) {
        if ($want -contains $p.name) {
          $rows += [ordered]@{ name = $p.name; value = $p.value; min = $p.min; max = $p.max; default = $p.defaultValue }
        }
      }
      Write-Output (Out-Json ([ordered]@{ ok = $true; rows = $rows }))
    }
    'l2dparams' {
      Send-Msg 'l21' 'Live2DParameterListRequest' $null
      $r = (Recv-Msg) | ConvertFrom-Json
      $names = @($r.data.parameters | ForEach-Object { $_.name })
      Write-Output (Out-Json ([ordered]@{ ok = $true; count = $names.Count; parameters = $names }))
    }
    'createparam' {
      Send-Msg 'cp1' 'ParameterCreationRequest' @{ parameterName = $Arg1; explanation = '由阿枢创建的模型控制通道'; min = -30; max = 30; defaultValue = 0 }
      $r = (Recv-Msg) | ConvertFrom-Json
      Write-Output (Out-Json ([ordered]@{ ok = ($r.data.errorID -eq $null); parameterName = $r.data.parameterName; error = $r.data }))
    }
    'plist' {
      Send-Msg 'pl1' 'InputParameterListRequest' $null
      $r = (Recv-Msg) | ConvertFrom-Json
      $def = @($r.data.defaultParameters | ForEach-Object { $_.name })
      $cus = @($r.data.customParameters | ForEach-Object { $_.name })
      Write-Output (Out-Json ([ordered]@{ ok = $true; defaultParameters = $def; customParameters = $cus }))
    }
    'param' {
      Send-Msg 'p1' 'InjectParameterDataRequest' @{ faceFound = $true; mode = 'set'; parameterValues = @(@{ id = $Arg1; value = [double]$Arg2 }) }
      $r = (Recv-Msg) | ConvertFrom-Json
      Write-Output (Out-Json ([ordered]@{ ok = $true; result = $r.data }))
    }
    default { Write-Output (Out-Json @{ ok = $false; error = "未知命令 $Cmd" }) }
  }
} catch {
  Write-Output (Out-Json @{ ok = $false; error = $_.Exception.Message })
} finally {
  if ($ws -and $ws.State -eq 'Open') { try { $ws.Dispose() } catch {} }
}
