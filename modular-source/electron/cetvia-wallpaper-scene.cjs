const { execFile } = require('node:child_process')
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')

const WINDOW_PREFIX = 'Cetvia-Scene-'
const COMMAND_TIMEOUT_MS = 15000

function execFileAsync(program, args, options = {}) {
  return new Promise((resolve, reject) => {
    execFile(program, args, {
      windowsHide: true,
      timeout: COMMAND_TIMEOUT_MS,
      maxBuffer: 64 * 1024,
      ...options,
    }, (error, stdout, stderr) => {
      if (error) {
        const detail = String(stderr || stdout || '').trim()
        reject(new Error(detail || `Wallpaper Engine command failed: ${error.message}`, { cause: error }))
        return
      }
      resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}

function normalizedPath(value) {
  return path.resolve(value).replace(/[\\/]+$/, '').toLowerCase()
}

async function regularFile(file) {
  try {
    const stat = await fs.lstat(file)
    return stat.isFile() && !stat.isSymbolicLink()
  } catch {
    return false
  }
}

async function readSteamPathFromRegistry(env) {
  if (process.platform !== 'win32') return null

  const registry = path.join(env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe')
  for (const key of ['HKCU\\Software\\Valve\\Steam', 'HKCU\\Software\\WOW6432Node\\Valve\\Steam']) {
    try {
      const { stdout } = await execFileAsync(registry, ['query', key, '/v', 'SteamPath'])
      const match = stdout.match(/^\s*SteamPath\s+REG_\w+\s+(.+?)\s*$/im)
      if (match) return match[1].replace(/\\+/g, path.sep)
    } catch { /* Steam may not be registered in this registry view. */ }
  }
  return null
}

async function steamLibraryRoots(steamRoot) {
  const roots = [steamRoot]
  try {
    const contents = await fs.readFile(path.join(steamRoot, 'steamapps', 'libraryfolders.vdf'), 'utf8')
    const matches = contents.matchAll(/"path"\s+"((?:\\\\.|[^"])*)"/g)
    for (const match of matches) {
      const library = match[1].replace(/\\\\/g, '\\')
      if (path.isAbsolute(library)) roots.push(library)
    }
  } catch { /* An older or incomplete Steam installation may have no library file. */ }
  return roots
}

async function resolveWallpaperEngineExecutable({ enginePath, env = process.env } = {}) {
  const explicitCandidates = []
  if (typeof enginePath === 'string' && enginePath) explicitCandidates.push(path.resolve(enginePath))
  for (const candidate of explicitCandidates) {
    if (await regularFile(candidate)) return candidate
  }

  const candidates = []

  const steamRoots = []
  const addSteamRoot = value => {
    if (typeof value === 'string' && value.trim()) steamRoots.push(path.resolve(value.trim()))
  }

  addSteamRoot(await readSteamPathFromRegistry(env))
  for (const base of [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA]) {
    if (base) addSteamRoot(path.join(base, 'Steam'))
  }

  const uniqueRoots = [...new Map(steamRoots.map(root => [normalizedPath(root), root])).values()]
  for (const root of uniqueRoots) {
    const libraries = await steamLibraryRoots(root)
    for (const library of libraries) {
      candidates.push(path.join(library, 'steamapps', 'common', 'wallpaper_engine', 'wallpaper64.exe'))
      candidates.push(path.join(library, 'steamapps', 'common', 'wallpaper_engine', 'wallpaper32.exe'))
    }
  }

  for (const candidate of candidates) {
    if (await regularFile(candidate)) return path.resolve(candidate)
  }
  throw new Error('找不到 Wallpaper Engine。请安装并启动 Wallpaper Engine 后重试。')
}

async function validateSceneProject(projectFolder) {
  if (typeof projectFolder !== 'string' || !path.isAbsolute(projectFolder)) {
    throw new Error('请选择本机 Wallpaper Engine Workshop Scene 项目目录。')
  }

  const folder = path.resolve(projectFolder)
  let directoryStat
  let projectStat
  try {
    directoryStat = await fs.lstat(folder)
    projectStat = await fs.lstat(path.join(folder, 'project.json'))
  } catch {
    throw new Error('所选目录缺少有效的 project.json。')
  }
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink() ||
      !projectStat.isFile() || projectStat.isSymbolicLink()) {
    throw new Error('Wallpaper Engine Scene 目录或 project.json 无效。')
  }

  const [actualFolder, actualProject] = await Promise.all([
    fs.realpath(folder),
    fs.realpath(path.join(folder, 'project.json')),
  ])
  if (normalizedPath(actualFolder) !== normalizedPath(folder) ||
      normalizedPath(actualProject) !== normalizedPath(path.join(folder, 'project.json'))) {
    throw new Error('Wallpaper Engine Scene 路径不能包含链接或重定向目录。')
  }

  let project
  try {
    const contents = await fs.readFile(actualProject, 'utf8')
    if (Buffer.byteLength(contents, 'utf8') > 1024 * 1024) throw new Error('too large')
    project = JSON.parse(contents.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('Wallpaper Engine project.json 无法读取。')
  }
  if (!project || typeof project !== 'object' || Array.isArray(project) ||
      String(project.type || '').toLowerCase() !== 'scene') {
    throw new Error('此目录不是 Wallpaper Engine Scene 项目。')
  }

  return { folder, projectPath: actualProject, title: typeof project.title === 'string' ? project.title : '' }
}

function validDimension(value, fallback, maximum) {
  return Number.isInteger(value) && value >= 320 && value <= maximum ? value : fallback
}

function propertyPayloads(values) {
  // The engine reads RAW directly from the Windows command line. Encode spaces and
  // closing delimiters as JSON escapes and leave quotes untouched by libuv.
  const pairs = Object.entries(values).map(([key, value]) =>
    JSON.stringify({[key]:value}).slice(1, -1).replace(/\)/g, '\\u0029').replace(/ /g, '\\u0020'))
  const batches = []
  let batch = ''
  for (const pair of pairs) {
    if (pair.length > 30000) throw Error('单项壁纸参数过长，Wallpaper Engine 无法接收。')
    if (batch.length && batch.length + pair.length + 1 > 30000) {
      batches.push(batch)
      batch = ''
    }
    batch = batch ? batch + ',' + pair : pair
  }
  if (batch) batches.push(batch)
  return batches.map(body => 'RAW~({' + body + '})~END')
}

function createWallpaperSceneHost({
  enginePath,
  width = 1920,
  height = 1080,
  position,
  desktopHelper,
  invoke = execFileAsync,
  env = process.env,
} = {}) {
  const windowWidth = validDimension(width, 1920, 7680)
  const windowHeight = validDimension(height, 1080, 4320)
  let active = null
  let sequence = Promise.resolve()

  function serialize(operation) {
    const next = sequence.then(operation)
    sequence = next.catch(() => {})
    return next
  }

  async function closeActive() {
    const current = active
    if (!current) return null
    try {
      await invoke(current.executable, ['-control', 'closeWallpaper', '-location', current.windowName])
      return current.windowName
    } finally {
      active = null
    }
  }

  return {
    get windowName() { return active?.windowName || null },
    open(projectFolder) {
      return serialize(async () => {
        const scene = await validateSceneProject(projectFolder)
        await closeActive()
        const executable = await resolveWallpaperEngineExecutable({ enginePath, env })
        const windowName = WINDOW_PREFIX + randomUUID()
        const point = position?.()
        const location = Number.isSafeInteger(point?.x) && Number.isSafeInteger(point?.y)
          ? ['-x', String(point.x), '-y', String(point.y)] : []
        await invoke(executable, [
          '-control', 'openWallpaper',
          '-file', scene.projectPath,
          '-playInWindow', windowName,
          '-width', String(windowWidth),
          '-height', String(windowHeight),
          ...location,
          '-borderless',
        ])
        active = { executable, windowName, projectPath: scene.projectPath }
        return { windowName, projectPath: scene.projectPath, title: scene.title }
      })
    },
    background(windowName, sourceId) {
      return serialize(async () => {
        if (!active || active.windowName !== windowName) throw Error('壁纸播放窗口已更改，请重试。')
        const handle = /^window:([1-9][0-9]*):[0-9]+$/.exec(sourceId)?.[1]
        if (!handle) throw Error('无法识别 Wallpaper Engine 场景窗口。')
        try {
          await invoke(desktopHelper, ['background-scene', windowName, handle, active.executable])
        } catch (error) {
          throw new Error('无法将 Wallpaper Engine 场景窗口移到后台。', { cause: error })
        }
      })
    },
    applyProperties(windowName, values) {
      return serialize(async () => {
        if (!active || active.windowName !== windowName) throw Error('壁纸播放窗口已更改，请重试。')
        const payloads = propertyPayloads(values)
        for (const payload of payloads) {
          await invoke(active.executable, [
            '-control', 'applyProperties', '-location', active.windowName, '-properties', payload,
          ], {windowsVerbatimArguments:true})
        }
      })
    },
    close() {
      return serialize(closeActive)
    },
  }
}

module.exports = {
  createWallpaperSceneHost,
  resolveWallpaperEngineExecutable,
  validateSceneProject,
}
