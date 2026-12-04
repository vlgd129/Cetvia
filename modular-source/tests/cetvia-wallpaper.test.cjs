const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const test = require('node:test')
const { createWallpaperStore } = require('../electron/cetvia-wallpaper.cjs')

const gif = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64')
const video = Buffer.from('000000186674797069736f6d0000000069736f6d6d703432000000086d646174', 'hex')
async function fixture(t) {
  const parent = process.env.CETVIA_TEST_TEMP || path.resolve(__dirname, '../.test-temp')
  await fs.mkdir(parent, { recursive:true })
  const root = await fs.mkdtemp(path.join(parent, 'wallpaper-'))
  t.after(async () => {
    assert.match(path.relative(parent, root), /^wallpaper-[^\\/]+$/)
    await fs.rm(root, {recursive:true, force:true})
  })
  const storeRoot = path.join(root, 'wallpapers')
  const store = createWallpaperStore(storeRoot)
  const project = path.join(root, 'workshop')
  await fs.mkdir(project)
  const metadata = value => fs.writeFile(path.join(project, 'project.json'), JSON.stringify(value))
  return {root, storeRoot, store, project, metadata}
}

test('images are stored as local copies, survive reopening and lose access when reset', async t => {
  const {root, storeRoot, store} = await fixture(t)
  assert.equal(await store.current(), null)
  const input = path.join(root, '天空 图.GIF')
  await fs.writeFile(input, gif)
  const selected = await store.importMedia(input)
  assert.equal(selected.kind, 'image')
  assert.equal(selected.source, 'file')
  assert.equal(selected.name, '天空 图.GIF')
  await fs.unlink(input)
  const copy = await store.resolveAsset(selected.url)
  assert.deepEqual(await fs.readFile(copy.path), gif)
  assert.equal(copy.mime, 'image/gif')
  assert.deepEqual(await createWallpaperStore(storeRoot).current(), selected)
  assert.equal(await store.resolveAsset(selected.url + '.txt'), null)
  assert.equal(await store.reset(), null)
  assert.equal(await store.resolveAsset(selected.url), null)
  assert.equal(await createWallpaperStore(storeRoot).current(), null)
})

test('Workshop web assets keep their names, relative hierarchy, MIME and exact bytes', async t => {
  const {store, project, metadata} = await fixture(t)
  await fs.mkdir(path.join(project, 'page/js'), {recursive:true})
  await fs.writeFile(path.join(project, 'page/入口.html'), '<script src="js/main.js"></script>')
  await fs.writeFile(path.join(project, 'page/js/main.js'), 'document.title="ok"')
  await fs.writeFile(path.join(project, '本机.exe'), 'ignored')
  await metadata({type:'web', title:'深海鲸', file:'page/入口.html'})
  const selected = await store.importWorkshop(project)
  assert.equal(selected.kind, 'web')
  assert.equal(selected.source, 'workshop')
  assert.equal(selected.name, '深海鲸')
  assert.equal((await store.resolveAsset(selected.url)).mime, 'text/html')
  const script = await store.resolveAsset(new URL('js/main.js?v=1', selected.url))
  assert.equal(script.mime, 'text/javascript')
  assert.equal(await fs.readFile(script.path, 'utf8'), 'document.title="ok"')
  assert.equal(await store.resolveAsset(new URL('/本机.exe', selected.url)), null)
  assert.equal(await store.resolveAsset(new URL('/selection.json', selected.url)), null)
  assert.equal(await store.resolveAsset(new URL('/page%2fjs/main.js', selected.url)), null)
})

test('video projects retain their video without importing unrelated project files', async t => {
  const {store, project, metadata} = await fixture(t)
  await fs.writeFile(path.join(project, 'star.mp4'), video)
  await metadata({type:'video', file:'star.mp4', title:'银河'})
  const first = await store.importWorkshop(project)
  assert.equal(first.kind, 'video')
  assert.equal(first.source, 'workshop')
  const asset = await store.resolveAsset(first.url)
  assert.equal(asset.mime, 'video/mp4')
  assert.equal(asset.size, video.length)
  const direct = await store.importMedia(path.join(project, 'star.mp4'))
  assert.equal(direct.kind, 'video')
  assert.equal(await store.resolveAsset(first.url), null)
})

test('native scenes retain their Workshop project and use a preview only as a fallback', async t => {
  const {store, project, metadata} = await fixture(t)
  await fs.writeFile(path.join(project, 'scene.pkg'), Buffer.from('PKGV0021'))
  await fs.writeFile(path.join(project, 'preview.gif'), gif)
  await fs.writeFile(path.join(project, 'fake.mp4'), 'unsupported image')
  await metadata({type:'scene', file:'scene.json', preview:'preview.gif'})
  const scene = await store.importWorkshop(project)
  assert.equal(scene.source, 'workshop')
  assert.equal(scene.kind, 'scene')
  assert.equal(scene.name, path.basename(project))
  assert.equal(await store.sceneProject(scene.id), await fs.realpath(project))
  assert.equal((await store.resolveAsset(scene.url)).mime, 'image/gif')
  const previous = await store.current()
  await fs.unlink(path.join(project, 'preview.gif'))
  await fs.unlink(path.join(project, 'scene.pkg'))
  await assert.rejects(store.importWorkshop(project), /\.pkg/)
  await assert.rejects(store.importMedia(path.join(project, 'fake.mp4')), /不匹配/)
  await metadata({type:'application', file:'app.exe'})
  await assert.rejects(store.importWorkshop(project), /Application/)
  assert.deepEqual(await store.current(), previous)
})

test('native scenes work without a preview image', async t => {
  const {store, project, metadata} = await fixture(t)
  await fs.writeFile(path.join(project, 'scene.pkg'), Buffer.from('PKGV0021'))
  await metadata({type:'scene', file:'scene.json'})
  const scene = await store.importWorkshop(project)
  assert.equal(scene.kind, 'scene')
  assert.equal(scene.url, '')
  assert.equal(await store.sceneProject(scene.id), await fs.realpath(project))
})

test('scene properties on existing selections honor author definitions and survive reimport or reset', async t => {
  const {storeRoot, store, project, metadata} = await fixture(t)
  await metadata({type:'scene', general:{
    localization:{'zh-chs':{ui_rate:'频率'}},
    properties:{
      rate:{type:'slider', text:'ui_rate', min:0, max:1, step:0.1, value:0.22, order:20},
      a:{type:'group', text:'<b>效果</b>', order:1},
      on:{type:'bool', text:'启动', value:true, order:10},
      tint:{type:'color', value:'1 .5 0', order:30},
      custom:{type:'usershortcut', value:'ignore'},
      constructor:{type:'textinput', value:'ignore'},
    },
  }})
  await fs.writeFile(path.join(project, 'scene.pkg'), 'scene')
  const {id} = await store.importWorkshop(project)
  const initial = await store.properties(id)
  assert.deepEqual(initial.definitions.map(def => [def.key, def.label]), [['a','效果'], ['on','启动'], ['rate','频率'], ['tint','tint']])
  assert.deepEqual(initial.values, {on:true, rate:0.22, tint:'1 0.5 0'})
  const applied = []
  const apply = async changed => { applied.push(changed) }
  await Promise.all([store.updateProperties(id, {rate:0.63}, apply), store.updateProperties(id, {on:false}, apply)])
  assert.deepEqual(applied, [{rate:0.6}, {on:false}])
  await assert.rejects(store.updateProperties(id, {rate:2}), /值无效/)
  await assert.rejects(store.updateProperties(id, {on:false, unknown:1}), /未提供/)
  await assert.rejects(store.updateProperties(id, {rate:0.3}, async () => { throw Error('场景错误') }), /场景错误/)
  const actual = await createWallpaperStore(storeRoot).properties(id)
  assert.deepEqual(actual.values, {on:false, rate:0.6, tint:'1 0.5 0'})
  await store.reset()
  const reimported = await store.importWorkshop(project)
  assert.notEqual(id, reimported.id)
  await assert.rejects(store.properties(id), /壁纸已更改/)
  assert.deepEqual((await store.properties(reimported.id)).values, actual.values)
  const restored = await store.updateProperties(reimported.id, null, apply)
  assert.deepEqual(applied.at(-1), {on:true, rate:0.22})
  assert.deepEqual(restored.values, initial.values)
})

test('web projects use their copied properties and keep typed options and per-project preferences', async t => {
  const {root, store, project, metadata} = await fixture(t)
  const spec = {type:'web', file:'index.html', workshopid:'3825980029', general:{properties:{
    mood:{type:'combo', value:0, options:[{label:'休息', value:0},{label:'游动', value:'1'}]},
    title:{type:'textinput', text:'标题', value:'鲸'},
    instructions:{type:'text', text:'<a href="x">提示</a>'},
  }}}
  await metadata(spec)
  await fs.writeFile(path.join(project, 'index.html'), '<html></html>')
  const {id} = await store.importWorkshop(project)
  const other = path.join(root, 'another')
  await fs.mkdir(other)
  await fs.writeFile(path.join(other, 'project.json'), JSON.stringify({...spec, workshopid:'3825980030'}))
  await fs.writeFile(path.join(other, 'index.html'), '<html></html>')
  await assert.rejects(store.updateProperties(id, {mood:1}), /值无效/)
  await fs.unlink(path.join(project, 'project.json'))
  const prefs = await store.updateProperties(id, {mood:'1', title:'星空'})
  assert.deepEqual(prefs.values, {mood:'1', title:'星空'})
  assert.equal(prefs.definitions[2].label, '提示')
  const second = await store.importWorkshop(other)
  assert.deepEqual((await store.properties(second.id)).values, {mood:0, title:'鲸'})
  await metadata(spec)
  const same = await store.importWorkshop(project)
  assert.deepEqual((await store.properties(same.id)).values, prefs.values)
})

test('restores native settings if the persistence rename fails after successful application', async t => {
  const {storeRoot, store, project, metadata} = await fixture(t)
  await metadata({type:'scene', general:{properties:{on:{type:'bool', value:true}}}})
  await fs.writeFile(path.join(project, 'scene.pkg'), 'scene')
  const {id} = await store.importWorkshop(project)
  await store.updateProperties(id, {on:false})
  const pref = (await fs.readdir(storeRoot)).find(name => /^properties-[a-f0-9]{64}\.json$/.test(name))
  const file = path.join(storeRoot, pref)
  const backup = file + '.backup'
  const applied = []
  await assert.rejects(store.updateProperties(id, {on:true}, async values => {
    applied.push(values)
    if (applied.length === 1) {
      await fs.rename(file, backup)
      await fs.mkdir(file)
    }
  }))
  assert.deepEqual(applied, [{on:true}, {on:false}])
  await fs.rmdir(file)
  await fs.rename(backup, file)
  assert.deepEqual((await store.properties(id)).values, {on:false})
  assert.ok(!(await fs.readdir(storeRoot)).some(name => name.endsWith('.tmp')))
})

test('import and resolution reject entries outside the chosen project and linked files', async t => {
  const {root, store, project, metadata} = await fixture(t)
  await fs.writeFile(path.join(root, 'unrelated.gif'), gif)
  await metadata({type:'video', file:'../unrelated.gif'})
  await assert.rejects(store.importWorkshop(project), /路径无效/)
  await metadata({type:'web', file:'index.html'})
  await fs.writeFile(path.join(project, 'index.html'), '<html></html>')
  await fs.link(path.join(root, 'unrelated.gif'), path.join(project, 'linked.gif'))
  await assert.rejects(store.importWorkshop(project), /路径无效/)
  await fs.unlink(path.join(project, 'linked.gif'))
  const linked = path.join(project, 'external')
  await fs.mkdir(path.join(root, 'elsewhere'))
  await fs.symlink(path.join(root, 'elsewhere'), linked, 'junction')
  await assert.rejects(store.importWorkshop(project), /路径无效/)
  await fs.unlink(linked)
  const selected = await store.importWorkshop(project)
  const location = path.dirname((await store.resolveAsset(selected.url)).path)
  await fs.link(path.join(root, 'unrelated.gif'), path.join(location, 'linked.gif'))
  assert.equal(await store.resolveAsset(new URL('/linked.gif', selected.url)), null)
})
