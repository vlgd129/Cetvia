import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { snapshotAssets } from '../src/legacy-assets.mjs';

const [root, destination] = process.argv.slice(2);
if (!root || !destination) throw new Error('用法：node scripts/snapshot-installation.mjs 原安装目录 新快照绝对路径');
const inventory = JSON.parse(fs.readFileSync(new URL('../installation-inventory.json', import.meta.url), 'utf8'));
if (path.resolve(inventory.root) !== path.resolve(root)) throw new Error('请先为该目录重新生成盘点结果');
const bridge = path.join(root, 'cetviabridge');
const assets = [];
for (const entry of fs.readdirSync(path.join(bridge, 'roles'))) {
  if (entry.endsWith('.md')) assets.push({ name: 'personas/' + entry, source: path.join(bridge, 'roles', entry), kind: 'text' });
}
assets.push({ name: 'memory/notebook.md', source: path.join(bridge, 'memory/memory.md'), kind: 'text' });
assets.push({ name: 'memory/meow.db', source: path.join(root, '.dsh-meow/memory.db'), kind: 'sqlite' });
assets.push({ name: 'memory/starmap.db', source: path.join(bridge, 'memory/starmap.db'), kind: 'sqlite' });
if (fs.existsSync(path.join(root, 'ashu/ashu-memory.db'))) assets.push({ name: 'memory/ashu.db', source: path.join(root, 'ashu/ashu-memory.db'), kind: 'sqlite' });
const dshHome = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
for (const file of ['whale-diary.md', 'whale-diary-private.md']) {
  if (fs.existsSync(path.join(dshHome, file))) assets.push({ name: 'diaries/' + file, source: path.join(dshHome, file), kind: 'text' });
}
const result = await snapshotAssets({ destination: path.resolve(destination),
  sourceRoots: [path.resolve(root), dshHome], assets,
  configuration: { activeRole: inventory.configuration?.activeRole,
    observedRoleLimit: inventory.configuration?.roleMaxInjectChars,
    observedPanelRoleBudget: inventory.configuration?.panelRoleBudget,
    observedPanelRoleMaxChars: inventory.configuration?.panelRoleMaxChars,
    mode: inventory.configuration?.mode }
});
console.log(JSON.stringify({ status: result.status, destination: path.resolve(destination), assets: result.assets.length,
  bytes: result.assets.reduce((n, a) => n + a.bytes, 0), databaseChecks: result.assets.filter(a => a.kind === 'sqlite').map(a => ({ name: a.name, integrity: a.validation.integrity })) }, null, 2));
