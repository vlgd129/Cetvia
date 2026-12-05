param(
    [Parameter(Mandatory)][string]$ReleaseZip,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
$package = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../../package.json') -Raw | ConvertFrom-Json
$version = $package.version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'Invalid package version.' }
$zip = (Resolve-Path -LiteralPath $ReleaseZip).Path
$folder = (Resolve-Path -LiteralPath $OutputDirectory).Path
$setup = Join-Path $folder ("Cetvia-{0}-Setup.exe" -f $version)
if ((Test-Path -LiteralPath $setup) -or [IO.Path]::GetFileName($zip) -ne ("Cetvia-{0}-windows-x64.zip" -f $version)) {
    throw 'Expected a new installer and the matching verified release ZIP.'
}
$sum = (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash.ToLowerInvariant()
$verified = [IO.File]::ReadAllText($zip + '.sha256').Trim().Split(' ')[0]
if ($sum -ne $verified) { throw 'Release ZIP hash mismatch.' }
$source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Installer.cs')).Replace('@@ZIP_SHA256@@',$sum).Replace('@@VERSION@@',$version)
$generated = Join-Path $folder ('installer-' + [guid]::NewGuid().ToString('N') + '.cs')
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
$icon = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../../build/icon.ico')).Path
try {
    [IO.File]::WriteAllText($generated, $source, [Text.UTF8Encoding]::new($false))
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ "/out:$setup" "/win32icon:$icon" `
        "/resource:$zip,CetviaRelease.zip" /reference:System.Windows.Forms.dll /reference:System.Drawing.dll `
        /reference:System.Web.Extensions.dll /reference:System.IO.Compression.dll /reference:System.IO.Compression.FileSystem.dll $generated
    if ($LASTEXITCODE -ne 0) { throw "C# compilation failed ($LASTEXITCODE)." }
} finally {
    if (Test-Path -LiteralPath $generated) { Remove-Item -LiteralPath $generated }
}
Write-Output $setup
