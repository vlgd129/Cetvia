import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const EXTENSIONS = new Set(['.mjs', '.js', '.ps1', '.json', '.md', '.html', '.css', '.png']);

function collect(relative) {
  const files = [];
  for (const entry of fs.readdirSync(path.join(root, relative), { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const target = `${relative}/${entry.name}`;
    if (entry.isDirectory()) files.push(...collect(target));
    else if (entry.isFile() && EXTENSIONS.has(path.extname(entry.name))) files.push(target);
  }
  return files;
}

let temporary;
try {
  const [argument, ...extra] = process.argv.slice(2);
  if (!argument || extra.length || path.extname(argument).toLowerCase() !== '.zip') throw new Error('OUTPUT_ZIP_REQUIRED');
  const output = path.resolve(argument);
  const directory = fs.realpathSync(path.dirname(output));
  const file = path.join(directory, path.basename(output));
  if (fs.existsSync(file)) throw new Error('OUTPUT_EXISTS');
  const files = ['README.md', 'package.json', 'package-lock.json', ...['src', 'scripts', 'docs', 'test', 'fixtures'].flatMap(collect)].sort();
  temporary = path.join(directory, `.whale-release-${randomUUID()}.zip`);
  const tar = process.platform === 'win32' ? 'tar.exe' : 'bsdtar';
  const archive = spawnSync(tar, ['-a', '-cf', temporary, ...files], { cwd: root, windowsHide: true, stdio: 'ignore', timeout: 60000 });
  if (archive.status !== 0) throw new Error(archive.error?.code === 'ENOENT' ? 'BSDTAR_REQUIRED' : 'PACK_FAILED');
  const list = spawnSync(tar, ['-tf', temporary], { cwd: root, windowsHide: true, encoding: 'utf8', timeout: 60000 });
  const packed = list.stdout?.trim().split(/\r?\n/).sort();
  if (list.status !== 0 || packed?.length !== files.length || files.some((entry, index) => entry !== packed[index])) {
    throw new Error('ARCHIVE_CONTENT_MISMATCH');
  }
  const data = fs.readFileSync(temporary);
  fs.linkSync(temporary, file);
  console.log(JSON.stringify({ status: 'packaged', files: files.length, bytes: data.length,
    sha256: createHash('sha256').update(data).digest('hex') }));
} catch (error) {
  const code = error.code === 'EEXIST' ? 'OUTPUT_EXISTS' : /^[A-Z_]+$/.test(error.message) ? error.message : 'PACKAGE_FAILED';
  console.error(JSON.stringify({ status: 'failed', code }));
  process.exitCode = 1;
} finally {
  if (temporary) { try { fs.unlinkSync(temporary); } catch {} }
}
