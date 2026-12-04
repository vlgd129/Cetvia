import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync, backup } from 'node:sqlite';

const quote = s => '"' + String(s).replaceAll('"', '""') + '"';
const hash = data => crypto.createHash('sha256').update(data).digest('hex');

export function inspectDatabase(file) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 3000; BEGIN');
    const result = db.prepare('PRAGMA quick_check').all();
    if (result.length !== 1 || Object.values(result[0])[0] !== 'ok') {
      throw new Error('数据库完整性检查失败');
    }
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    return { integrity: 'ok', tables: tables.map(({ name }) => ({ name,
      rows: db.prepare(`SELECT count(*) n FROM ${quote(name)}`).get().n,
      columns: db.prepare(`PRAGMA table_info(${quote(name)})`).all().map(c => c.name)
    })) };
  } finally { try { db.exec('ROLLBACK'); } finally { db.close(); } }
}

function inside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

// The destination must be new and outside every legacy data root.
// SQLite backup captures committed WAL data; never copy a live .db by itself.
export async function snapshotAssets({ destination, sourceRoots, assets, configuration = {} }) {
  if (!path.isAbsolute(destination) || !sourceRoots?.length || !assets?.length) {
    throw new Error('需要绝对目标路径、来源目录和资产清单');
  }
  const roots = sourceRoots.map(p => fs.realpathSync.native(p));
  if (fs.existsSync(destination)) throw new Error('目标目录已存在，拒绝覆盖');
  const parent = fs.realpathSync.native(path.dirname(destination));
  const dest = path.join(parent, path.basename(destination));
  for (const root of roots) {
    if (inside(root, dest) || inside(dest, root)) throw new Error('快照必须位于原数据目录以外');
  }
  const seen = new Set();
  const inputs = assets.map(asset => {
    const file = fs.realpathSync.native(asset.source);
    if (!roots.some(root => inside(root, file))) throw new Error('资产不在指定来源目录内');
    if (!fs.statSync(file).isFile()) throw new Error('资产必须是文件');
    const name = asset.name;
    if (!name || path.isAbsolute(name) || name.includes('\\') || name.split('/').some(s => !s || s === '.' || s === '..')) {
      throw new Error('资产目标名称不安全');
    }
    if (name === 'manifest.json' || name === 'INCOMPLETE' || seen.has(name.toLowerCase())) throw new Error('资产目标名称冲突');
    seen.add(name.toLowerCase());
    if (!['text', 'sqlite'].includes(asset.kind)) throw new Error('不支持的资产类型');
    return { ...asset, source: file };
  });
  // All paths are validated before creating anything.
  fs.mkdirSync(dest);
  fs.writeFileSync(path.join(dest, 'INCOMPLETE'), '快照尚未完成，不能用于迁移。', { flag: 'wx' });
  const manifest = { schemaVersion: 1, status: 'incomplete', startedAt: new Date().toISOString(),
    consistency: '每个数据库分别为一致快照；多个数据库和文本不构成同一时刻的全局快照。',
    configuration, assets: [] };
  try {
    for (const asset of inputs) {
      const output = path.join(dest, ...asset.name.split('/'));
      fs.mkdirSync(path.dirname(output), { recursive: true });
      const startedAt = new Date().toISOString();
      let validation;
      if (asset.kind === 'sqlite') {
        const sourceDb = new DatabaseSync(asset.source, { readOnly: true });
        try { await backup(sourceDb, output); } finally { sourceDb.close(); }
        validation = inspectDatabase(output);
      } else {
        const data = fs.readFileSync(asset.source);
        fs.writeFileSync(output, data, { flag: 'wx' });
        if (hash(fs.readFileSync(output)) !== hash(data)) throw new Error('文本副本校验失败');
        validation = { byteExact: true };
      }
      const bytes = fs.readFileSync(output);
      manifest.assets.push({ source: asset.source, name: asset.name, kind: asset.kind,
        startedAt, completedAt: new Date().toISOString(), bytes: bytes.length, sha256: hash(bytes), validation });
    }
    manifest.status = 'complete';
    manifest.completedAt = new Date().toISOString();
    fs.writeFileSync(path.join(dest, 'manifest.json'), JSON.stringify(manifest, null, 2), { flag: 'wx' });
    fs.unlinkSync(path.join(dest, 'INCOMPLETE'));
    return manifest;
  } catch (error) {
    // Keep partial files for diagnosis; never mark them usable or delete source files.
    fs.writeFileSync(path.join(dest, 'failure.json'), JSON.stringify({ status: 'incomplete', code: error.code || 'SNAPSHOT_FAILED' }));
    throw error;
  }
}
