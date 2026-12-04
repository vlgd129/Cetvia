import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { Script } from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { get } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { createCetviaMemory } from '../memory.mjs';
import { readStarmapMemory } from './starmap-memory.mjs';
import { startStarmapServer } from './starmap-serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const parent = process.env.CETVIA_TEST_TEMP || path.resolve(here, '../../.test-temp');
async function fixture(t) {
  await mkdir(parent, { recursive: true });
  const root = await mkdtemp(path.join(parent, 'starmap-026-'));
  const local = path.join(root, 'local');
  await mkdir(local);
  const memory = createCetviaMemory({ local });
  const service = { root, local, memory, dbPath: path.join(local, 'memory.db'), server: null };
  t.after(async () => {
    await service.server?.close();
    memory.close();
    assert.match(path.relative(parent, root), /^starmap-026-[^\\/]+$/);
    await rm(root, { recursive: true, force: true });
  });
  return service;
}
const digest = async file => createHash('sha256').update(await readFile(file)).digest('hex');

test('the bundled star chart reads all seven memory layers without changing schema or bytes', async t => {
  const f = await fixture(t);
  f.memory.setEnabled(true);
  for (const level of ['soul', 'user', 'project', 'fact', 'lesson', 'topic', 'rules']) {
    f.memory.remember({ level, content: '合成星图 ' + level, ...(level === 'project' ? { project: '验收项目' } : {}) });
  }
  const before = await digest(f.dbPath);
  const view = readStarmapMemory(f.dbPath);
  assert.equal(view.memories.length, 7);
  assert.equal(new Set(view.memories.map(row => row.level)).size, 7);
  assert.equal(view.stats.memories, 7);
  assert.equal(view.messages.length, 0);
  assert.equal(await digest(f.dbPath), before);
  const db = new DatabaseSync(f.dbPath, { readOnly: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM sqlite_schema WHERE name IN ('memories','messages','entities','memory_vectors')").get().n, 0);
    assert.equal(db.prepare('PRAGMA application_id').get().application_id, 0x4354564d);
  } finally { db.close(); }
});

test('disabled local memory returns an empty chart and enabling it exposes new records without restarting', async t => {
  const f = await fixture(t);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const origin = new URL(f.server.url).origin;
  const json = async route => fetch(origin + route).then(response => response.json());
  assert.equal((await json('/api/starmap/view')).enabled, false);
  f.memory.setEnabled(true);
  f.memory.remember({ level: 'fact', content: '隔离新增事实' });
  assert.equal((await json('/api/starmap/view')).memories[0].content, '隔离新增事实');
  assert.equal((await json('/api/starmap/entities')).entities.length, 1);
  assert.equal((await json('/api/starmap/entities?scope=owner&name=' + encodeURIComponent('事实'))).entity.name, '事实');
});

test('catalog pages expose every active star, global categories, search of full text, and exact details', async t => {
  const f = await fixture(t);
  f.memory.setEnabled(true);
  const db = new DatabaseSync(f.dbPath);
  try {
    const insert = db.prepare('INSERT INTO fact(id,title,content,created_at,updated_at,project) VALUES (?,?,?,?,?,?)');
    db.exec('BEGIN');
    for (let i = 0; i < 2101; i++) {
      insert.run('star-' + i, '星图记录 ' + i, '合成记忆 ' + i, i + 1, i + 1, '核对星群');
    }
    db.exec('COMMIT');
  } finally { db.close(); }
  const body = '星光😀'.repeat(150) + ' A₁ 星云索引词，正文最后一行。';
  const entry = f.memory.remember({ level: 'project', title: '银河计划', project: '海岸项目', content: body });
  const before = await digest(f.dbPath);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const origin = new URL(f.server.url).origin;
  const json = async route => fetch(origin + route).then(response => response.json());
  const catalogue = '/api/starmap/view?catalog=1';
  const ids = new Set();
  let offset = 0;
  let revision;
  let preview;
  while (offset !== null) {
    const { ok, memories, stats, page } = await json(catalogue + '&limit=500&offset=' + offset);
    assert.equal(ok, true);
    revision ??= page.revision;
    assert.equal(page.revision, revision);
    assert.equal(page.total, 2102);
    assert.equal(stats.memories, 2102);
    assert.equal(stats.categories.fact, 2101);
    assert.equal(stats.categories.project, 1);
    assert.equal(stats.categories.lesson, 0);
    assert.ok(memories.length > 0 && memories.length <= 500);
    for (const memory of memories) {
      assert.ok(!ids.has(memory.id));
      ids.add(memory.id);
      if (memory.id === 'project:' + entry.id) preview = memory;
    }
    offset = page.nextOffset;
  }
  assert.equal(ids.size, 2102);
  assert.equal(preview.hasMoreContent, true);
  assert.equal(Array.from(preview.content).length, 240);
  assert.ok(!preview.content.includes('星云索引词'));
  assert.equal(preview.subject, '海岸项目');
  const search = await json(catalogue + '&q=' + encodeURIComponent('银河计划 海岸 Ａ1 星云索引词'));
  assert.equal(search.page.total, 1);
  assert.equal(search.stats.memories, 2102);
  assert.deepEqual(search.memories, [preview]);
  assert.equal(search.page.revision, revision);
  const missingPage = await json(catalogue + '&offset=3000&q=' + encodeURIComponent('星云索引词'));
  assert.equal(missingPage.page.total, 1);
  assert.deepEqual(missingPage.memories, []);
  assert.equal((await json(catalogue + '&q=' + encodeURIComponent("星云索引词 ' OR 1=1"))).page.total, 0);
  const detail = await json('/api/starmap/memory?id=' + encodeURIComponent(preview.id));
  assert.equal(detail.memory.content, body);
  assert.ok(!Object.hasOwn(detail.memory, 'hasMoreContent'));
  assert.equal((await fetch(origin + '/api/starmap/memory?id=project:missing')).status, 404);
  assert.equal((await fetch(origin + catalogue + '&offset=-1')).status, 400);
  assert.equal((await fetch(origin + catalogue + '&offset=1e6')).status, 400);
  assert.equal((await fetch(origin + catalogue + '&q=' + 'x'.repeat(151))).status, 400);
  assert.equal((await json('/api/starmap/entities?name=' + encodeURIComponent('核对星群'))).entity.fact_count, 2101);
  assert.equal((await json('/api/starmap/view')).memories.length, 500);
  assert.equal(await digest(f.dbPath), before);
});

test('an unchanged catalog poll transfers no stars; append, edit, delete, and disable change its revision', async t => {
  const f = await fixture(t);
  f.memory.setEnabled(true);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const origin = new URL(f.server.url).origin;
  const request = async (revision = '') => fetch(origin + '/api/starmap/view?catalog=1&revision=' + encodeURIComponent(revision))
    .then(response => response.json());
  const initial = await request();
  assert.equal(initial.page.total, 0);
  assert.equal((await request(initial.page.revision)).unchanged, true);
  const row = f.memory.remember({ level: 'fact', content: '新增星辰' });
  const appended = await request(initial.page.revision);
  assert.notEqual(appended.page.revision, initial.page.revision);
  assert.equal(appended.memories[0].content, '新增星辰');
  const unchanged = await request(appended.page.revision);
  assert.equal(unchanged.unchanged, true);
  assert.deepEqual(unchanged.memories, []);
  f.memory.update({ level: 'fact', id: row.id, content: '即时修改星辰' });
  const edited = await request(appended.page.revision);
  assert.notEqual(edited.page.revision, appended.page.revision);
  assert.equal(edited.memories[0].content, '即时修改星辰');
  f.memory.remove({ level: 'fact', ids: [row.id] });
  const removed = await request(edited.page.revision);
  assert.notEqual(removed.page.revision, edited.page.revision);
  assert.equal(removed.page.total, 0);
  f.memory.setEnabled(false);
  const disabled = await request(removed.page.revision);
  assert.notEqual(disabled.page.revision, removed.page.revision);
  assert.equal(disabled.enabled, false);
});

test('all bundled pages and health are served locally; foreign hosts and writes are rejected', async t => {
  const f = await fixture(t);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const origin = new URL(f.server.url).origin;
  const health = await fetch(origin + '/healthz').then(response => response.json());
  assert.equal(health.product, 'CetviaStarmap');
  assert.equal(health.dbPath, f.dbPath);
  const image = await fetch(origin + '/starmap/assets/deep-sky.webp');
  assert.equal(image.status, 200);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  const bytes = Buffer.from(await image.arrayBuffer());
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP');
  for (const route of ['/starmap', '/starmap/star', '/starmap/galaxy', '/starmap/galaxy-old']) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /text\/html/);
    assert.ok((await response.text()).includes('<html'));
  }
  const foreignStatus = await new Promise((resolve, reject) => {
    get(origin + '/healthz', { headers: { host: 'foreign.invalid' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
  });
  assert.equal(foreignStatus, 403);
  assert.equal((await fetch(origin + '/api/starmap/view', { method: 'POST' })).status, 405);
  assert.equal((await fetch(origin + '/unknown')).status, 404);
  assert.equal((await fetch(origin + '/starmap/assets/workshop-wallpaper.html')).status, 404);
  assert.equal((await fetch(origin + '/starmap/assets/workshop-poster')).status, 404);
  assert.match(await fetch(origin + '/starmap/galaxy').then(response => response.text()),
    /<img id="skyPhoto" src="\/starmap\/assets\/deep-sky.webp"/);
});

test('the local Workshop wallpaper is enabled only as an isolated background', async t => {
  const f = await fixture(t);
  const poster = await readFile(path.join(here, 'deep-sky.webp'));
  const wallpaper = '<!doctype html><img id="bg" src="data:image/webp;base64,' + poster.toString('base64') + '">';
  await writeFile(path.join(f.local, 'starmap-wallpaper.html'), wallpaper);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const origin = new URL(f.server.url).origin;
  const galaxy = await fetch(origin + '/starmap/galaxy');
  assert.match(galaxy.headers.get('content-security-policy'), /frame-src 'self'/);
  const page = await galaxy.text();
  assert.match(page, /<iframe id="workshopWallpaper"[^>]*sandbox="allow-scripts"/);
  assert.match(page, /<img id="workshopPoster" src="\/starmap\/assets\/workshop-poster"/);
  assert.doesNotMatch(page, /<img[^>]*\ssrc="\/starmap\/assets\/deep-sky.webp"/);
  const still = await fetch(origin + '/starmap/assets/workshop-poster');
  assert.equal(still.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await still.arrayBuffer()), poster);
  const asset = await fetch(origin + '/starmap/assets/workshop-wallpaper.html');
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get('content-security-policy'), /default-src 'none'.*sandbox allow-scripts/);
  assert.equal(await asset.text(), wallpaper);
});

test('a Workshop scene without an embedded WebP starts with a neutral background', async t => {
  const f = await fixture(t);
  const wallpaper = '<img id="bg" src="data:image/webp;base64,SGVsbG8="><title>Workshop fixture</title>';
  await writeFile(path.join(f.local, 'starmap-wallpaper.html'), wallpaper);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const origin = new URL(f.server.url).origin;
  const page = await fetch(origin + '/starmap/galaxy').then(response => response.text());
  assert.match(page, /<body data-workshop>/);
  assert.match(page, /<iframe id="workshopWallpaper"/);
  assert.doesNotMatch(page, /<img id="workshopPoster"|<img[^>]*\ssrc="\/starmap\/assets\/deep-sky.webp"/);
  assert.equal((await fetch(origin + '/starmap/assets/workshop-poster')).status, 404);
});

test('an incompatible database is refused without creating or migrating any tables', async t => {
  const f = await fixture(t);
  f.memory.close();
  const db = new DatabaseSync(f.dbPath);
  db.exec('PRAGMA application_id=123');
  db.close();
  const before = await digest(f.dbPath);
  assert.throws(() => readStarmapMemory(f.dbPath), /CETVIA_STARMAP_DATABASE_INCOMPATIBLE/);
  await assert.rejects(startStarmapServer({ port: 0, dbPath: f.dbPath }), /CETVIA_STARMAP_DATABASE_INCOMPATIBLE/);
  assert.equal(await digest(f.dbPath), before);
});

test('star chart UI labels use the local profile while missing or old fields default to companion', async t => {
  const f = await fixture(t);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const origin = new URL(f.server.url).origin;
  const profileFile = path.join(f.local, 'cetvia-profile.json');
  const page = async route => fetch(origin + route).then(response => response.text());
  assert.match(await page('/starmap/galaxy'), /<title>记忆星图 · 伙伴<\/title>/);
  for (const value of [{ subtitle: '旧配置' }, { name: '   ' }, { name: 123 }, []]) {
    await writeFile(profileFile, JSON.stringify(value));
    assert.match(await page('/starmap/galaxy'), /<title>记忆星图 · 伙伴<\/title>/);
  }
  await writeFile(profileFile, JSON.stringify({ name: '澄海' }));
  const galaxy = await page('/starmap/galaxy');
  assert.match(galaxy, /<title>记忆星图 · 澄海<\/title>/);
  assert.match(galaxy, /澄海 · 记忆宇宙/);
  assert.ok(galaxy.includes('name:"cetvia:profile-companion"') && galaxy.includes('idx("cetvia:profile-companion")'));
  assert.ok(galaxy.includes('core.name==="cetvia:profile-companion"?"澄海":core.name'));
  await writeFile(profileFile, JSON.stringify({ name: '星河' }));
  assert.match(await page('/starmap/galaxy'), /<title>记忆星图 · 星河<\/title>/);
});

test('profile names cannot close HTML or script contexts and do not change stored memories', async t => {
  const f = await fixture(t);
  f.memory.setEnabled(true);
  f.memory.remember({ level: 'fact', content: '小鲸是这段原始记忆的文字，显示名设置不应改写。' });
  const before = await digest(f.dbPath);
  const name = `澄'\"<&>\\$&</script><script>globalThis.bad=true</script>\u2028海`;
  await writeFile(path.join(f.local, 'cetvia-profile.json'), JSON.stringify({ name }));
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const origin = new URL(f.server.url).origin;
  for (const route of ['/starmap', '/starmap/star', '/starmap/galaxy', '/starmap/galaxy-old']) {
    const response = await fetch(origin + route);
    assert.equal(response.status, 200);
    const page = await response.text();
    assert.ok(page.includes('澄&#39;&quot;&lt;&amp;&gt;\\$&amp;'));
    assert.ok(page.includes('&lt;/script&gt;&lt;script&gt;globalThis.bad=true&lt;/script&gt;'));
    assert.ok(!page.includes('<script>globalThis.bad=true</script>'));
    const scripts = [...page.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)];
    assert.equal(scripts.length, 1, route);
    for (const match of scripts) assert.doesNotThrow(() => new Script(match[1]), route);
    if (route === '/starmap/galaxy') {
      assert.ok(scripts[0][1].includes('\\u003c/script\\u003e'));
      assert.ok(scripts[0][1].includes('\\u2028'));
    }
  }
  const view = await fetch(origin + '/api/starmap/view').then(response => response.json());
  assert.equal(view.memories[0].content, '小鲸是这段原始记忆的文字，显示名设置不应改写。');
  assert.equal(await digest(f.dbPath), before);
});

test('invalid or oversized profile data uses the default without failing star chart requests', async t => {
  const f = await fixture(t);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  const url = new URL(f.server.url);
  for (const raw of ['{', JSON.stringify({ name: 'x'.repeat(20 * 1024) })]) {
    await writeFile(path.join(f.local, 'cetvia-profile.json'), raw);
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /<title>记忆星图 · 伙伴<\/title>/);
  }
});

test('a companion named like another core keeps the three body identities distinct', async t => {
  const f = await fixture(t);
  f.server = await startStarmapServer({ port: 0, dbPath: f.dbPath });
  for (const name of ['主人', '电脑']) {
    await writeFile(path.join(f.local, 'cetvia-profile.json'), JSON.stringify({ name }));
    const page = await fetch(f.server.url).then(response => response.text());
    const reset = page.match(/function resetThreeBody\(\)\{[\s\S]+?(?=function stepThreeBody\()/)?.[0];
    assert.ok(reset);
    const G = {};
    new Script(reset + ';resetThreeBody();').runInNewContext({ G, performance: { now: () => 0 }, Math });
    assert.deepEqual(Array.from(G.coreBodies, core => core.name), ['主人', 'cetvia:profile-companion', '电脑']);
    assert.equal(new Set(G.coreBodies.map(core => core.name)).size, 3);
    assert.ok(page.includes('core.name==="cetvia:profile-companion"?' + JSON.stringify(name) + ':core.name'));
  }
});
