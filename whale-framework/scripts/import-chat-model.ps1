param([Parameter(Mandatory)][string]$ModelPath)
$ErrorActionPreference = 'Stop'
$model = 'whale-chat'
$ollama = (Get-Command ollama -ErrorAction SilentlyContinue).Source
if (-not $ollama) {
  $ollama = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'
}
if (-not (Test-Path -LiteralPath $ollama -PathType Leaf)) { throw '找不到 Ollama。'
}
$base = 'http://127.0.0.1:11434'
$installed = Invoke-RestMethod -Uri "$base/api/tags" -TimeoutSec 5
if ($installed.models.name -contains 'whale-chat:latest') {
  Write-Output 'whale-chat 已安装，保留现有版本。'
  exit 0
}
$weights = $ModelPath
if (-not (Test-Path -LiteralPath $weights -PathType Leaf)) { throw '找不到本机的 Qwen 权重。' }
$previousHost = $env:OLLAMA_HOST
$env:OLLAMA_HOST = $base
$modelFile = Join-Path $PSScriptRoot ('.whale-model-' + [guid]::NewGuid().ToString('N'))
try {
  # Use Qwen chat delimiters explicitly to preserve the system and user roles.
  @"
FROM $weights
TEMPLATE """
{{ if .System }}<|im_start|>system
{{ .System }}<|im_end|>
{{ end }}{{ range .Messages }}<|im_start|>{{ .Role }}
{{ .Content }}<|im_end|>
{{ end }}<|im_start|>assistant
"""
PARAMETER stop <|im_end|>
PARAMETER stop <|im_start|>
"@ | Set-Content -LiteralPath $modelFile -Encoding utf8NoBOM
  & $ollama create $model -f $modelFile
  if ($LASTEXITCODE -ne 0) { throw 'Ollama 导入聊天模型失败。' }
} finally {
  $env:OLLAMA_HOST = $previousHost
  if (Test-Path -LiteralPath $modelFile -PathType Leaf) { Remove-Item -LiteralPath $modelFile }
}
