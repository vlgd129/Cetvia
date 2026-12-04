[CmdletBinding()]
param(
    [Parameter(Mandatory)]
    [string]$Executable,

    [Parameter(Mandatory)]
    [string]$CertificateOut,

    [string]$SignTool,

    [switch]$RetainSigningKey
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$exe = Get-Item -LiteralPath $Executable
if ($exe.PSIsContainer -or $exe.Extension -ne '.exe') {
    throw 'Executable must identify the packaged Windows EXE.'
}
$certificatePath = $PSCmdlet.GetUnresolvedProviderPathFromPSPath($CertificateOut)
if ([IO.Path]::GetExtension($certificatePath) -ne '.cer' -or (Test-Path -LiteralPath $certificatePath)) {
    throw 'CertificateOut must identify a new .cer file.'
}

if (!$SignTool) {
    $onPath = Get-Command signtool.exe -CommandType Application -ErrorAction SilentlyContinue
    if ($onPath) {
        $SignTool = $onPath.Source
    } else {
        $sdkPattern = Join-Path ${env:ProgramFiles(x86)} 'Windows Kits\10\bin\*\x64\signtool.exe'
        $sdkTool = Get-ChildItem -Path $sdkPattern -File -ErrorAction SilentlyContinue |
            Sort-Object { [version]$_.Directory.Parent.Name } -Descending |
            Select-Object -First 1
        if ($sdkTool) { $SignTool = $sdkTool.FullName }
    }
}
if (!$SignTool) {
    throw 'Pass the path to Microsoft Windows SDK SignTool with -SignTool.'
}
$tool = Get-Item -LiteralPath $SignTool
$toolSignature = Get-AuthenticodeSignature -LiteralPath $tool.FullName
if ($toolSignature.Status -ne 'Valid' -or
    $toolSignature.SignerCertificate.Subject -notmatch '(^|, )O=Microsoft Corporation(,|$)') {
    throw 'The Windows SDK SignTool must have a valid Microsoft Authenticode signature.'
}

$subject = 'CN=Cetvia Test Publisher'
$store = 'Cert:\CurrentUser\My'
$signedSuccessfully = $false
$certificate = New-SelfSignedCertificate -Type CodeSigningCert -Subject $subject -CertStoreLocation $store `
    -HashAlgorithm SHA256 -KeyAlgorithm RSA -KeyLength 3072 -KeyExportPolicy NonExportable `
    -Provider 'Microsoft Software Key Storage Provider' -NotAfter (Get-Date).AddYears(1)
try {
    $signOutput = & $tool.FullName sign /s My /sha1 $certificate.Thumbprint /fd SHA256 /d Cetvia $exe.FullName 2>&1
    $signExit = $LASTEXITCODE
    if ($signExit -ne 0) {
        throw "SignTool failed with exit code ${signExit}. $signOutput"
    }

    $signature = Get-AuthenticodeSignature -LiteralPath $exe.FullName
    if ($signature.SignatureType -ne 'Authenticode' -or
        !$signature.SignerCertificate -or $signature.SignerCertificate.Thumbprint -ne $certificate.Thumbprint -or
        $signature.Status -notin @('Valid', 'NotTrusted', 'UnknownError')) {
        throw "The signed executable does not carry the expected certificate. Windows status $($signature.Status)."
    }

    $publicBytes = $certificate.Export([Security.Cryptography.X509Certificates.X509ContentType]::Cert)
    $file = [IO.File]::Open($certificatePath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write)
    try { $file.Write($publicBytes, 0, $publicBytes.Length) } finally { $file.Dispose() }
    $signedSuccessfully = $true

    $result = [pscustomobject]@{
        status = 'signed'
        subject = $signature.SignerCertificate.Subject
        thumbprint = $signature.SignerCertificate.Thumbprint
        signatureType = $signature.SignatureType.ToString()
        windowsTrust = $signature.Status.ToString()
        sha256 = (Get-FileHash -LiteralPath $exe.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
} finally {
    if (!$RetainSigningKey -or !$signedSuccessfully) {
        # Remove the temporary personal-store certificate and its non-exportable private key.
        # No root or publisher certificate store is modified.
        Remove-Item -LiteralPath (Join-Path $store $certificate.Thumbprint) -DeleteKey
    }
}
$result | ConvertTo-Json -Compress
