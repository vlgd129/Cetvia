import path from 'node:path';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';

const PROFILE_LIMIT = 16 * 1024;
export function readCompanionName(local) {
  if (!local) return '伙伴';
  const file = path.join(local, 'cetvia-profile.json');
  try {
    const info = lstatSync(file);
    if (!info.isFile() || info.nlink !== 1 || info.size > PROFILE_LIMIT || path.relative(file, realpathSync.native(file))) return '伙伴';
    const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    const name = typeof raw?.name === 'string' ? raw.name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 160) : '';
    return name || '伙伴';
  } catch { return '伙伴'; }
}
