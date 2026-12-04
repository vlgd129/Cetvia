$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$icon = New-Object System.Windows.Forms.NotifyIcon
try {
    $icon.Icon = [System.Drawing.SystemIcons]::Information
    $icon.Visible = $true
    $icon.ShowBalloonTip(2500, "Cetvia - $env:CETVIA_MODULE_NAME", $env:CETVIA_NOTIFICATION, [System.Windows.Forms.ToolTipIcon]::Info)
    Start-Sleep -Seconds 3
} finally { $icon.Dispose() }
