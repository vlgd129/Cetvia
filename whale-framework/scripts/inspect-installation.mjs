// This scanner never imports live bridge modules or starts services.
// Only metadata and allowlisted configuration fields leave this process.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

const [target, ...extra] = process.argv.slice(2);
if (!target || extra.length) {
  console.error('Usage: node scripts/inspect-installation.mjs <installation-root>');
  process.exit(1);
}
const root = path.resolve(target);
const bridge = path.join(root, 'cetviabridge');
const report = { schemaVersion: 1, scannedAt: new Date().toISOString(), root, errors: [] };
function json(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch (e) { report.errors.push({ file, code: e.code || 'INVALID_JSON' }); return null; }
}
function metadata(file) {
  try {
    const data = fs.readFileSync(file);
    return { path: file, bytes: data.length, chars: data.toString('utf8').length,
      sha256: crypto.createHash('sha256').update(data).digest('hex') };
  } catch (e) { return { path: file, error: e.code }; }
}
function files(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { report.errors.push({ file: dir, code: e.code }); return []; }
}
const quote = value => '"' + String(value).replaceAll('"', '""') + '"';
function database(file) {
  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 3000; BEGIN');
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE '%_fts%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all();
    return { path: file, tables: tables.map(({ name }) => {
      const columns = db.prepare(`PRAGMA table_info(${quote(name)})`).all().map(c => c.name);
      const count = db.prepare(`SELECT count(*) n FROM ${quote(name)}`).get().n;
      const entry = { name, count, columns };
      if (columns.includes('status')) entry.statuses = db.prepare(`SELECT status, count(*) n FROM ${quote(name)} GROUP BY status`).all();
      // Only aggregate scope categories; no QQ IDs, names, or memory text.
      if (columns.includes('scope')) entry.scopes = db.prepare(`SELECT CASE WHEN scope IN ('owner','self','computer') THEN scope WHEN scope LIKE 'group:%' THEN 'group:*' WHEN scope LIKE 'private:%' THEN 'private:*' ELSE 'other' END category, count(*) n FROM ${quote(name)} GROUP BY category`).all();
      return entry;
    }) };
  } catch (e) { report.errors.push({ file, code: e.code || 'DB_ERROR' }); return { path: file, error: e.code || 'DB_ERROR' }; }
  finally { if (db) { try { db.exec('ROLLBACK'); } catch {} db.close(); } }
}
const cfg = json(path.join(bridge, 'config.json'));
const roleState = json(path.join(bridge, 'state/current-role.json'));
const params = json(path.join(bridge, 'state/panel-params.json'));
const mode = json(path.join(bridge, 'state/mode.json'));
const pkg = json(path.join(bridge, 'package.json'));
report.configuration = cfg ? {
  modelProvider: cfg.dsh?.provider, model: cfg.dsh?.model,
  roleMaxInjectChars: cfg.role?.maxInjectChars,
  panelRoleBudget: params?.memory?.roleCardBudget,
  panelRoleMaxChars: params?.memory?.roleCardMaxChars,
  activeRole: roleState?.role, roleStateMode: roleState?.mode,
  mode: typeof mode === 'string' ? mode : mode?.mode,
  sessionShared: cfg.session?.shared === true,
  sessionSharedKeyCount: Array.isArray(cfg.session?.sharedKeys) ? cfg.session.sharedKeys.length : 0,
  ownerConfigured: Boolean(cfg.ownerQQ),
  dependencies: pkg?.dependencies
} : null;
report.personas = files(path.join(bridge, 'roles')).filter(e => e.isFile() && e.name.endsWith('.md') && e.name !== 'README.md').map(e => metadata(path.join(bridge, 'roles', e.name)));
report.notebook = metadata(path.join(bridge, 'memory/memory.md'));
report.databases = [
  path.join(root, '.dsh-meow/memory.db'),
  path.join(bridge, 'memory/starmap.db'),
  path.join(root, 'ashu/ashu-memory.db')
].map(database);
const src = path.join(bridge, 'src');
report.sourceModules = files(src).filter(e => e.isFile() && /\.(js|mjs)$/.test(e.name)).map(e => ({ name: e.name, bytes: fs.statSync(path.join(src, e.name)).size }));
const mcpSource = fs.readFileSync(path.join(src, 'mcp-snowluma-safe.js'), 'utf8');
report.bridgeTools = [...new Set([...mcpSource.matchAll(/server\.(?:tool|registerTool)\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]))].sort();
report.maintenanceScripts = files(root).filter(e => e.isFile() && /memory|starmap|dream|ledger|whale|watchdog/.test(e.name) && /\.(mjs|cjs|ps1|cmd)$/.test(e.name)).map(e => e.name);
report.extraPlugins = files(path.join(root, 'plugins')).filter(e => e.isDirectory()).map(e => e.name);
report.sourceMetrics = { bridgeLines: fs.readFileSync(path.join(src, 'bridge.js'), 'utf8').split('\n').length, mcpLines: mcpSource.split('\n').length };
console.log(JSON.stringify(report, null, 2));
if (report.errors.length) process.exitCode = 2;
