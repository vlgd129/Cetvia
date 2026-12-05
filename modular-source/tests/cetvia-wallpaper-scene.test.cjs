const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const { afterEach, test } = require('node:test')
const {
  createWallpaperSceneHost,
  resolveWallpaperEngineExecutable,
  validateSceneProject,
} = require('../electron/cetvia-wallpaper-scene.cjs')

const temporaryFolders = []

async function temporaryFolder() {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), 'cetvia-scene-test-'))
  temporaryFolders.push(folder)
  return folder
}

async function createProject(folder, type = 'scene') {
  const projectFolder = path.join(folder, '3287715210')
  await fs.mkdir(projectFolder, { recursive: true })
  await fs.writeFile(path.join(projectFolder, 'project.json'), JSON.stringify({
    type,
    title: '发光少女 4K动态壁纸',
  }))
  return projectFolder
}

afterEach(async () => {
  await Promise.all(temporaryFolders.splice(0).map(folder => fs.rm(folder, { recursive: true, force: true })))
})

test('opens a native Scene through Wallpaper Engine CLI and returns its capture title', async () => {
  const folder = await temporaryFolder()
  const projectFolder = await createProject(folder)
  const engine = path.join(folder, 'wallpaper64.exe')
  await fs.writeFile(engine, 'test executable placeholder')
  const calls = []
  const host = createWallpaperSceneHost({
    enginePath: engine,
    width: 1600,
    height: 900,
    position: () => ({ x: 2570, y: 1450 }),
    invoke: async (program, args) => calls.push({ program, args }),
  })

  const opened = await host.open(projectFolder)

  assert.match(opened.windowName, /^Cetvia-Scene-[0-9a-f-]{36}$/)
  assert.equal(host.windowName, opened.windowName)
  assert.equal(opened.projectPath, path.join(projectFolder, 'project.json'))
  assert.deepEqual(calls[0], {
    program: engine,
    args: [
      '-control', 'openWallpaper',
      '-file', path.join(projectFolder, 'project.json'),
      '-playInWindow', opened.windowName,
      '-width', '1600',
      '-height', '900',
      '-x', '2570',
      '-y', '1450',
      '-borderless',
    ],
  })

  assert.equal(await host.close(), opened.windowName)
  assert.deepEqual(calls[1], {
    program: engine,
    args: ['-control', 'closeWallpaper', '-location', opened.windowName],
  })
  assert.equal(host.windowName, null)
})

test('rejects Workshop projects that are not scenes before invoking Wallpaper Engine', async () => {
  const folder = await temporaryFolder()
  const projectFolder = await createProject(folder, 'application')
  let invoked = false
  const host = createWallpaperSceneHost({
    enginePath: path.join(folder, 'wallpaper64.exe'),
    invoke: async () => { invoked = true },
  })

  await assert.rejects(host.open(projectFolder), /不是 Wallpaper Engine Scene/)
  assert.equal(invoked, false)
  assert.equal(host.windowName, null)
})

test('only backgrounds the capture handle for the current named pop-out', async () => {
  const folder = await temporaryFolder()
  const project = await createProject(folder)
  const engine = path.join(folder, 'wallpaper64.exe')
  const helper = path.join(folder, 'windows-desktop.exe')
  await fs.writeFile(engine, '')
  const calls = []
  const host = createWallpaperSceneHost({
    enginePath: engine, desktopHelper: helper,
    invoke: async (program, args) => calls.push({ program, args }),
  })
  const { windowName } = await host.open(project)
  await assert.rejects(host.background('another-window', 'window:1234:0'), /窗口已更改/)
  await assert.rejects(host.background(windowName, 'screen:1234:0'), /无法识别/)
  await host.background(windowName, 'window:1234:0')
  assert.deepEqual(calls[1], { program: helper, args: ['background-scene', windowName, '1234', engine] })
  await host.close()
  await assert.rejects(host.background(windowName, 'window:1234:0'), /窗口已更改/)
  assert.equal(calls.length, 3)
})

test('clears active host state if the close command fails', async () => {
  const folder = await temporaryFolder()
  const projectFolder = await createProject(folder)
  const engine = path.join(folder, 'wallpaper64.exe')
  await fs.writeFile(engine, 'test executable placeholder')
  let failClose = false
  const host = createWallpaperSceneHost({
    enginePath: engine,
    invoke: async (_program, args) => {
      if (failClose && args[1] === 'closeWallpaper') throw new Error('engine unavailable')
    },
  })

  const opened = await host.open(projectFolder)
  failClose = true
  await assert.rejects(host.close(), /engine unavailable/)
  assert.equal(host.windowName, null)
  assert.notEqual(opened.windowName, null)
})

test('does not infer an executable from an imported Workshop project path', async () => {
  const folder = await temporaryFolder()
  const projectFolder = path.join(folder, 'steamapps', 'workshop', 'content', '431960', '3287715210')
  const engine = path.join(folder, 'steamapps', 'common', 'wallpaper_engine', 'wallpaper64.exe')
  await fs.mkdir(projectFolder, { recursive: true })
  await fs.mkdir(path.dirname(engine), { recursive: true })
  await fs.writeFile(engine, 'test executable placeholder')

  await assert.rejects(resolveWallpaperEngineExecutable({
    env: { SystemRoot: path.join(folder, 'empty-system-root') },
  }), /找不到 Wallpaper Engine/)
  assert.ok(await fs.stat(engine))
  assert.ok(await fs.stat(projectFolder))
})

test('validates the expected native scene project descriptor', async () => {
  const folder = await temporaryFolder()
  const projectFolder = await createProject(folder)
  const scene = await validateSceneProject(projectFolder)

  assert.equal(scene.folder, projectFolder)
  assert.equal(scene.projectPath, path.join(projectFolder, 'project.json'))
  assert.equal(scene.title, '发光少女 4K动态壁纸')
})

test('applies raw Wallpaper Engine JSON only to the currently owned pop-out', async () => {
  const folder = await temporaryFolder()
  const projectFolder = await createProject(folder)
  const engine = path.join(folder, 'wallpaper64.exe')
  await fs.writeFile(engine, '')
  const calls = []
  const host = createWallpaperSceneHost({enginePath:engine, invoke:async (...args) => calls.push(args)})
  const {windowName} = await host.open(projectFolder)
  const patch = {color:'1 0 0', hdr:false, glow:0.75, label:'鲸 "星" )~END\n 颜色'}
  await assert.rejects(host.applyProperties('', patch), /窗口已更改/)
  await host.applyProperties(windowName, patch)
  assert.equal(calls.length, 2)
  const [program, args, opts] = calls[1]
  assert.equal(program, engine)
  assert.deepEqual(args.slice(0, -1), ['-control', 'applyProperties', '-location', windowName, '-properties'])
  const payload = args.at(-1)
  assert.ok(payload.startsWith('RAW~(') && payload.endsWith(')~END'))
  const json = payload.slice(5, -5)
  assert.ok(!json.includes(')~END') && !json.includes(' '))
  assert.deepEqual(JSON.parse(json), patch)
  assert.deepEqual(opts, {windowsVerbatimArguments:true})
  const many = Object.fromEntries(Array.from({length:9}, (_, n) => ['text' + n, '星'.repeat(4000)]))
  await host.applyProperties(windowName, many)
  const recovered = {}
  for (const [_program, args] of calls.slice(2)) {
    assert.ok(args.at(-1).length < 30100)
    assert.equal(args[3], windowName)
    Object.assign(recovered, JSON.parse(args.at(-1).slice(5, -5)))
  }
  assert.deepEqual(recovered, many)
  await host.close()
  await assert.rejects(host.applyProperties(windowName, patch), /窗口已更改/)
  assert.equal(calls.length, 5)
})
