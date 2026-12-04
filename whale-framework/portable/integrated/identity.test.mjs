import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rename, rmdir, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { buildIdentityContext, createIdentityReader, findCompactSnapshot, selectIdentity } from './identity.mjs';

async function fixture(t) {
  const directories = [];
  const files = [];
  const root = await mkdtemp(path.join(os.tmpdir(), 'whale-identity-'));
  directories.push(root);
  t.after(async () => {
    await Promise.all(files.map(file => unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error; })));
    for (const directory of directories.reverse()) await rmdir(directory);
  });
  const makeDir = async key => {
    const dir = path.join(root, ...key.split('/'));
    await mkdir(dir);
    directories.push(dir);
    return dir;
  };
  const rememberFile = key => {
    const file = path.join(root, ...key.split('/'));
    files.push(file);
    return file;
  };
  const put = async (key, payload) => {
    const file = rememberFile(key);
    await writeFile(file, payload);
    return file;
  };
  const bridgeRoot = await makeDir('bridge');
  await makeDir('bridge/state');
  await makeDir('bridge/roles');
  await makeDir('bridge/memory');
  const state = await put('bridge/state/current-role.json', JSON.stringify({ role: '小鲸', mode: 'active' }));
  const note = await put('bridge/memory/memory.md', '只读的主人记忆本');
  await put('bridge/roles/小鲸.md', '现有小鲸人格');
  return { root, bridgeRoot, state, note, makeDir, put, rememberFile };
}

const opts = { skip: process.platform !== 'win32' || !/^d:[\\/]/i.test(os.tmpdir()) };

test('rereads the selected live persona and notebook without creating a database', opts, async t => {
  const { bridgeRoot, state, note, put } = await fixture(t);
  const reader = createIdentityReader({ bridgeRoot });
  t.after(() => reader.close());
  const first = await reader.read('你好');
  assert.deepEqual(first, { persona: '现有小鲸人格', notebook: '只读的主人记忆本', recall: [] });
  const context = buildIdentityContext(first);
  assert.match(context, /只读背景/);
  assert.match(context, /现有小鲸人格/);
  await put('bridge/roles/海蓝.md', '替换后的人格文档');
  await writeFile(state, JSON.stringify({ role: '海蓝' }));
  await writeFile(note, '🐋'.repeat(5000) + '🐋1234');
  const second = await reader.read('你好');
  assert.equal(second.persona, '替换后的人格文档');
  assert.ok(second.notebook.isWellFormed());
  assert.match(second.notebook, /以下内容省略/);
  await reader.close();
  await assert.rejects(reader.read('你好'), { code: 'IDENTITY_READER_CLOSED' });
});

test('rejects role traversal, non-D drives, oversized and invalid UTF-8 sources', opts, async t => {
  const { bridgeRoot, state, note } = await fixture(t);
  assert.throws(() => createIdentityReader({ bridgeRoot: 'C:\\fixture\\bridge' }), { code: 'IDENTITY_D_PATH_REQUIRED' });
  assert.throws(() => createIdentityReader({ bridgeRoot, snapshotRoot: path.join(bridgeRoot, 'memory') }),
    { code: 'IDENTITY_SNAPSHOT_INVALID' });
  const reader = createIdentityReader({ bridgeRoot });
  t.after(() => reader.close());
  for (const role of ['../../secret', 'nul', 'README']) {
    await writeFile(state, JSON.stringify({ role }));
    await assert.rejects(reader.read('你好'), { code: 'IDENTITY_UNAVAILABLE' });
  }
  await writeFile(state, JSON.stringify({ role: '小鲸' }));
  for (const contents of [Buffer.from([0xff]), Buffer.alloc(256 * 1024 + 1)]) {
    await writeFile(note, contents);
    await assert.rejects(reader.read('你好'), { code: 'IDENTITY_UNAVAILABLE' });
  }
});

test('rejects a redirected role directory', opts, async t => {
  const { root, bridgeRoot } = await fixture(t);
  const roles = path.join(bridgeRoot, 'roles');
  const moved = path.join(root, 'other-roles');
  await rename(roles, moved);
  try {
    await symlink(moved, roles, 'junction');
    try {
      const reader = createIdentityReader({ bridgeRoot });
      await assert.rejects(reader.read('你好'), { code: 'IDENTITY_UNAVAILABLE' });
      await reader.close();
    } finally { await unlink(roles); }
  } finally { await rename(moved, roles); }
});

test('reads a compact persona and rejects sources that overlap package data', opts, async t => {
  const { root, bridgeRoot, makeDir, put } = await fixture(t);
  const local = await makeDir('local');
  const compact = await makeDir('compact');
  await put('compact/persona.md', '合成人格');
  assert.equal(await findCompactSnapshot(compact), undefined);
  const { identity, sessionNamespace } = selectIdentity(local, { bridgeRoot: compact });
  try {
    assert.match(sessionNamespace, /^whale-[a-f0-9]{32}$/);
    assert.deepEqual(await identity.read(''), { persona: '合成人格', notebook: '', recall: [] });
  } finally { await identity.close(); }
  assert.deepEqual(selectIdentity(local, null), { identity: null, sessionNamespace: 'blank' });
  assert.throws(() => selectIdentity(local, { bridgeRoot: root }), { code: 'IDENTITY_LOCAL_OVERLAP' });
  assert.throws(() => selectIdentity(local, { bridgeRoot, snapshotRoot: local }), { code: 'IDENTITY_LOCAL_OVERLAP' });
});

test('opens an existing verified snapshot only for owner recall and refuses live sidecars', opts, async t => {
  const { bridgeRoot, makeDir, put, rememberFile } = await fixture(t);
  const snapshotRoot = await makeDir('snapshot');
  await makeDir('snapshot/memory');
  await makeDir('snapshot/personas');
  const meow = new DatabaseSync(rememberFile('snapshot/memory/meow.db'));
  for (const table of ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']) {
    meow.exec('CREATE TABLE ' + table + ' (id INTEGER PRIMARY KEY, content TEXT, status TEXT, importance INTEGER)');
  }
  meow.exec("INSERT INTO fact VALUES(1,'我们约好春天看海','active',3)");
  meow.close();
  const starmap = new DatabaseSync(rememberFile('snapshot/memory/starmap.db'));
  starmap.exec("CREATE TABLE memories (id INTEGER PRIMARY KEY, scope TEXT, content TEXT, importance INTEGER);" +
    "INSERT INTO memories VALUES(1,'group:1','群里的看海秘密',5),(2,'owner','旧线索是去看海',2)");
  starmap.close();
  const role = await put('snapshot/personas/旧小鲸.md', '快照角色，不应覆盖现有人格');
  const note = await put('snapshot/memory/notebook.md', '快照记忆本，不应覆盖现有记忆本');
  const assets = await Promise.all([
    ['personas/旧小鲸.md', role, 'text'], ['memory/notebook.md', note, 'text'],
    ['memory/meow.db', path.join(snapshotRoot, 'memory/meow.db'), 'sqlite'],
    ['memory/starmap.db', path.join(snapshotRoot, 'memory/starmap.db'), 'sqlite']
  ].map(async ([name, file, kind]) => ({ name, kind, sha256: createHash('sha256').update(await readFile(file)).digest('hex') })));
  await put('snapshot/manifest.json', JSON.stringify({ schemaVersion: 1, status: 'complete', configuration: { activeRole: '旧小鲸' }, assets }));
  const reader = createIdentityReader({ bridgeRoot, snapshotRoot });
  try {
    const view = await reader.read('看海');
    assert.equal(view.persona, '现有小鲸人格');
    assert.equal(view.notebook, '只读的主人记忆本');
    assert.deepEqual(view.recall.map(hit => hit.content).sort(), ['我们约好春天看海', '旧线索是去看海'].sort());
    assert.match(buildIdentityContext(view), /待核对线索/);
  } finally { await reader.close(); }
  await put('snapshot/memory/meow.db-wal', '');
  const refused = createIdentityReader({ bridgeRoot, snapshotRoot });
  try { await assert.rejects(refused.read('看海'), { code: 'IDENTITY_SNAPSHOT_UNAVAILABLE' }); }
  finally { await refused.close(); }
});
