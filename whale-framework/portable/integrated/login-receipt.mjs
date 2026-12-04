import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rename, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
const restrictAccess = `
$ErrorActionPreference = 'Stop'
$file = $env:CETVIA_LOGIN_RECEIPT
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User
$acl = [Security.AccessControl.FileSecurity]::new()
$acl.SetOwner($sid)
$acl.SetAccessRuleProtection($true, $false)
$acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl', 'Allow'))
$stream = [IO.FileStream]::new($file, [IO.FileMode]::CreateNew, [Security.AccessControl.FileSystemRights]::FullControl,
    [IO.FileShare]::None, 4096, [IO.FileOptions]::None, $acl)
$stream.Dispose()
$applied = [IO.File]::GetAccessControl($file)
$rules = @($applied.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
if (!$applied.AreAccessRulesProtected -or $rules.Count -ne 1 -or $rules[0].IdentityReference.Value -ne $sid.Value -or
    $rules[0].IsInherited -or $rules[0].AccessControlType -ne 'Allow') { exit 1 }
`;

export async function writeLoginReceipt(local, url, signal) {
  const file = path.join(local, 'dsh-url.txt');
  const temp = path.join(local, '.dsh-url-' + randomBytes(12).toString('hex'));
  try {
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    await execute(powershell, ['-NoProfile', '-NonInteractive', '-Command', restrictAccess], {
      env: { ...process.env, CETVIA_LOGIN_RECEIPT: temp }, windowsHide: true, timeout: 12000, signal,
    });
    await writeFile(temp, url + '\n', { flag: 'r+', encoding: 'utf8' });
    await rename(temp, file);
  } catch {
    throw Object.assign(new Error('DSH_RUNTIME_LOGIN_FILE_FAILED'), { code: 'DSH_RUNTIME_LOGIN_FILE_FAILED' });
  } finally { await unlink(temp).catch(() => {}); }
}

export async function clearLoginReceipt(local) {
  await unlink(path.join(local, 'dsh-url.txt')).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
}
