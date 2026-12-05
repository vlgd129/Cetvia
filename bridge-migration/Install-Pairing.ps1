#requires -Version 7.2
[CmdletBinding()]
param(
    [ValidateSet('Install', 'Check', 'Remove')][string]$Action = 'Check',
    [string]$DshHome = (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.dsh'),
    [string]$Source = (Join-Path $PSScriptRoot 'pairing')
)

$ErrorActionPreference = 'Stop'
$name = 'cetvia-pairing'
$DshHome = [IO.Path]::GetFullPath($DshHome)
$profileDir = Join-Path $DshHome 'profiles/desktop'
$manifest = Join-Path $profileDir 'package.json'
$modules = Join-Path $profileDir 'node_modules'
$moduleLink = Join-Path $modules $name
$store = Join-Path $DshHome "plugins/$name"
$relativeStore = '../../plugins/cetvia-pairing/'
$utf8 = [Text.UTF8Encoding]::new($false, $true)

function Assert-Directory([string]$Directory) {
    $item = Get-Item -LiteralPath $Directory -Force
    if (!$item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Expected a local directory at $Directory"
    }
}

function Get-ManagedRevision {
    $item = Get-Item -LiteralPath $moduleLink -Force -ErrorAction Ignore
    if (!$item) { return $null }
    if ($item.LinkType -notin 'Junction', 'SymbolicLink') { throw "Package name already in use at $moduleLink" }
    $target = $item.ResolveLinkTarget($false)
    if (!$target -or $target.Parent.FullName -ne $store -or $target.Name -cnotmatch '^[a-f0-9]{64}$') {
        throw "Existing package link points outside the Cetvia plugin store at $moduleLink"
    }
    return $target.Name
}

function Get-SourceRevision([string]$Directory) {
    Assert-Directory $Directory
    $items = @(Get-ChildItem -LiteralPath $Directory -File -Force | Where-Object {
        $_.Name -in 'package.json','client.js','cordis.patch.yml' -or $_.Extension -eq '.cjs'
    } | Sort-Object Name)
    if ($Directory -eq [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'pairing'))) {
        $items = @($items; Get-Item -LiteralPath (Join-Path $PSScriptRoot '../whale-framework/portable/chat/tool-receipts.cjs'),
            (Join-Path $PSScriptRoot 'console-receipts.cjs')) | Sort-Object Name
    }
    foreach ($required in 'index.cjs','connection.cjs','client.js','package.json','cordis.patch.yml') {
        if ($required -notin $items.Name) { throw "Incomplete plugin, missing $required" }
    }
    $fingerprints = foreach ($item in $items) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link at $($item.FullName)" }
        "$($item.Name)=$((Get-FileHash -LiteralPath $item.FullName -Algorithm SHA256).Hash)"
    }
    $hash = [Security.Cryptography.SHA256]::HashData($utf8.GetBytes(($fingerprints -join [char]10)))
    [pscustomobject]@{ Id = [Convert]::ToHexString($hash).ToLowerInvariant(); Files = $items }
}

function Publish-Package {
    $sourceInfo = Get-SourceRevision ([IO.Path]::GetFullPath($Source))
    $destination = Join-Path $store $sourceInfo.Id
    $pluginRoot = [IO.Directory]::CreateDirectory((Split-Path -Parent $store))
    Assert-Directory $pluginRoot.FullName
    $null = [IO.Directory]::CreateDirectory($store)
    Assert-Directory $store
    if (![IO.Directory]::Exists($destination)) {
        $stage = Join-Path $store ('.stage-' + [guid]::NewGuid().ToString('N'))
        $null = [IO.Directory]::CreateDirectory($stage)
        try {
            foreach ($item in $sourceInfo.Files) { [IO.File]::Copy($item.FullName, (Join-Path $stage $item.Name)) }
            if ((Get-SourceRevision $stage).Id -ne $sourceInfo.Id) { throw 'Source files changed during copy' }
            [IO.Directory]::Move($stage, $destination)
        } finally {
            if ([IO.Directory]::Exists($stage)) {
                foreach ($item in $sourceInfo.Files) { [IO.File]::Delete((Join-Path $stage $item.Name)) }
                [IO.Directory]::Delete($stage)
            }
        }
    }
    if ((Get-SourceRevision $destination).Id -ne $sourceInfo.Id) { throw "Invalid stored plugin revision at $destination" }
    return $sourceInfo.Id
}

function Set-ModuleLink($Revision) {
    $old = Get-ManagedRevision
    if ($old -eq $Revision) { return }
    if ($old) { [IO.Directory]::Delete($moduleLink) }  # Deletes this checked junction only.
    if ($Revision) {
        try { $null = New-Item -ItemType Junction -Path $moduleLink -Target (Join-Path $store $Revision) }
        catch {
            if ($old) { $null = New-Item -ItemType Junction -Path $moduleLink -Target (Join-Path $store $old) }
            throw
        }
    }
}

function Update-Registration($Revision) {
    # Disallow in-place writers while reading and replacing; File.Replace backs up the exact displaced bytes.
    $guard = [IO.File]::Open($manifest, 'Open', 'Read', ([IO.FileShare]::Read -bor [IO.FileShare]::Delete))
    try {
        $reader = [IO.StreamReader]::new($guard, $utf8, $true, 4096, $true)
        try { $original = $reader.ReadToEnd() } finally { $reader.Dispose() }
        $pkg = ConvertFrom-Json -InputObject $original -AsHashtable -Depth 100
        if ($pkg.name -ne 'dsh-profile-desktop' -or $pkg.dependencies -isnot [System.Collections.IDictionary] -or
            $pkg.dsh.profile.bundles -isnot [array]) { throw 'Unrecognized DSH desktop profile manifest' }
        $dep = $pkg.dependencies[$name]
        if ($dep -and $dep -cnotmatch '^link:\.\./\.\./plugins/cetvia-pairing/[0-9a-f]{64}$') {
            throw 'A separate Cetvia plugin already occupies the dependency name'
        }
        $count = @($pkg.dsh.profile.bundles | Where-Object { $_ -ceq $name }).Count
        $desired = if ($Revision) { 'link:' + $relativeStore + $Revision }
        if ($count -eq [int][bool]$Revision -and $dep -eq $desired) { return }
        if (!$dep -and $count) { throw 'An independently registered bundle already uses this name' }
        if ($Revision) { $pkg.dependencies[$name] = $desired }
        else { $pkg.dependencies.Remove($name) }
        $entries = @($pkg.dsh.profile.bundles | Where-Object { $_ -cne $name })
        if ($Revision) { $entries += $name }
        $pkg.dsh.profile.bundles = $entries
        $updated = (ConvertTo-Json -InputObject $pkg -Depth 100) -replace '\r?\n', "`n"
        if ($original.Contains("`r`n")) { $updated = $updated.Replace("`n", "`r`n") + "`r`n" }
        else { $updated += "`n" }
        $nonce = [guid]::NewGuid().ToString('N')
        $temporary = "$manifest.cetvia-$nonce.tmp"
        $backup = "$manifest.bak-cetvia-pairing-$nonce"
        try {
            [IO.File]::WriteAllText($temporary, $updated, $utf8)
            if ([IO.File]::ReadAllText($manifest, $utf8) -cne $original) { throw 'Desktop profile changed during registration. Retry.' }
            [IO.File]::Replace($temporary, $manifest, $backup)
        } finally { [IO.File]::Delete($temporary) }
        Write-Host "Profile backup: $backup"
    } finally { $guard.Dispose() }
}

foreach ($directory in $DshHome,(Join-Path $DshHome 'profiles'),$profileDir,$modules) { Assert-Directory $directory }
$manifestItem = Get-Item -LiteralPath $manifest
if ($manifestItem.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw "Unexpected link at $manifest" }
$mutexId = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($utf8.GetBytes($profileDir.ToLowerInvariant())))
$mutex = [Threading.Mutex]::new($false, "Local\CetviaPairing-$mutexId")
$locked = $false
try {
    try { $locked = $mutex.WaitOne(10000) } catch [Threading.AbandonedMutexException] { $locked = $true }
    if (!$locked) { throw 'Another Cetvia pairing installation is in progress' }
    $previous = Get-ManagedRevision
    if ($Action -ne 'Check') {
        $revision = if ($Action -eq 'Install') { Publish-Package }
        if ($Action -eq 'Install') { Set-ModuleLink $revision }
        try { Update-Registration $revision }
        catch {
            if ($Action -eq 'Install') { Set-ModuleLink $previous }
            throw
        }
        if ($Action -eq 'Remove') { Set-ModuleLink $null }
    }
    $active = Get-ManagedRevision
    $current = [IO.File]::ReadAllText($manifest, $utf8) | ConvertFrom-Json -AsHashtable -Depth 100
    $registered = $name -cin $current.dsh.profile.bundles
    $ready = [bool]($active -and $registered -and $current.dependencies[$name] -ceq ('link:' + $relativeStore + $active) -and
        (Get-SourceRevision (Join-Path $store $active)).Id -ceq $active)
    if ($Action -eq 'Install' -and !$ready) { throw 'Installed bundle registration did not verify' }
    if ($Action -eq 'Remove' -and ($active -or $registered -or $current.dependencies.Contains($name))) { throw 'Plugin removal did not verify' }
    [pscustomobject]@{ Action = $Action; Registered = $registered; Installed = $ready; CodeRevision = $active; Profile = $profileDir }
} finally {
    if ($locked) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
