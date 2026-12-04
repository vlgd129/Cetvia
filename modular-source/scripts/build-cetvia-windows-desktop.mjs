import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const tools = fileURLToPath(new URL('../tools', import.meta.url));

export function buildWindowsDesktop(output = path.join(tools, 'windows-desktop.exe')) {
  if (process.platform !== 'win32') return;
  const compiler = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  execFileSync(compiler, ['/nologo', '/noconfig', '/target:exe', '/optimize+', '/reference:System.dll',
    '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll',
    '/out:' + path.resolve(output), path.join(tools, 'windows-desktop.cs')], { stdio: 'inherit', windowsHide: true });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) buildWindowsDesktop();
