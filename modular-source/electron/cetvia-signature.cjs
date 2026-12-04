const { execFile } = require('node:child_process')
const path = require('node:path')
const { promisify } = require('node:util')

const execute = promisify(execFile)
const statuses = new Set([
  'Valid', 'UnknownError', 'NotTrusted', 'NotSigned', 'HashMismatch', 'NotSupportedFileFormat', 'Incompatible',
])
const query = [
  "$ErrorActionPreference = 'Stop'",
  "$env:PSModulePath = Join-Path $PSHOME 'Modules'",
  "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
  "Import-Module (Join-Path $PSHOME 'Modules/Microsoft.PowerShell.Security/Microsoft.PowerShell.Security.psd1')",
  '$signature = Get-AuthenticodeSignature -LiteralPath $env:CETVIA_SIGNATURE_EXE',
  '$certificate = $signature.SignerCertificate',
  '$publisher = $null',
  '$thumbprint = $null',
  '$selfIssued = $false',
  'if ($null -ne $certificate) {',
  '  $publisher = $certificate.GetNameInfo([Security.Cryptography.X509Certificates.X509NameType]::SimpleName, $false)',
  '  $thumbprint = $certificate.Thumbprint',
  '  $selfIssued = [Convert]::ToBase64String($certificate.SubjectName.RawData) -ceq [Convert]::ToBase64String($certificate.IssuerName.RawData)',
  '}',
  '[pscustomobject]@{ status = [string]$signature.Status; publisher = $publisher; thumbprint = $thumbprint; selfIssued = $selfIssued } | ConvertTo-Json -Compress',
].join('\n')

function createCetviaSignatureReader({ version, packaged, executable = process.execPath, run = execute }) {
  const empty = status => ({ version, status, publisher: null, thumbprint: null, selfIssued: false })
  let cached

  async function read() {
    if (process.platform !== 'win32' || !packaged) return empty('NotApplicable')

    try {
      const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
      const { stdout } = await run(powershell, ['-NoProfile', '-NonInteractive', '-Command', query], {
        env: { ...process.env, CETVIA_SIGNATURE_EXE: executable },
        windowsHide: true,
        timeout: 10000,
        maxBuffer: 16384,
        encoding: 'utf8',
      })
      const details = JSON.parse(stdout)
      if (!statuses.has(details?.status)) return empty('Unavailable')

      const publisher = typeof details.publisher === 'string'
        ? details.publisher.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 256) || null
        : null
      return {
        version,
        status: details.status,
        publisher,
        thumbprint: typeof details.thumbprint === 'string' && /^[a-f0-9]{40}$/i.test(details.thumbprint)
          ? details.thumbprint.toUpperCase()
          : null,
        selfIssued: details.selfIssued === true,
      }
    } catch {
      return empty('Unavailable')
    }
  }

  return () => (cached ??= read())
}

module.exports = { createCetviaSignatureReader }
