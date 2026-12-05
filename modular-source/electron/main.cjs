// Cetvia Electron 主进程
//
// 结构（2026-11-24 夜定稿：球删了，看屏幕收进控制台一栏）：
//   主窗口    控制台本身（无地址栏、无菜单栏、记住位置）
//   指示器    看屏幕时屏幕四边光晕 + 顶部状态条（点击穿透，参数照抄 dsh-see-now）
//   看屏幕页  /see：主进程 desktopCapturer 取帧，内容保存在 Cetvia 本地目录
const { app, BrowserWindow, WebContentsView, Menu, Tray, dialog, shell, ipcMain, protocol, session, screen, desktopCapturer, nativeImage } = require('electron')
const path = require('node:path')
const fs = require('node:fs')
const { spawn } = require('node:child_process')
const { pathToFileURL } = require('node:url')
const { createCetviaLauncher } = require('./cetvia-launcher.cjs')
const { createCetviaChatWindow } = require('./cetvia-chat-window.cjs')
const { excerpt, searchShortcut, findHistory } = require('./cetvia-search.cjs')
const { createOwnDirectory, prepareDesktopPaths, readConfiguredBridgeOrigin } = require('./cetvia-local-paths.cjs')
const { createCetviaTray } = require('./cetvia-tray.cjs')
const { createCetviaConsoleAccess } = require('./cetvia-console-access.cjs')
const { createCetviaSignatureReader } = require('./cetvia-signature.cjs')
const { createCetviaQqManager, readLocalJson, saveLocalJson } = require('./cetvia-qq-manager.cjs')
const { createCetviaQqStatusProbe } = require('./cetvia-qq-status.cjs')
const { createChannelConnection } = require('./cetvia-channel-connection.cjs')
const { createChannelBridge } = require('./cetvia-channel-bridge.cjs')
const { createChannelPairing } = require('./cetvia-channel-pairing.cjs')
const { createExternalSender, readExternalAccess, readExternalImage } = require('./cetvia-external-send.cjs')
const { createExternalController } = require('./cetvia-external-controller.cjs')
const { createCetviaStarmapManager } = require('./cetvia-starmap-manager.cjs')
const { createCetviaWorkspace } = require('./cetvia-workspace.cjs')
const { createPartnerBackup, decode: previewPartnerBackup, bytes: readPartnerBackup, atomic: writePartnerBackup } = require('./cetvia-partner-backup.cjs')
const { createStartupServices } = require('./cetvia-startup-services.cjs')
const { createCetviaOnboarding } = require('./cetvia-onboarding.cjs')
const { createDistributionSetup } = require('./cetvia-distribution-setup.cjs')
const { createModuleClient } = require('./cetvia-tools.cjs')
const { safeStorage } = require('electron')
const { createUsageDashboard } = require('./cetvia-usage-dashboard.cjs')
const { createDshBalanceReader, createDshBalanceAccess } = require('./cetvia-dsh-balance.cjs')
const { createCetviaSplash } = require('./cetvia-splash.cjs')
const { createCetviaProfile, firstRole } = require('./cetvia-profile.cjs')
const { createWallpaperStore } = require('./cetvia-wallpaper.cjs')
const { createWallpaperSceneHost } = require('./cetvia-wallpaper-scene.cjs')
const { createFullscreenQuiet } = require('./cetvia-fullscreen-quiet.cjs')
const { serveWallpaper, wallpaperScheme } = require('./cetvia-wallpaper-protocol.cjs')

protocol.registerSchemesAsPrivileged([{
  scheme: wallpaperScheme,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}])

if (app.isPackaged && app.commandLine.hasSwitch('help')) {
  const help = `Cetvia ${app.getVersion()} (Electron ${process.versions.electron})\n` +
    'Usage: Cetvia.exe [--help] [--cetvia-desktop-probe=<uuid>]\n'
  try { fs.writeSync(1, help) } catch { /* Explorer may supply no stdout */ }
  app.exit(0)
  return
}

const isDev = !app.isPackaged
function desktopProbeId(switchName) {
  const value = isDev ? '' : app.commandLine.getSwitchValue(switchName)
  return /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value) ? value : ''
}
const probeId = desktopProbeId('cetvia-desktop-probe')
const probeQuitId = desktopProbeId('cetvia-desktop-probe-quit')
const desktopPaths = prepareDesktopPaths({ app, sourceRoot: path.join(__dirname, '..') })
const wallpapers = createWallpaperStore(path.join(desktopPaths.local, 'desktop', 'wallpapers'))
const desktopHelper = path.join(app.isPackaged ? process.resourcesPath : path.join(__dirname, '..'), 'tools', 'windows-desktop.exe')
const wallpaperSceneHost = createWallpaperSceneHost({
  desktopHelper,
  position() {
    const corners = screen.getAllDisplays().map(({ bounds }) =>
      screen.dipToScreenPoint({ x: bounds.x + bounds.width - 1, y: bounds.y + bounds.height - 1 }))
    return { x: Math.max(...corners.map(point => point.x)) + 3, y: Math.max(...corners.map(point => point.y)) + 3 }
  },
})
let wallpaperSceneRun = null
let wallpaperSceneOperations = Promise.resolve()
for (const key of ['userData', 'sessionData', 'logs', 'crashDumps', 'temp']) app.setPath(key, desktopPaths[key])
process.env.TEMP = desktopPaths.temp
process.env.TMP = desktopPaths.temp
const STATE_FILE = path.join(desktopPaths.userData, 'window-state.json')
const indexFile = path.join(__dirname, '..', 'dist', 'index.html')
const appIcon = app.isPackaged ? path.join(process.resourcesPath, 'cetvia.ico') : path.join(__dirname, '..', 'build', 'icon.ico')
const consoleSurface = isDev ? 'http://127.0.0.1:5173/' : pathToFileURL(indexFile).href
const primaryInstance = app.requestSingleInstanceLock({ probeQuitId })
if (!primaryInstance || probeQuitId) {
  app.exit(primaryInstance ? 2 : 0)
  return
}
const readSignature = createCetviaSignatureReader({ version: app.getVersion(), packaged: app.isPackaged })
const packageRoot = app.isPackaged ? path.dirname(process.execPath) : path.join(__dirname, '..')
const quietMarker = path.join(desktopPaths.temp, 'fullscreen-quiet.active')
const fullscreenQuiet = createFullscreenQuiet({
  helper: desktopHelper, marker: quietMarker,
  changed(status) {
    if (status.active) {
      if (danmakuWindow && !danmakuWindow.isDestroyed()) danmakuWindow.hide()
      void stopWallpaperScene().catch(() => {})
    }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cetvia:fullscreenQuietChanged', status)
  },
})
const { resolveCetviaMemoryPath } = require(path.join(packageRoot, 'cetviabridge', 'memory-path.cjs'))
const memoryDatabase = resolveCetviaMemoryPath({ local: desktopPaths.local, userData: desktopPaths.userData })
const toolsData = probeId || isDev ? path.join(desktopPaths.local, 'modules-profile') : path.join(app.getPath('appData'), 'Cetvia')
const partnerBackup = createPartnerBackup({ local:desktopPaths.local, memoryFile:memoryDatabase, settingsPath:path.join(toolsData,'settings.json') })
let restoreNotice = ''
try {
  if (partnerBackup.restoreQueued()) restoreNotice = '已恢复伙伴备份。'
} catch (error) {
  restoreNotice = error.userMessage || '恢复暂未完成，请检查磁盘空间、文件权限，然后重新启动 Cetvia。'
  if (partnerBackup.needsRecovery()) {
    dialog.showErrorBox('Cetvia 伙伴恢复', restoreNotice)
    app.exit(1)
    return
  }
}
const profileService = createCetviaProfile({ local: desktopPaths.local, nativeImage,
  async selectAvatar() {
    if (!mainWindow || consoleRoute() !== '/personalization') return null
    const result = await dialog.showOpenDialog(mainWindow, { title: '选择不超过 2MB 的头像图片', properties: ['openFile'],
      filters: [{ name: '头像图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }] })
    return !result.canceled && consoleRoute() === '/personalization' ? result.filePaths[0] : null
  } })
const onboarding = createCetviaOnboarding({ local: desktopPaths.local })
const nodeExecutable = app.isPackaged ? path.join(packageRoot, 'runtime', 'node.exe') :
  process.env.CETVIA_NODE_EXECUTABLE || process.env.npm_node_execpath || path.join(packageRoot, 'runtime', 'node.exe')
const moduleClient = createModuleClient({
  quietMarker,
  toolsDir: path.join(app.isPackaged ? process.resourcesPath : packageRoot, 'tools'),
  dataDir: toolsData, nodePath: nodeExecutable, port: probeId ? 0 : 3342,
  openPath: directory => shell.openPath(directory),
  async selectModule(source) {
    const isFile = source === 'file'
    const selected = await dialog.showOpenDialog(mainWindow, {
      title: isFile ? '安装 Cetvia 能力包' : '选择 Cetvia 能力目录',
      properties: [isFile ? 'openFile' : 'openDirectory'],
      ...(isFile ? { filters: [{ name: 'Cetvia 能力包', extensions: ['cetmod'] }] } : {}),
    })
    return selected.canceled ? undefined : selected.filePaths[0]
  },
  async confirmReplace(preview) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'question', title: '更新已安装能力',
      message: '将更新「' + preview.name + '」',
      detail: '旧版本会移入回收站。新版本安装后需要重新授权。',
      buttons: ['取消', '更新'], cancelId: 0, defaultId: 0, noLink: true,
    })
    return response === 1
  },
  async confirm({ module, revoke, detail }) {
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: revoke ? 'question' : 'warning', title: '功能页模块权限',
      message: (revoke ? '撤销授权：' : '授权给模块：') + module.name,
      detail, buttons: ['取消', revoke ? '撤销授权' : '授权'], cancelId: 0, defaultId: 0, noLink: true,
    })
    return response === 1
  },
  async openStarmap() { await localMemory; return starmapManager.open() },
})
async function checkSetupGateway() {
  try { return await moduleClient.start() }
  catch (error) { return { ok: false, message: error.message } }
}
let trialService
async function chatTrials() {
  if (trialService) return trialService
  const base = path.join(packageRoot, 'cetviabridge', 'abilities')
  const [{ createChatTrials }, { createCetviaAbilityClient }] = await Promise.all([
    import(pathToFileURL(path.join(base, 'chat-trial.mjs')).href),
    import(pathToFileURL(path.join(base, 'extension-tools.mjs')).href),
  ])
  trialService ??= createChatTrials({ local: desktopPaths.local, databasePath: memoryDatabase,
    extensions: () => createCetviaAbilityClient({ base: moduleClient.settings().origin,
      credentialsFile: path.join(toolsData, 'state', 'gateway-credentials.json') }) })
  return trialService
}
const distribution = createDistributionSetup({
  directory: toolsData, safeStorage, getLegacy: onboarding.status, getMemory: () => localMemory,
  getGateway: () => checkSetupGateway(), getTrials: chatTrials,
})
const modelHistory = require('./cetvia-model-history.cjs').createModelHistory(desktopPaths.local, () => distribution.historyScope())
const starmapManager = createCetviaStarmapManager({ packageRoot, local: desktopPaths.local,
  databasePath: memoryDatabase, nodeExecutable,
  ...(probeId ? { port: 0 } : {}) })
const consoleAccess = createCetviaConsoleAccess({ local: desktopPaths.local,
  readSettings: async () => readLocalJson(path.join(desktopPaths.local, 'cetvia-config.json'), 4096),
  bridgeOrigin(value) {
    const match = typeof value === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{3,4})\/?$/.exec(value)
    return match && Number(match[1]) <= 65535 ? 'http://127.0.0.1:' + Number(match[1]) : ''
  },
  readJson: readLocalJson,
})

async function qqExternalAccess() {
  const configuredOrigin = await readConfiguredBridgeOrigin(desktopPaths.local)
  const origin = configuredOrigin ?? desktopPaths.bridgeOrigin ?? 'http://127.0.0.1:3100'
  let token
  try {
    const settings = readLocalJson(path.join(desktopPaths.local, 'cetvia-config.json'), 4096)
    const file = settings.existingBridge?.bridgeConfig ?? desktopPaths.bridgeConfigFile
    if (configuredOrigin && settings.mode === 'existing-bridge' && /^[A-Za-z]:[\\/]/.test(file ?? '') &&
        path.basename(file).toLowerCase() === 'config.json') {
      token = readLocalJson(path.resolve(file), 1024 * 1024).consoleToken
      if (!token) {
        const tokenFile = path.join(path.dirname(file), 'state', 'console-token')
        const stat = fs.lstatSync(tokenFile)
        if (stat.isFile() && stat.nlink === 1 && stat.size <= 512 &&
            !path.relative(tokenFile, fs.realpathSync.native(tokenFile))) token = fs.readFileSync(tokenFile, 'utf8').trim()
      }
    }
  } catch { /* a separate console token can be configured */ }
  if (!token && desktopPaths.bridgeOrigin === origin && desktopPaths.bridgeTokenFile) {
    try {
      const stat = fs.lstatSync(desktopPaths.bridgeTokenFile)
      if (stat.isFile() && stat.nlink === 1 && stat.size <= 512 &&
          !path.relative(desktopPaths.bridgeTokenFile, fs.realpathSync.native(desktopPaths.bridgeTokenFile))) {
        token = fs.readFileSync(desktopPaths.bridgeTokenFile, 'utf8').trim()
      }
    } catch { /* status reports missing access */ }
  }
  return { origin, token: typeof token === 'string' ? token.trim() : undefined }
}

const { createQqIntegration } = require(path.join(packageRoot, 'cetviabridge', 'qq-integration.cjs'))
const qqIntegration = createQqIntegration({ local: desktopPaths.local, save: saveLocalJson,
  initialize: () => qqManager.initialize(), suspend: () => { externalQq.clearSelection(); return qqManager.suspend() } })
const qqManager = createCetviaQqManager({ packageRoot, local: desktopPaths.local, isEnabled: qqIntegration.isEnabled,
  probe: createCetviaQqStatusProbe(), externalAccess: qqExternalAccess })
try { if (qqIntegration.isEnabled()) qqManager.initialize() } catch { /* the QQ panel can report unavailable local settings */ }
const channel = createChannelConnection({
  bridge: createChannelBridge({ local: desktopPaths.local, qqManager, externalAccess: qqExternalAccess, qqEnabled: qqIntegration.isEnabled }),
  pairing: createChannelPairing({ local: desktopPaths.local }),
})
const usageDashboard = createUsageDashboard({ local: desktopPaths.local,
  getAccess: () => consoleAccess.load({ preferLocal: true }),
  getDshBalance: createDshBalanceReader({ packageRoot, getAccess: createDshBalanceAccess({ local:desktopPaths.local,
    fallbackConfigFile:desktopPaths.bridgeConfigFile }) }) })

const externalMediaLibrary = path.join(packageRoot, 'cetviabridge', 'media-library.mjs')
const externalSender = createExternalSender({
  isEnabled: qqIntegration.isEnabled,
  getAccess: () => readExternalAccess({ local: desktopPaths.local,
    fallbackOrigin: desktopPaths.bridgeOrigin, fallbackTokenFile: desktopPaths.bridgeTokenFile,
    fallbackConfigFile: desktopPaths.bridgeConfigFile }),
  mediaLibraryFile: externalMediaLibrary,
  localMediaDir: path.join(desktopPaths.local, 'media-outbox'),
})
const externalQq = createExternalController({ local: desktopPaths.local, sender: externalSender, isEnabled: qqIntegration.isEnabled,
  readImage: file => readExternalImage(file, { mediaLibraryFile: externalMediaLibrary }),
  async selectFile() {
    if (!mainWindow || !qqIntegration.isEnabled() || consoleRoute() !== '/qq') return null
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: '选择一张发送到 QQ 的图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['png', 'gif', 'webp', 'jpg', 'jpeg'] }],
    })
    return selection.canceled || !qqIntegration.isEnabled() || consoleRoute() !== '/qq' ? null : selection.filePaths[0]
  },
})

const localMemory = (async () => {
  const { createCetviaMemory } = await import(pathToFileURL(path.join(packageRoot, 'cetviabridge', 'memory.mjs')).href)
  const roles = createOwnDirectory(path.join(desktopPaths.local, 'roles'))
  // Generate an empty template only in this user's local data. The public
  // archive contains no role-card files, imported identities or personal memory.
  const template = '# 默认角色\n\n## 名称\n\n## 自我介绍\n\n## 与用户的关系\n\n## 表达方式\n\n## 边界与偏好\n'
  try {
    if (!firstRole(desktopPaths.local)) {
      let content = template
      const legacy = path.join(desktopPaths.local, 'persona.md')
      try {
        const info = fs.lstatSync(legacy)
        if (info.isFile() && info.nlink === 1 && info.size <= 256 * 1024 && !path.relative(legacy, fs.realpathSync.native(legacy))) content = fs.readFileSync(legacy, 'utf8') || template
      } catch { /* A fresh installation has no legacy local persona. */ }
      fs.writeFileSync(path.join(roles, '默认角色.md'), content, { flag: 'wx', mode: 0o600 })
    }
  }
  catch (error) { if (error.code !== 'EEXIST') throw error }
  return createCetviaMemory({ local: desktopPaths.local, databasePath: memoryDatabase })
})().catch(() => null)

// 她的对话通道（照抄 dsh-see-now 的文件协议）
const CHAT_FILE = desktopPaths.chatFile
let chatOffset = 0
let chatCarry = ''

function readJson(file, fallback) {
  if (!file) return fallback
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(file, value) {
  try {
    fs.writeFileSync(file, JSON.stringify(value), 'utf8')
  } catch {
    /* 存不了不影响使用 */
  }
}

let mainWindow = null
let activeModuleView
let indicatorWindow = null
let danmakuWindow = null
let danmakuOn = false
let cetviaTray
let quitPending
let quitAllowed = false
let desktopProbeRecorded = false
const startupIntro = createCetviaSplash({ BrowserWindow, icon: appIcon,
  isQuitting: () => Boolean(quitPending || quitAllowed),
  targetBounds: () => mainWindow && !mainWindow.isDestroyed() ? mainWindow.getBounds() : null,
  onReveal: revealMainWindow, onCancel: requestQuit })

function recordDesktopProbe(window) {
  if (!probeId || desktopProbeRecorded || window.isDestroyed() || !window.isVisible()) return
  const directory = createOwnDirectory(path.join(desktopPaths.local, 'desktop', 'probe'))
  const record = {
    product: 'Cetvia',
    version: app.getVersion(),
    electron: process.versions.electron,
    processType: process.type,
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
    executable: process.execPath,
    pid: process.pid,
    windowTitle: window.getTitle(),
    trayReady: Boolean(cetviaTray),
    introMotion: startupIntro.metrics(),
  }
  fs.writeFileSync(path.join(directory, probeId + '.json'), JSON.stringify(record) + '\n', { flag: 'wx' })
  desktopProbeRecorded = true
}

function consoleRoute(contents = mainWindow?.webContents) {
  if (!contents || contents.isDestroyed() || contents !== mainWindow?.webContents) return ''
  const [surface, hash] = contents.getURL().split('#', 2)
  return surface === consoleSurface ? (hash ?? '').split('?', 1)[0] : ''
}

function ownsConsoleFrame({ sender, senderFrame }) {
  return Boolean(consoleRoute(sender)) && senderFrame === sender.mainFrame
}

function isWallpaperOwner(event) {
  return event.sender === mainWindow?.webContents && ownsConsoleFrame(event)
}

function serializeWallpaperScene(operation) {
  const next = wallpaperSceneOperations.then(operation)
  wallpaperSceneOperations = next.catch(() => {})
  return next
}

async function locateWallpaperSceneWindow(windowName) {
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (fullscreenQuiet.status().active) throw new Error('其他应用正在全屏，场景已暂停。')
    const sources = await desktopCapturer.getSources({
      types: ['window'],
      thumbnailSize: { width: 0, height: 0 },
      fetchWindowIcons: false,
    })
    const source = sources.find(candidate => candidate.name === windowName)
    if (source?.id?.startsWith('window:')) return source.id
    await new Promise(resolve => setTimeout(resolve, 250))
  }
  throw new Error('Wallpaper Engine 已打开场景，但 Cetvia 无法找到它的播放窗口。')
}

async function stopWallpaperSceneNow(id) {
  if (id && wallpaperSceneRun?.id !== id) return false
  if (!wallpaperSceneRun && !wallpaperSceneHost.windowName) return false
  wallpaperSceneRun = null
  await wallpaperSceneHost.close()
  return true
}

function stopWallpaperScene(id) {
  return serializeWallpaperScene(() => stopWallpaperSceneNow(id))
}

ipcMain.handle('cetvia:wallpaperSceneStart', async (event, id) => {
  if (!isWallpaperOwner(event) || typeof id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('无法从当前 Cetvia 窗口播放场景壁纸。')
  }
  return serializeWallpaperScene(async () => {
    const projectPath = await wallpapers.sceneProject(id)
    if (fullscreenQuiet.status().active) throw new Error('其他应用正在全屏，场景已暂停。')
    if (!projectPath) throw new Error('当前壁纸已更改，请重新选择场景。')
    if (wallpaperSceneRun?.id === id && wallpaperSceneHost.windowName) {
      wallpaperSceneRun.captureDeadline = Date.now() + 8000
      return { sourceId: wallpaperSceneRun.sourceId }
    }
    await stopWallpaperSceneNow()
    const opened = await wallpaperSceneHost.open(projectPath)
    try {
      const sourceId = await locateWallpaperSceneWindow(opened.windowName)
      // Chromium may omit tool windows from discovery. Retain the original source ID.
      try {
        await wallpaperSceneHost.background(opened.windowName, sourceId)
      } catch {
        // Higher-integrity engine processes may refuse the style change.
        console.warn('[Cetvia] 无法隐藏壁纸的任务栏按钮，继续播放原生场景。')
      }
      const current = await wallpapers.current()
      if (current?.id !== id || current.kind !== 'scene') {
        throw new Error('当前壁纸已更改，请重试。')
      }
      const settings = await wallpapers.properties(id)
      if (Object.keys(settings.values).length) {
        await wallpaperSceneHost.applyProperties(opened.windowName, settings.values)
      }
      wallpaperSceneRun = { id, sourceId, windowName: opened.windowName, captureDeadline: Date.now() + 8000 }
      return { sourceId }
    } catch (error) {
      await wallpaperSceneHost.close().catch(() => {})
      throw error
    }
  })
})

ipcMain.handle('cetvia:wallpaperSceneStop', (event, id) => {
  if (!isWallpaperOwner(event) || typeof id !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) return false
  return stopWallpaperScene(id)
})
ipcMain.handle('cetvia:wallpaperCurrent', event => isWallpaperOwner(event) ? wallpapers.current() : null)
ipcMain.on('cetvia:fullscreenQuiet', (event, enabled) => {
  if (!isWallpaperOwner(event) || typeof enabled !== 'boolean') return
  fullscreenQuiet.setEnabled(enabled)
  event.sender.send('cetvia:fullscreenQuietChanged', fullscreenQuiet.status())
})
ipcMain.handle('cetvia:wallpaperProperties', (event, id) => {
  if (!isWallpaperOwner(event)) throw new Error('请从 Cetvia 外观设置中读取壁纸参数。')
  return wallpapers.properties(id)
})
ipcMain.handle('cetvia:wallpaperSetProperties', (event, id, patch) => {
  if (!isWallpaperOwner(event)) throw new Error('请从 Cetvia 外观设置中修改壁纸参数。')
  return serializeWallpaperScene(() => wallpapers.updateProperties(id, patch, async changed => {
    if (wallpaperSceneRun?.id === id) {
      await wallpaperSceneHost.applyProperties(wallpaperSceneRun.windowName, changed)
    }
  }))
})
ipcMain.handle('cetvia:wallpaperReset', event => isWallpaperOwner(event) ? wallpapers.reset() : null)
ipcMain.handle('cetvia:wallpaperChoose', async (event, source) => {
  if (!isWallpaperOwner(event) || (source !== 'file' && source !== 'workshop')) return null
  const workshop = source === 'workshop'
  const steam = path.join(process.env['ProgramFiles(x86)'] || 'C:/Program Files (x86)', 'Steam', 'steamapps', 'workshop', 'content', '431960')
  const selection = await dialog.showOpenDialog(mainWindow, workshop ? {
    title: '选择 Wallpaper Engine 壁纸文件夹',
    defaultPath: fs.existsSync(steam) ? steam : app.getPath('downloads'),
    properties: ['openDirectory'],
  } : {
    title: '选择 Cetvia 背景',
    properties: ['openFile'],
    filters: [{ name: '图片和动态壁纸', extensions: ['png', 'apng', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'mp4', 'm4v', 'webm', 'mov', 'ogv'] }],
  })
  if (selection.canceled || !selection.filePaths[0]) return null
  return workshop ? wallpapers.importWorkshop(selection.filePaths[0]) : wallpapers.importMedia(selection.filePaths[0])
})

function ownsConsoleSurface({ sender, senderFrame }) {
  return Boolean(sender && !sender.isDestroyed() && sender === mainWindow?.webContents &&
    senderFrame === sender.mainFrame && sender.getURL().split('#', 1)[0] === consoleSurface)
}

const registryOperations = new Set(['settings', 'mode', 'start', 'registry', 'rescan', 'directory', 'lifecycle', 'create', 'install', 'enable', 'uninstall', 'restore'])
const detailOperations = new Set(['detail', 'leave', 'page', 'grant', 'revoke', 'config', 'invoke', 'log'])
const bridgeAbilityOperations = new Set(['abilityRegistry', 'abilityUpdate', 'abilityAudit'])

async function localAbilities(operation, input, stillActive) {
  const file = pathToFileURL(path.join(packageRoot, 'cetviabridge', 'abilities', 'local-abilities.mjs'))
  const { createLocalAbilities } = await import(file.href)
  if (!stillActive()) throw Error('请在 Cetvia 功能页操作。')
  return createLocalAbilities(desktopPaths.local).panel(operation, input)
}

function bridgeRequestHeaders(input) {
  const origin = typeof input?.origin === 'string' && /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/.exec(input.origin)
  const token = input?.token
  if (!origin || Number(origin[1]) > 65535 || typeof token !== 'string' || !/^[\x21-\x7e]{1,512}$/.test(token)) {
    throw Error('请先连接本机桥接。')
  }
  return { 'x-console-token': token }
}

async function bridgeAbilities(operation, input, stillActive) {
  const headers = bridgeRequestHeaders(input)
  let route = '/api/panel/modules'
  let body
  if (operation === 'abilityAudit') route += '/audit?limit=50'
  if (operation === 'abilityUpdate') {
    if (typeof input.id !== 'string' || !/^[a-z][a-z0-9_]{0,47}$/.test(input.id) ||
        (typeof input.enabled === 'boolean') === (typeof input.installed === 'boolean')) throw Error('能力开关参数无效。')
    route += '/' + input.id
    body = JSON.stringify(typeof input.enabled === 'boolean' ? { enabled: input.enabled } : { installed: input.installed })
  }
  if (!stillActive()) throw Error('请在 Cetvia 功能页操作。')
  if (body) headers['content-type'] = 'application/json'
  let response, result
  try {
    response = await fetch(input.origin + route, {
      redirect: 'error', signal: AbortSignal.timeout(5000), headers,
      ...(body ? { method: 'POST', body } : {}),
    })
  } catch { throw Error('本机桥接未及时响应。') }
  if (response.status === 404) throw Error('连接的桥接版本还没有能力模块。')
  try { result = await response.json() } catch { throw Error('无法读取桥接能力数据。') }
  if (!response.ok || result?.ok !== true) {
    const detail = result?.error?.message ?? result?.error ?? result?.message
    throw Error(typeof detail === 'string' ? detail.slice(0, 300) : '桥接能力请求失败。')
  }
  return result
}

ipcMain.handle('cetvia:tools', async (event, operation, input) => {
  const inFunctions = () => !quitPending && !quitAllowed && ownsConsoleFrame(event) && consoleRoute(event.sender) === '/funcs'
  if (!inFunctions()) throw Error('请从 Cetvia 主窗口的功能页操作。')
  if (bridgeAbilityOperations.has(operation)) {
    const config = await readConfiguredBridgeOrigin(desktopPaths.local)
    if (!config) return localAbilities(operation, input, inFunctions)
    return bridgeAbilities(operation, input, inFunctions)
  }
  if (registryOperations.has(operation)) {
    if (operation === 'mode' || operation === 'rescan') activeModuleView = undefined
    if (operation === 'uninstall') {
      if (!input || typeof input.id !== 'string' || typeof input.fingerprint !== 'string') throw Error('无效模块标识。')
      const registry = await moduleClient.perform('registry')
      const module = registry.modules.find(row => row.id === input.id && row.fingerprint === input.fingerprint)
      if (!module || !inFunctions()) throw Error('模块已改变，请重新打开。')
      if (module.source !== 'user') throw Error('此模块只能停用。')
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question', title: '卸载能力', message: '卸载「' + module.name + '」？',
        detail: input.purgeConfig === true ? '能力会移入回收站并撤销授权，同时清除本机配置。' : '能力会移入回收站并撤销授权，本机配置会保留。',
        buttons: ['取消', '卸载'], cancelId: 0, defaultId: 0, noLink: true,
      })
      if (response !== 1 || !inFunctions()) return false
      activeModuleView = undefined
    }
    return moduleClient.perform(operation, input, inFunctions)
  }
  if (!detailOperations.has(operation) || typeof input?.view !== 'string' || input.view.length > 100 ||
      typeof input.id !== 'string' || typeof input.fingerprint !== 'string') throw Error('模块页面参数无效。')
  const { view, id, fingerprint } = input
  if (operation === 'detail' && (activeModuleView?.view !== view || activeModuleView?.id !== id ||
      activeModuleView?.fingerprint !== fingerprint)) activeModuleView = { view, id, fingerprint }
  const selection = activeModuleView
  const stillActive = () => inFunctions() && selection && activeModuleView === selection &&
    selection.view === view && selection.id === id && selection.fingerprint === fingerprint
  if (operation === 'leave') {
    if (stillActive()) activeModuleView = undefined
    return
  }
  if (!stillActive()) throw Error('模块页面已关闭，请重新打开。')
  const result = await moduleClient.perform(operation, input, stillActive)
  if (operation === 'revoke' && result !== false && stillActive()) delete selection.url
  if (operation === 'page' && result?.url) {
    if (!stillActive()) throw Error('模块页面已关闭。')
    selection.url = result.url
  }
  return result
})

ipcMain.handle('cetvia:profileRead', event => {
  if (!ownsConsoleSurface(event)) return { ok: false, error: '请从 Cetvia 主窗口读取个性化资料。' }
  try { return profileService.output() }
  catch { return { ok: false, error: '个性化资料暂时不可读取，请检查 local 目录。' } }
})
for (const [name, method] of Object.entries({ profileSave: profileService.save, profilePickAvatar: profileService.pick })) {
  ipcMain.handle('cetvia:' + name, async (event, input) => {
    if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/personalization') return { ok: false, error: '请从个性化页面修改资料。' }
    try { return await method(input) }
    catch (error) { return { ok: false, error: error.code === 'CETVIA_PROFILE_INVALID' ? error.message : '资料没有保存，请检查本机目录权限。' } }
  })
}
profileService.onChanged(snapshot => {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cetvia:profileChanged', snapshot)
  chatView?.refreshProfile?.()
  if (danmakuWindow && !danmakuWindow.isDestroyed()) {
    danmakuWindow.setTitle(snapshot.displayName + ' · 弹幕')
    void danmakuWindow.webContents.executeJavaScript('document.title=' + JSON.stringify(snapshot.displayName + ' · 弹幕')).catch(() => {})
  }
})
let backupPreview = null
let backupBusy = false
ipcMain.handle('cetvia:partnerBackup', async (event, action, input) => {
  const ownsPage = () => ownsConsoleFrame(event) && consoleRoute(event.sender) === '/maint'
  if (!ownsPage()) return {ok:false, error:'请从 Cetvia 的维护页操作。'}
  if (backupBusy) return {ok:false, error:'正在处理伙伴备份，请稍候。'}
  backupBusy = true
  try {
    switch (action) {
      case 'status':
        return {ok:true, ...partnerBackup.status(), message:restoreNotice}
      case 'scope':
        await localMemory
        return {ok:true, scope:await partnerBackup.scope()}
      case 'openCopies': {
        const directory = partnerBackup.copiesDirectory()
        if (!directory || await shell.openPath(directory)) return {ok:false,error:'无法打开已恢复的人格卡副本目录。'}
        return {ok:true}
      }
      case 'export': {
        const selected = await dialog.showSaveDialog(mainWindow, {title:'导出伙伴备份',
          defaultPath:'Cetvia-伙伴备份-' + new Date().toISOString().slice(0,10) + '.cetbackup', filters:[{name:'Cetvia 伙伴备份',extensions:['cetbackup']}]})
        if (selected.canceled || !ownsPage()) return {ok:true, canceled:true}
        if (!selected.filePath || path.extname(selected.filePath).toLowerCase() !== '.cetbackup' ||
            !path.relative(desktopPaths.local,selected.filePath).startsWith('..' + path.sep) &&
            !path.isAbsolute(path.relative(desktopPaths.local,selected.filePath))) {
          return {ok:false,error:'请选择 local 以外的位置，并使用 .cetbackup 扩展名。'}
        }
        await localMemory
        if (!ownsPage()) return {ok:true,canceled:true}
        const {buffer, summary} = await partnerBackup.exportWithSelection(input?.appearance ?? input,input?.bridge)
        if (!ownsPage()) return {ok:true,canceled:true}
        writePartnerBackup(selected.filePath,buffer)
        return {ok:true, summary}
      }
      case 'preview': {
        backupPreview = null
        const selected = await dialog.showOpenDialog(mainWindow, {title:'选择伙伴备份',properties:['openFile'],
          filters:[{name:'Cetvia 伙伴备份',extensions:['cetbackup']}]})
        if (selected.canceled || !ownsPage()) return {ok:true,canceled:true}
        const buffer = readPartnerBackup(selected.filePaths[0])
        const {summary} = previewPartnerBackup(buffer)
        const ticket = require('node:crypto').randomUUID()
        backupPreview = {buffer,ticket,sender:event.sender}
        return {ok:true,summary,ticket}
      }
      case 'discard':
        backupPreview = null
        return {ok:true}
      case 'restore':
        if (!backupPreview || backupPreview.sender !== event.sender || backupPreview.ticket !== input) return {ok:false,error:'请重新选择备份并查看预览。'}
        partnerBackup.stage(backupPreview.buffer)
        backupPreview = null
        restoreNotice = ''
        return {ok:true,pending:true}
      case 'cancel':
        partnerBackup.cancel()
        restoreNotice = ''
        return {ok:true,pending:false}
      case 'restart':
        if (!partnerBackup.status().pending) return {ok:false,error:'没有待恢复的备份。'}
        app.relaunch()
        app.quit()
        return {ok:true,pending:true}
      default: return {ok:false,error:'未知的备份操作。'}
    }
  } catch (error) { return {ok:false,error:error.userMessage || '备份操作失败，请检查文件格式、磁盘空间和读写权限。'} }
  finally { backupBusy = false }
})
ipcMain.handle('cetvia:restoredAppearance', (event, ack) => ownsConsoleFrame(event) ? partnerBackup.restoredAppearance(ack) : null)

function ownsSeeFrame(event) {
  return ownsConsoleFrame(event) && consoleRoute(event.sender) === '/see'
}

function searchAvailable() {
  const route = consoleRoute()
  return Boolean(route && !['/', '/login', '/setup'].includes(route))
}
function openSearchOnKey(event, input) {
  if (!searchAvailable() || !searchShortcut(input)) return
  event.preventDefault()
  mainWindow.webContents.focus()
  mainWindow.webContents.send('cetvia:searchShortcut')
}

const chatView = createCetviaChatWindow({
  onKeyInput: openSearchOnKey,
  WebContentsView, session, windowForChat: () => mainWindow, inChatRoute: () => consoleRoute() === '/chat',
  onStatus: status => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('cetvia:chatStatusChanged', status)
  },
  onSetup: () => cetvia.openLogin(),
  onSetupUnavailable() {
    if (!mainWindow || consoleRoute() !== '/chat') return
    void dialog.showMessageBox(mainWindow, { type: 'info', message: 'DeepSeek 登录页尚未就绪', detail: '请等待服务启动，再打开登录页。' })
  },
})

async function chooseDevelopmentPackage() {
  if (!mainWindow) return null
  const result = await dialog.showOpenDialog(mainWindow, {
    title: '选择已解压到 D 盘的 Cetvia 整合包',
    properties: ['openDirectory'],
  })
  return result.canceled ? null : result.filePaths[0]
}

const cetvia = createCetviaLauncher({
  packageDirectory: isDev ? process.env.CETVIA_PACKAGE_ROOT : undefined,
  bundledDirectory: app.isPackaged ? path.dirname(process.execPath) : path.join(process.resourcesPath, 'cetvia'),
  chooseDirectory: isDev ? chooseDevelopmentPackage : undefined,
  openExternal: url => shell.openExternal(url),
  presentChat: options => chatView.show(options),
  onStatus: snapshot => cetviaTray?.update(snapshot),
})

const workspace = createCetviaWorkspace({ local: desktopPaths.local, services: {
  snowluma: qqManager.snowlumaSettings, bridgeStatus: qqManager.status, chatStatus: cetvia.getStatus,
  bridgeStart: async () => { await qqManager.setMode('bundled'); return qqManager.start() }, bridgeStop: qqManager.stop,
  starmapStart: async () => { await localMemory; return starmapManager.open() },
  starmapStop: starmapManager.stop, starmapStatus: starmapManager.status,
} })
const startupServices = createStartupServices({ memory: localMemory, starmap: starmapManager,
  report: result => {
    if (!result?.ok) console.warn('[Cetvia] 星图启动提示：', result?.message || result?.code)
    if (probeId) {
      try {
        const directory = createOwnDirectory(path.join(desktopPaths.local, 'desktop', 'probe'))
        const { bridgeUrl, ...publicResult } = result
        fs.writeFileSync(path.join(directory, probeId + '.star.json'), JSON.stringify({ ...publicResult, version: app.getVersion(),
          automaticallyStarted: true, blankSetup: onboarding.status().completed !== true }) + '\n', { flag: 'wx' })
      } catch { /* diagnostic failure does not change service lifecycle */ }
    }
  } })

ipcMain.handle('cetvia:onboardingStatus', event => {
  if (!ownsConsoleSurface(event)) return { ok: false, completed: false, error: '请从 Cetvia 主窗口打开首次设置。' }
  try { return distribution.state() }
  catch { return { ok: false, completed: false, error: '首次设置暂时无法读取，请检查 local 目录。' } }
})
for (const [name, route, operation] of [
  ['distributionStep', '/setup', distribution.advance], ['distributionSave', '/setup', distribution.save],
  ['modelHistory', '/chat', modelHistory.open],
  ['distributionChat', '/chat', input => modelHistory.chat(input, distribution.chat)],
  ['distributionSearchAction', '/chat', async input => {
    try { return await modelHistory.recover(input, async request => ({ ok: true, ...await (await chatTrials()).recover(request) })) }
    catch (error) { return { ok: false, error: String(error.message || '搜索恢复失败。').slice(0, 350) } }
  }],
]) {
  ipcMain.handle('cetvia:' + name, async (event, input) => {
    if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== route) return { ok: false, error: '请在对应页面操作。' }
    try { return await operation(input) }
    catch (error) { return { ok: false, error: error.userMessage || '操作失败，请检查本机设置。' } }
  })
}
for (const [name, method] of Object.entries({ onboardingSave: onboarding.save, onboardingKeepExisting: onboarding.keepExisting,
  onboardingProbe: onboarding.probe })) {
  ipcMain.handle('cetvia:' + name, async (event, input) => {
    if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/setup') return { ok: false, error: '请从首次设置页面操作。' }
    try { return await method(input) }
    catch (error) { return { ok: false, error: error.code?.startsWith('CETVIA_SETUP_') ? error.message : '设置没有完成，请检查输入和本机文件权限。' } }
  })
}
async function pickSetupFile(event, persona) {
  if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/setup') return { ok: false, reason: '请从首次设置页面选择文件。' }
  const selection = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'],
    title: persona ? '选择你自己的 Markdown 人格卡' : '选择已有桥接的 config.json',
    filters: [{ name: persona ? '人格卡' : '桥接配置', extensions: persona ? ['md', 'txt'] : ['json'] }] })
  if (selection.canceled) return { ok: false, cancelled: true }
  if (consoleRoute(event.sender) !== '/setup') return { ok: false, cancelled: true }
  const file = selection.filePaths[0]
  const info = await fs.promises.lstat(file)
  if (!info.isFile() || info.nlink !== 1 || path.relative(file, await fs.promises.realpath(file))) throw Error('invalid file')
  if (!persona) {
    if (path.basename(file).toLowerCase() !== 'config.json' || info.size > 1024 * 1024) return { ok: false, reason: '请选择已有桥接目录中的 config.json。' }
    return { ok: true, path: file }
  }
  if (!/\.(md|txt)$/i.test(file) || info.size > 256 * 1024) return { ok: false, reason: '人格卡须为不超过 256KB 的 Markdown 或文本文件。' }
  const handle = await fs.promises.open(file, 'r')
  try {
    const actual = await handle.stat()
    if (actual.ino !== info.ino || actual.dev !== info.dev || actual.nlink !== 1 || actual.size > 256 * 1024) throw Error('changed file')
    const bytes = Buffer.alloc(256 * 1024 + 1)
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
    if (bytesRead > 256 * 1024) throw Error('large file')
    return { ok: true, name: path.basename(file), text: new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead)).replace(/^\uFEFF/, '') }
  } finally { await handle.close() }
}
ipcMain.handle('cetvia:onboardingPickBridge', (event) => pickSetupFile(event, false).catch(() => ({ ok: false, reason: '这个文件不可读取，请选择本机普通配置文件。' })))
ipcMain.handle('cetvia:onboardingPickPersona', (event) => pickSetupFile(event, true).catch(() => ({ ok: false, reason: '人格卡不可读取，请使用 UTF-8 编码的本机普通文本文件。' })))
ipcMain.handle('cetvia:desktopShortcut', async event => {
  if (!ownsConsoleFrame(event) || !['/setup', '/about'].includes(consoleRoute(event.sender)) || !app.isPackaged) return { ok: false, reason: '请在已解压的 Cetvia 应用中创建快捷方式。' }
  try {
    const shortcut = path.join(app.getPath('desktop'), 'Cetvia.lnk')
    const exists = fs.existsSync(shortcut)
    if (exists && path.basename(shell.readShortcutLink(shortcut).target).toLowerCase() !== 'cetvia.exe') return { ok: false, reason: '桌面已有同名的其他快捷方式，请先重命名它。' }
    const ok = shell.writeShortcutLink(shortcut, exists ? 'update' : 'create', { target: process.execPath, cwd: packageRoot,
      description: 'Cetvia ' + app.getVersion(), icon: appIcon, iconIndex: 0, appUserModelId: 'io.cetvia.desktop' })
    return { ok, ...(ok ? {} : { reason: '快捷方式没有写入，请检查桌面目录权限。' }) }
  } catch { return { ok: false, reason: '无法写入桌面快捷方式，请检查桌面目录权限。' } }
})

for (const [name, method] of Object.entries({ workspaceRead: workspace.read, workspaceSave: workspace.save })) {
  ipcMain.handle('cetvia:' + name, async (event, page, input) => {
    const active = consoleRoute(event.sender).slice(1)
    if (!ownsConsoleFrame(event) || page !== active) return { ok: false, error: '请从对应的本机面板操作。' }
    if (!qqIntegration.isEnabled() && ['snowluma', 'accounts', 'params', 'funcs'].includes(page)) {
      return { ok: false, error: '请先在功能页启用 QQ 接入。' }
    }
    try { return await method(page, input) }
    catch (error) { return { ok: false, error: error.code?.startsWith('LOCAL_') ? error.message : '无法读写本机数据，请检查 local 目录和文件格式。' } }
  })
}
ipcMain.handle('cetvia:workspaceAction', async (event, action) => {
  if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/maint') return { ok: false, error: '请从维护页管理内置服务。' }
  if (!qqIntegration.isEnabled() && ['bridge-start', 'bridge-stop'].includes(action)) return { ok: false, error: '请先在功能页启用 QQ 接入。' }
  try { return await workspace.action(action) }
  catch (error) { return { ok: false, error: error.code?.startsWith('LOCAL_') ? error.message : '服务操作未完成，请查看运行状态。' } }
})

ipcMain.handle('cetvia:channelConnection', (event, action) => {
  if (quitPending || quitAllowed || !ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/maint') {
    return { ok: false, summary: '请从 Cetvia 主窗口的维护页操作。', checks: [] }
  }
  return channel.execute(action)
})

ipcMain.handle('cetvia:openDsh', event => {
  if (quitPending || quitAllowed || !ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/maint') {
    return { ok: false, message: '请从 Cetvia 主窗口的维护页打开 DSH。' }
  }
  return channel.openDesktop()
})

const bridgeMaintenanceActions = new Map([
  ['health', { route: '/api/panel/health/run', timeout: 130_000 }],
  ['backup', { route: '/api/panel/backup', timeout: 20_000 }],
  ['snowlumaStart', { route: '/api/panel/snowluma', body: { action: 'start' }, timeout: 25_000 }],
  ['restart', { route: '/api/restart', timeout: 15_000 }],
])
ipcMain.handle('cetvia:bridgeMaintenance', async (event, action, input) => {
  if (quitPending || quitAllowed || !ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/maint') {
    return { ok: false, error: '请从 Cetvia 主窗口的维护页操作。' }
  }
  const endpoint = bridgeMaintenanceActions.get(action)
  if (!endpoint) return { ok: false, error: '未知的维护操作。' }
  if (action === 'snowlumaStart' && !qqIntegration.isEnabled()) return { ok: false, error: '请先在功能页启用 QQ 接入。' }

  const signal = AbortSignal.timeout(endpoint.timeout)
  try {
    const headers = bridgeRequestHeaders(input)
    const response = await fetch(input.origin + endpoint.route, {
      method: 'POST', headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(endpoint.body ?? {}), redirect: 'error', signal,
    })
    const result = await response.json().catch(() => null)
    if (signal.aborted) return { ok: false, error: '维护请求超时，请刷新状态后再试。' }
    if (response.ok && result?.ok === true) return result
    const detail = result?.error?.message ?? result?.error ?? result?.message
    return { ok: false, error: typeof detail === 'string' && detail ? detail.slice(0, 300) : '桥接返回了无效的维护结果。' }
  } catch (error) {
    const detail = signal.aborted ? '维护请求超时，请刷新状态后再试。'
      : error.message === '请先连接本机桥接。' ? error.message : '无法向本机桥接提交维护请求。'
    return { ok: false, error: detail }
  }
})
ipcMain.handle('cetvia:starmapOpen', async event => {
  if (!ownsConsoleFrame(event) || !['/starmap', '/starmap/star', '/starmap/galaxy'].includes(consoleRoute(event.sender))) return { ok: false, message: '请从记忆星图页打开。' }
  try { await localMemory; return await starmapManager.open() }
  catch { return { ok: false, message: '内置星图暂时无法启动，请检查本机数据目录。' } }
})

ipcMain.handle('cetvia:openChat', event => {
  if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/chat') {
    return { ok: false, code: 'CETVIA_OPEN_FAILED' }
  }
  return cetvia.openChat()
})

ipcMain.handle('cetvia:addChatDraft', (event, text, append) => {
  if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/chat') return 'busy'
  return chatView.addDraft(text, append === true)
})

ipcMain.on('cetvia:chatBounds', (event, bounds) => {
  if (ownsConsoleFrame(event) && consoleRoute(event.sender) === '/chat') chatView.updateBounds(bounds)
})
ipcMain.on('cetvia:hideChat', event => {
  if (ownsConsoleFrame(event)) chatView.hide()
})
ipcMain.on('cetvia:chatGlass', (event, value) => {
  if (event.sender === mainWindow?.webContents && ownsConsoleFrame(event)) chatView.setGlass(value)
})
ipcMain.on('cetvia:desktopChatStatus', (event, value) => chatView.acceptStatus(event, value))
ipcMain.on('cetvia:desktopChatStar', (event, id) => {
  if (chatView.ownsDesktopChat(event) && typeof id === 'string' && id && id.length <= 512) {
    mainWindow.webContents.send('cetvia:chatStarRequested', id)
  }
})
let chatStarDraft
let chatStarGeneration = 0
const { partnerStarSession, requestPartnerStar } = require('./cetvia-bridge-chat-stars.cjs')
const starChatLocal = () => chatView.getRoot() ? path.join(chatView.getRoot(), 'local') : desktopPaths.local
ipcMain.handle('cetvia:bridgeChatStarOrigin', async (event, id, access) => {
  const inChart = () => ownsConsoleFrame(event) && ['/starmap', '/starmap/galaxy', '/starmap/star'].includes(consoleRoute(event.sender))
  if (!inChart() || typeof id !== 'string' || !/^[1-9]\d{0,15}$/.test(id)) return null
  try {
    const session = await partnerStarSession(desktopPaths.local, access)
    const result = await requestPartnerStar(session, { action: 'origin', id })
    return inChart() ? result : null
  } catch { return null }
})
ipcMain.handle('cetvia:chatStar', async (event, action, input) => {
  const active = () => ownsConsoleFrame(event) && consoleRoute(event.sender) === '/chat'
  if (!active()) return { error: '请从聊天页选择一条消息。' }
  let target
  try {
    if (action === 'prepare') {
      const generation = ++chatStarGeneration
      chatStarDraft = undefined
      let candidate
      if (input?.source === 'desktop' && typeof input.id === 'string' && input.id.length <= 512) {
        candidate = await chatView.starCandidate(input.id)
      } else if (input?.source === 'model' && distribution.state().providerChat) {
        candidate = require('./cetvia-chat-stars.cjs').modelCandidate(input)
      } else return { error: '这条消息来自另一个聊天模式。' }
      if (!active() || generation !== chatStarGeneration) return { error: '聊天选择已变化。' }
      target = candidate.chatMode === 'existing-bridge' ? 'bridge' : 'local'
      let saved = null, signature, disabled = false
      if (target === 'bridge') {
        const session = await partnerStarSession(starChatLocal(), input.access)
        signature = session.signature
        saved = await requestPartnerStar(session, { action, key: candidate.key })
      } else {
        const memory = await localMemory
        if (!memory) return { target, error: '本机记忆库暂时不可用。' }
        try { saved = memory.chatStarState(candidate.key) }
        catch (error) {
          if (error.code !== 'CETVIA_MEMORY_DISABLED') throw error
          disabled = true
        }
      }
      if (!active() || generation !== chatStarGeneration) return { error: '聊天选择已变化。' }
      chatStarDraft = { ...candidate, target, signature }
      return { target, token: candidate.token, selected: candidate.selected, question: candidate.question, saved, disabled }
    }
    const draft = chatStarDraft
    if (!active() || !draft || draft.token !== input?.token) return { error: '请重新选择消息。' }
    if (action === 'close') { chatStarDraft = undefined; return {} }
    if (!['save', 'undo'].includes(action)) return { error: '无法识别星辰操作。' }
    target = draft.target
    const messages = input.includeQuestion === true && draft.question ? [draft.question, draft.selected] : [draft.selected]
    if (target === 'bridge') {
      const session = await partnerStarSession(starChatLocal(), input.access)
      if (draft !== chatStarDraft || !active() || session.signature !== draft.signature) return { target, error: '桥接或聊天选择已变化，请重新打开这条消息。' }
      const request = action === 'save' ? { action, key: draft.key, title: input.title, messages }
        : { action, key: draft.key, stamp: input.stamp, revision: input.revision }
      return { target, saved: await requestPartnerStar(session, request) }
    }
    const memory = await localMemory
    if (!memory || draft !== chatStarDraft || !active()) return { target, error: '请重新打开这条消息。' }
    if (action === 'save') return { target, saved: memory.saveChatStar({ key: draft.key, title: input.title, messages, enableMemory: input.enableMemory === true }) }
    memory.undoChatStar(draft.key, input.stamp, input.revision)
    return { target, saved: null }
  } catch (error) {
    const errors = {
      CETVIA_MEMORY_DISABLED: '本机记忆已关闭。你可以启用并保存这条消息。',
      CETVIA_STAR_CONFLICT: '星辰已被修改或移除，请重新打开查看。',
      CETVIA_MEMORY_INPUT_INVALID: '请检查星辰标题和原文长度。',
      CETVIA_STAR_TOO_LONG: '原文过长，可以取消附带上一问后再试。',
      CETVIA_STAR_BRIDGE_CHANGED: '当前聊天和伙伴星图的桥接配置不一致，请重新连接后再试。',
      CETVIA_STAR_BRIDGE_AUTH: '请在 Cetvia 登录当前聊天使用的本机桥接，再打开这条消息。',
      CETVIA_STAR_BRIDGE_UPDATE: '当前桥接版本还不能从聊天保存星辰，请更新并重启桥接。',
      CETVIA_STAR_BRIDGE_UNREACHABLE: '暂时无法连接伙伴星图，请检查桥接连接后重新打开。',
      CETVIA_STAR_UNAVAILABLE: '伙伴星图暂时无法读写，请检查桥接星图状态。',
      CETVIA_STAR_WRITE_PAUSED: '伙伴当前处于自由时段，星图暂停写入。可以在自由时段结束后再保存。',
    }
    return { target, error: errors[error.code] || '无法读取或保存这条消息，请重新打开。', disabled: target === 'local' && error.code === 'CETVIA_MEMORY_DISABLED' }
  }
})
ipcMain.handle('cetvia:chatStatus', event => ownsConsoleFrame(event) ? chatView.getStatus() : null)
ipcMain.handle('cetvia:chatContext', async (event, selection) => {
  const active = () => ownsConsoleFrame(event) && consoleRoute(event.sender) === '/chat'
  if (!active()) return null
  const root = chatView.getRoot()
  const local = root ? path.join(root, 'local') : desktopPaths.local
  const { readJson, readFileBounded } = require('./cetvia-external-send.cjs')
  const { readChatContext } = require('./cetvia-chat-context.cjs')
  const { jsonBody } = require('./cetvia-qq-status.cjs')
  async function panel(cfg, endpoint) {
    const bridge = await readJson(cfg.bridgeConfig, 1024 * 1024)
    const token = bridge.consoleToken || (await readFileBounded(path.join(path.dirname(cfg.bridgeConfig), 'state', 'console-token'), 512))?.toString('utf8').trim()
    const headers = bridgeRequestHeaders({ origin: cfg.origin.replace(/\/$/, ''), token })
    if (!active()) throw Error()
    const res = await fetch(new URL(endpoint, cfg.origin), { headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(3500) })
    if (!res.ok) { await res.body?.cancel(); throw Error() }
    return jsonBody(res, 256 * 1024)
  }
  try {
    const value = await readChatContext({ local, provider: distribution.state(),
      readSettings: async directory => {
        const { readSettings } = await import(pathToFileURL(path.join(root || packageRoot, 'app-core/integrated/settings.mjs')).href)
        return readSettings(directory)
      },
      bridgeContext: cfg => panel(cfg, '/api/panel/context'),
      registry: async cfg => {
        if (cfg) return panel(cfg, '/api/panel/modules')
        const { createLocalAbilities } = await import(pathToFileURL(path.join(packageRoot, 'cetviabridge/abilities/local-abilities.mjs')).href)
        return createLocalAbilities(local).panel('abilityRegistry', {})
      },
      extensions: async () => {
        const { createCetviaAbilityClient } = await import(pathToFileURL(path.join(packageRoot, 'cetviabridge/abilities/extension-tools.mjs')).href)
        return createCetviaAbilityClient({ base: moduleClient.settings().origin,
          credentialsFile: path.join(toolsData, 'state', 'gateway-credentials.json') }).list()
      },
      trial: async ref => (await chatTrials()).select(ref),
    }, selection)
    return active() ? value : null
  } catch { return null }
})
ipcMain.handle('cetvia:bridgeOrigin', event => ownsConsoleFrame(event) && consoleRoute(event.sender) === '/login'
  ? readConfiguredBridgeOrigin(desktopPaths.local).then(origin => origin ?? desktopPaths.bridgeOrigin ?? '')
  : '')
ipcMain.handle('cetvia:consoleAccess', async (event, preferLocal) => {
  if (!ownsConsoleSurface(event) || !['', '/', '/chat', '/login', '/setup'].includes(consoleRoute(event.sender))) {
    return { ok: false, origin: '', reason: '仅应用启动或登录页可读取本机连接状态。' }
  }
  try { return await consoleAccess.load({ preferLocal: preferLocal === true }) }
  catch { return { ok: false, origin: '', reason: '读取本机令牌失败；可手动填写访问令牌。' } }
})
ipcMain.handle('cetvia:rememberConsoleAccess', async (event, input) => {
  if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/login') return { ok: false, reason: '仅登录页可保存访问令牌。' }
  try { return await consoleAccess.remember(input) }
  catch { return { ok: false, reason: '无法保存本机访问令牌；请检查 local 数据目录。' } }
})
ipcMain.handle('cetvia:about', event =>
  ownsConsoleFrame(event) && consoleRoute(event.sender) === '/about' ? readSignature() : null)
for (const [name, method] of Object.entries({ usageDashboard: usageDashboard.read, usageBalance: usageDashboard.balance })) {
  ipcMain.handle('cetvia:' + name, async (event, input) => {
    if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/dashboard') return { ok: false, message: '请从 Cetvia 仪表盘读取用量。' }
    try { return await method(input) }
    catch { return { ok: false, message: '用量暂不可读取，请检查当前实例的连接。' } }
  })
}

ipcMain.handle('cetvia:integrationQqStatus', event => ({ enabled: ownsConsoleSurface(event) && qqIntegration.isEnabled() }))
ipcMain.handle('cetvia:integrationQqSetEnabled', (event, enabled) => {
  if (quitPending || quitAllowed || !ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/funcs') {
    throw Error('请从 Cetvia 主窗口的功能页操作。')
  }
  return qqIntegration.setEnabled(enabled)
})

function ownsQqFrame(event) {
  return qqIntegration.isEnabled() && ownsConsoleFrame(event) && consoleRoute(event.sender) === '/qq'
}

for (const [name, method] of Object.entries({ qqExternalSettings: externalQq.settings,
  qqExternalConfigure: externalQq.configure,
  qqExternalPickImage: externalQq.pickImage, qqExternalSend: externalQq.send })) {
  ipcMain.handle('cetvia:' + name, async (event, argument) => {
    if (!ownsQqFrame(event)) return null
    try { return await method(argument) }
    catch (error) {
      const code = ['CETVIA_MEDIA_TOO_LARGE', 'CETVIA_MEDIA_INVALID'].includes(error?.code)
        ? error.code : 'CETVIA_EXTERNAL_UNAVAILABLE'
      return name === 'qqExternalSettings' ? null : name === 'qqExternalSend'
        ? { status: 'unknown', serverConfirmed: false, code }
        : { ok: false, error: code }
    }
  })
}

for (const [name, method] of Object.entries({
  qqStatus: qqManager.status, qqStart: qqManager.start, qqStop: qqManager.stop,
  qqSetMode: qqManager.setMode, qqSetPort: qqManager.setPort,
  qqSettings: qqManager.settingsView, qqConfigure: qqManager.configure,
  qqSnowlumaSettings: qqManager.snowlumaSettings, qqSnowlumaConfigure: qqManager.snowlumaConfigure,
  qqSnowlumaStart: qqManager.snowlumaStart, qqSnowlumaStop: qqManager.snowlumaStop,
})) {
  ipcMain.handle('cetvia:' + name, async (event, argument) => {
    if (!ownsQqFrame(event)) return null
    try { return await method(argument) } catch { return null }
  })
}

ipcMain.handle('cetvia:qqOpenSetup', async event => {
  if (!ownsQqFrame(event)) return false
  try {
    const result = await qqManager.status()
    if (!ownsQqFrame(event) || result?.mode !== 'bundled' || ![5099, 5100].includes(result.webUiPort)) return false
    await shell.openExternal('http://127.0.0.1:' + result.webUiPort + '/')
    return true
  } catch { return false }
})

const qqUiActions = new Set(['listStickers', 'getSticker', 'deleteSticker', 'collectSticker', 'sendPrivate', 'sendGroup',
  'importLocalVoices', 'auditLog', 'selfCheck', 'getReceipt', 'stopSending']);
ipcMain.handle('cetvia:qqTool', async (event, name, args) => {
  if (!ownsQqFrame(event) || !qqUiActions.has(name)) return { ok: false, error: 'CETVIA_TOOL_NOT_FOUND' }
  try { return await qqManager.tool(name, args ?? {}) } catch { return { ok: false, error: 'CETVIA_TOOL_FAILED' } }
})

ipcMain.handle('cetvia:qqPickMedia', async (event, kind, note) => {
  if (!ownsQqFrame(event) || !['image', 'sticker'].includes(kind) || (note !== undefined &&
      (typeof note !== 'string' || note.length > 80))) return { ok: false, error: 'CETVIA_TOOL_INPUT_INVALID' }
  try {
    const selection = await dialog.showOpenDialog(mainWindow, { properties: ['openFile'],
      filters: [{ name: '图片', extensions: kind === 'sticker' ? ['png', 'gif', 'webp'] : ['png', 'gif', 'webp', 'jpeg', 'jpg'] }] })
    if (selection.canceled || !ownsQqFrame(event)) return { ok: false, error: 'CETVIA_MEDIA_SELECTION_CANCELLED' }
    const file = selection.filePaths[0]
    const limit = (kind === 'sticker' ? 1 : 10) * 1024 * 1024
    const handle = await fs.promises.open(file, 'r')
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size < 1) return { ok: false, error: 'CETVIA_MEDIA_INVALID' }
      if (stat.size > limit) return { ok: false, error: 'CETVIA_MEDIA_TOO_LARGE' }
      const bytes = Buffer.alloc(stat.size + 1)
      let offset = 0
      while (offset < bytes.length) {
        const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset !== stat.size) return { ok: false, error: 'CETVIA_MEDIA_INVALID' }
      return await qqManager.tool(kind === 'sticker' ? 'importSticker' : 'importImage',
        { name: path.basename(file), note, base64: bytes.subarray(0, offset).toString('base64') })
    } finally { await handle.close() }
  } catch { return { ok: false, error: 'CETVIA_MEDIA_INVALID' } }
})

function ownsLocalMemoryFrame(event) {
  return ownsConsoleFrame(event) && ['/local-memory', '/starmap', '/starmap/star', '/starmap/galaxy'].includes(consoleRoute(event.sender))
}

// A cold search can read the same authorized bridge history as the chat page,
// without bringing a window forward or starting DSH to service a keystroke.
let pendingSearchState
async function coldChatState() {
  const root = chatView.getRoot() || packageRoot
  const local = chatView.getRoot() ? path.join(root, 'local') : desktopPaths.local
  const loadIntegrated = name => import(pathToFileURL(path.join(root, 'app-core', 'integrated', name + '.mjs')).href)
  const settings = await (await loadIntegrated('settings')).readSettings(local)
  if (settings.mode !== 'existing-bridge' || chatView.getRoot()) return chatView.readSearchState(root)
  const client = (await loadIntegrated('existing-bridge')).createExistingBridgeDialogue(settings.existingBridge)
  try {
    const state = await client.state()
    if (!state?.messages?.length && state.error) throw Error('聊天暂时不可用。')
    return { ...state, ok: true, chatMode: settings.mode }
  } finally { await client.close() }
}
async function searchCurrentChat(query) {
  if (distribution.state().providerChat) return []
  if (consoleRoute() === '/chat' && chatView.getRoot()) return chatView.findMessages(query)
  pendingSearchState ??= coldChatState().finally(() => { pendingSearchState = undefined })
  try { return findHistory(await pendingSearchState, query) } catch { return null }
}
ipcMain.handle('cetvia:searchContent', async (event, text, includeChat) => {
  const allowed = () => ownsConsoleFrame(event) && searchAvailable()
  const query = typeof text === 'string' && text.trim().replace(/\s+/gu, ' ')
  if (!allowed() || !query || query.length > 128) return null
  const [chats, stars] = await Promise.all([
    includeChat === true ? searchCurrentChat(query).catch(() => null) : [],
    localMemory.then(memory => memory?.list({ query, limit: 8 }).items.map(item => ({
      key: item.level + ':' + item.id, title: item.title || '本机记忆',
      detail: excerpt(item.content, query.toLowerCase()),
    })) ?? []).catch(() => null),
  ])
  return allowed() ? { chats, stars } : null
})
ipcMain.handle('cetvia:focusChatResult', (event, key) => {
  if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/chat' || typeof key !== 'string') return false
  if (/^history-[a-f\d]{64}$/.test(key)) return chatView.focusHistoryMessage(key)
  return /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(key) && chatView.focusMessage(key)
})

ipcMain.handle('cetvia:memoryList', async event => {
  if (!ownsLocalMemoryFrame(event)) return null
  try {
    const memory = await localMemory
    return memory ? { ...memory.status(), items: memory.list({ limit: 100 }).items } : null
  } catch { return null }
})
function starMemoryReference(event, key) {
  if (!ownsConsoleFrame(event) || !['/starmap', '/starmap/star', '/starmap/galaxy'].includes(consoleRoute(event.sender))) return null
  const match = typeof key === 'string' && /^(soul|user|project|fact|lesson|topic|rules):([A-Za-z0-9_-]{1,64})$/.exec(key)
  return match ? { level: match[1], id: match[2] } : null
}
ipcMain.handle('cetvia:starMemoryRead', async (event, key, origin) => {
  const entry = starMemoryReference(event, key)
  if (!entry) return null
  try { return (await localMemory)?.read(entry, { withOrigin: origin === true }) ?? null } catch { return null }
})
ipcMain.handle('cetvia:starMemoryCorrect', async (event, input) => {
  const entry = starMemoryReference(event, input?.key)
  if (!entry || !Number.isSafeInteger(input.updatedAt) || typeof input.title !== 'string' || typeof input.content !== 'string') return false
  try { return Boolean((await localMemory)?.update({ ...entry, title: input.title, content: input.content }, input.updatedAt)) }
  catch { return false }
})
ipcMain.handle('cetvia:memoryEnabled', async (event, enabled) => {
  if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/local-memory' || typeof enabled !== 'boolean') return null
  try { return (await localMemory)?.setEnabled(enabled) ?? null } catch { return null }
})
ipcMain.handle('cetvia:memoryRemember', async (event, entry) => {
  if (!ownsConsoleFrame(event) || consoleRoute(event.sender) !== '/local-memory' || !entry ||
      typeof entry.level !== 'string' || typeof entry.content !== 'string' ||
      (entry.project !== undefined && typeof entry.project !== 'string')) return false
  try { return Boolean((await localMemory)?.remember({ level: entry.level, content: entry.content, project: entry.project })) }
  catch { return false }
})

// ── 主窗口 ──────────────────────────────────────────────────────────────
function createWindow() {
  const st = readJson(STATE_FILE, { width: 1280, height: 820 })
  mainWindow = new BrowserWindow({
    width: typeof st.width === 'number' ? st.width : 1280,
    height: typeof st.height === 'number' ? st.height : 820,
    x: st.x,
    y: st.y,
    minWidth: 980,
    minHeight: 640,
    title: 'Cetvia',
    show: false,
    backgroundColor: '#08182b',
    icon: appIcon,
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  })

  mainWindow.setMenuBarVisibility(false)
  Menu.setApplicationMenu(null)
  mainWindow.once('ready-to-show', () => startupIntro.markReady())
  mainWindow.webContents.once('did-finish-load', () => startupIntro.markReady())
  mainWindow.webContents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => {
    if (isMainFrame !== false) { startupIntro.markReady(); startupIntro.skip() }
  })

  if (isDev) {
    mainWindow.loadURL('http://127.0.0.1:5173/#/chat')
  } else {
    const window = mainWindow
    void window.loadFile(indexFile, { hash: '/chat' }).then(() => recordDesktopProbe(window)).catch(error => {
      console.error('[Cetvia] 主窗口加载或验收记录失败', error.code ?? error.message)
    })
  }

  mainWindow.webContents.on('before-input-event', openSearchOnKey)
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  mainWindow.webContents.on('will-navigate', (event, legacyUrl) => {
    if ((event.url ?? legacyUrl)?.split('#', 1)[0] !== consoleSurface) event.preventDefault()
  })
  function restrictFrameNavigation(event, legacyUrl) {
    const url = event.url ?? legacyUrl
    const frames = [event.frame, event.initiator]
    if (frames.some(frame => frame?.url?.startsWith(wallpaperScheme + ':')) &&
        !url?.startsWith(wallpaperScheme + ':')) event.preventDefault()
    const moduleFrame = event.frame?.name === 'cetvia-module-page'
    const fromModule = frames.some(frame => frame?.name === 'cetvia-module-page' || frame?.url === 'about:srcdoc' ||
      frame?.url && frame.url === activeModuleView?.url)
    if (fromModule || moduleFrame) {
      const permitted = consoleRoute() === '/funcs' && activeModuleView && moduleFrame &&
        event.frame.parent === mainWindow.webContents.mainFrame &&
        ((url === 'about:srcdoc' && (!event.initiator || event.initiator === mainWindow.webContents.mainFrame)) ||
          url === activeModuleView.url)
      if (!permitted) event.preventDefault()
    }
  }
  mainWindow.webContents.on('will-frame-navigate', restrictFrameNavigation)
  mainWindow.webContents.on('will-redirect', restrictFrameNavigation)
  mainWindow.webContents.on('did-navigate-in-page', (event, _legacyUrl, legacyMainFrame) => {
    if (!(event.isMainFrame ?? legacyMainFrame)) return
    const route = consoleRoute()
    if (route !== '/chat') chatView.hide()
    if (route !== '/funcs') activeModuleView = undefined
  })

  mainWindow.on('close', event => {
    writeJson(STATE_FILE, mainWindow.getBounds())
    if (!quitAllowed) {
      event.preventDefault()
      if (cetviaTray) mainWindow.hide()
      else requestQuit()
      return
    }
    chatView.hide()
  })
  mainWindow.on('closed', () => {
    activeModuleView = undefined
    mainWindow = null
  })
}

function showWindow() {
  if (quitPending || quitAllowed) return
  if (!mainWindow) createWindow()
  if (startupIntro.isActive()) { startupIntro.focus(); return }
  revealMainWindow()
}

function revealMainWindow() {
  if (quitPending || quitAllowed || !mainWindow || mainWindow.isDestroyed()) return
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
  try { recordDesktopProbe(mainWindow) } catch (error) {
    console.warn('[Cetvia] 窗口验收记录失败', error.code ?? error.message)
  }
}

function requestQuit() {
  app.quit()
}

// ── 采集指示器（贴边光晕 + 顶部状态条，参数照抄 dsh-see-now） ──────────
function createIndicator() {
  if (indicatorWindow) return indicatorWindow
  const disp = screen.getPrimaryDisplay()
  indicatorWindow = new BrowserWindow({
    x: disp.bounds.x,
    y: disp.bounds.y,
    width: disp.bounds.width,
    height: disp.bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    show: false,
    title: 'Cetvia 屏幕指示器',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  })
  indicatorWindow.setIgnoreMouseEvents(true, { forward: true })
  indicatorWindow.setAlwaysOnTop(true, 'screen-saver')
  indicatorWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  indicatorWindow.loadFile(path.join(__dirname, 'indicator.html'))
  indicatorWindow.on('closed', () => {
    indicatorWindow = null
  })
  return indicatorWindow
}

function showIndicator() {
  const w = createIndicator()
  if (!w.isVisible()) w.showInactive()
}

function hideIndicator() {
  if (indicatorWindow && indicatorWindow.isVisible()) indicatorWindow.hide()
}

// ── 语音转文字（按住说话）────────────────────────────────────────────────
// 读 Cetvia 本地 asr.json：
//   {api:'chat-audio', baseUrl:'https://api.xiaomimimo.com/v1', model:'mimo-v2.5-asr', language:'zh', key}
// chat-audio 协议 = /chat/completions + messages[].content[].input_audio（音频走 base64）
function readAsrConfig() {
  const cfg = readJson(desktopPaths.asrFile, {})
  if (!cfg || !cfg.baseUrl) return null
  return {
    baseUrl: String(cfg.baseUrl).replace(/\/+$/, ''),
    key: String(cfg.key ?? ''),
    model: String(cfg.model ?? 'mimo-v2.5-asr'),
    language: String(cfg.language ?? 'zh'),
  }
}

// ffmpeg：优先用 config.json 里配的那个，再试 PATH
function ffmpegBin() {
  if (process.env.WC_FFMPEG && fs.existsSync(process.env.WC_FFMPEG)) return process.env.WC_FFMPEG
  const cfg = readJson(BRIDGE_CONFIG, {})
  const configured = cfg?.socialV2?.voice?.ffmpegPath
  if (configured && fs.existsSync(configured)) return configured
  return 'ffmpeg'
}

// ASYNC_FFMPEG_V1（2026-11-25 修 GPT 审查 #3）：
// 原来用 spawnSync —— 转码最长 25 秒，这期间**主进程事件循环被占死**，
// 窗口操作、采集指示器、其他页面与主进程的 IPC 全部卡住。
// 改成异步 spawn：不阻塞事件循环，带超时/体积上限，超时就杀掉进程并报错。
function toWavFromWebm(webmBuffer) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(desktopPaths.temp, `whale-ptt-${Date.now()}.webm`)
    try {
      fs.writeFileSync(tmp, webmBuffer)
    } catch (e) {
      reject(e)
      return
    }
    const cleanup = () => {
      try {
        fs.unlinkSync(tmp)
      } catch {
        /* 删不掉不影响 */
      }
    }
    const proc = spawn(ffmpegBin(), [
      '-hide_banner', '-loglevel', 'error', '-i', tmp,
      '-ar', '16000', '-ac', '1', '-f', 'wav', 'pipe:1',
    ])
    const chunks = []
    let size = 0
    let errText = ''
    let settled = false
    const finish = (fn, arg) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      cleanup()
      fn(arg)
    }
    const timer = setTimeout(() => {
      try {
        proc.kill('SIGKILL')
      } catch {
        /* 已退出 */
      }
      finish(reject, new Error('转码超时（25 秒）'))
    }, 25000)
    proc.stdout.on('data', (d) => {
      size += d.length
      if (size > 32 * 1024 * 1024) {
        try {
          proc.kill('SIGKILL')
        } catch {
          /* 已退出 */
        }
        finish(reject, new Error('录音太大'))
        return
      }
      chunks.push(d)
    })
    proc.stderr.on('data', (d) => {
      errText = (errText + d.toString()).slice(-400)
    })
    proc.on('error', (e) => finish(reject, e))
    proc.on('close', (code) => {
      if (code === 0 && chunks.length) finish(resolve, Buffer.concat(chunks))
      else finish(reject, new Error(errText.trim().slice(0, 160) || `ffmpeg 退出码 ${code}`))
    })
  })
}

ipcMain.handle('see:transcribe', async (event, payload) => {
  if (!ownsSeeFrame(event)) return { ok: false, error: '请从看屏幕页面使用语音识别' }
  const cfg = readAsrConfig()
  if (!cfg) return { ok: false, error: 'Cetvia 尚未配置语音识别' }
  const raw = String(payload?.audio ?? '')
  if (!raw) return { ok: false, error: '没录到声音' }
  let b64 = raw
  try {
    // 页面传的是 webm/opus；转成 wav 再交给 ASR
    const wav = await toWavFromWebm(Buffer.from(raw, 'base64'))
    b64 = wav.toString('base64')
  } catch (e) {
    return { ok: false, error: '转码失败：' + String((e && e.message) || e) }
  }
  try {
    const res = await fetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          {
            role: 'user',
            // MiMo 的 ASR 网关自己注入提示词，**不能带 text part**
            // （带 text 会 400：ASR request must not include text parts）
            content: [{ type: 'input_audio', input_audio: { data: b64, format: 'wav' } }],
          },
        ],
        max_tokens: 400,
      }),
      signal: AbortSignal.timeout(60000),
    })
    const body = await res.json().catch(() => ({}))
    if (!res.ok) return { ok: false, error: body?.error?.message || `HTTP ${res.status}` }
    const text = String(body?.choices?.[0]?.message?.content ?? '').trim()
    return text ? { ok: true, text } : { ok: false, error: '没听清（转写为空）' }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
})

// ── 弹幕层（照旧小窗的弹幕模式：她的话从屏幕下方飘过，点击穿透） ────────
function createDanmaku() {
  if (danmakuWindow) return danmakuWindow
  const disp = screen.getPrimaryDisplay()
  danmakuWindow = new BrowserWindow({
    x: disp.bounds.x,
    y: disp.bounds.y,
    width: disp.bounds.width,
    height: disp.bounds.height,
    frame: false,
    transparent: true,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    show: false,
    title: profileService.output().displayName + ' · 弹幕',
    webPreferences: { contextIsolation: true, nodeIntegration: false },
  })
  danmakuWindow.setIgnoreMouseEvents(true, { forward: true })
  danmakuWindow.setAlwaysOnTop(true, 'screen-saver')
  danmakuWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
  danmakuWindow.loadFile(path.join(__dirname, 'danmaku.html')).then(() => {
    if (danmakuWindow && !danmakuWindow.isDestroyed()) danmakuWindow.webContents.executeJavaScript('document.title=' + JSON.stringify(profileService.output().displayName + ' · 弹幕')).catch(() => {})
  })
  danmakuWindow.on('closed', () => {
    danmakuWindow = null
  })
  return danmakuWindow
}

function pushDanmaku(text) {
  if (!danmakuOn || fullscreenQuiet.status().active || !text) return
  const w = createDanmaku()
  const send = () => {
    if (!danmakuOn || fullscreenQuiet.status().active || w.isDestroyed()) return
    w.webContents.executeJavaScript(`window.__danmaku && window.__danmaku.push(${JSON.stringify(String(text))})`).catch(() => {})
    if (!w.isVisible()) w.showInactive()
  }
  if (w.webContents.isLoading()) w.webContents.once('did-finish-load', send)
  else send()
}

ipcMain.handle('see:setDanmaku', (event, on) => {
  if (!ownsSeeFrame(event)) return
  danmakuOn = Boolean(on)
  if (danmakuOn && !fullscreenQuiet.status().active) {
    const w = createDanmaku()
    if (!w.isVisible()) w.showInactive()
  } else if (danmakuWindow) {
    danmakuWindow.hide()
  }
  return { ok: true, on: danmakuOn }
})

// ── 抓屏 ────────────────────────────────────────────────────────────────
// MULTI_SCREEN_V1（修 GPT 审查 #11）：不再默认抓「第一个屏幕」。
// 选鼠标当前所在的那块屏——用户点开始看时，鼠标一般就在他想分享的屏上。
function displayUnderCursor() {
  try {
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
  } catch {
    return screen.getPrimaryDisplay()
  }
}

async function screenSource(thumb) {
  const disp = displayUnderCursor()
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: thumb })
  if (!sources.length) return null
  const match = sources.find((s) => String(s.display_id) === String(disp.id))
  return match ?? sources[0]
}

// 路径/地址可覆盖（修 #11 的"解除机器路径绑定"）
const BRIDGE_CONFIG = desktopPaths.bridgeConfigFile
const BRIDGE_TOKEN = desktopPaths.bridgeTokenFile

// 主路径：getDisplayMedia 拿一条 GPU 桌面流（DXGI），页面直接塞进 <video>，
// 不再每秒枚举窗口 + 编码 PNG —— 那套会让鼠标明显发涩。
function allowScreenStream() {
  try {
    session.defaultSession.setDisplayMediaRequestHandler(
      async (request, callback) => {
        if (consoleRoute() !== '/see' || request.frame !== mainWindow.webContents.mainFrame || !request.userGesture) {
          callback({})
          return
        }
        try {
          const src = await screenSource({ width: 0, height: 0 })
          if (!src) {
            callback({})
            return
          }
          callback({ video: src, audio: false })
        } catch {
          callback({})
        }
      },
      { useSystemPicker: false },
    )
  } catch (e) {
    console.warn('[see] 桌面流授权不可用：', e && e.message)
  }
}

// 兜底路径：真正的单帧抓取，只在流拿不到时用
ipcMain.handle('see:frame', async event => {
  if (!ownsSeeFrame(event)) return null
  try {
    const src = await screenSource({ width: 960, height: 540 })
    if (!src) return null
    const img = src.thumbnail
    if (img.isEmpty()) return null
    showIndicator()
    return img.toDataURL()
  } catch {
    return null
  }
})

let nudged = 0
ipcMain.on('see:startCapture', event => {
  if (!ownsSeeFrame(event)) return
  captureActive = true
  setCaptureMark(true)
  pinOldWindowHidden()
  showIndicator()
  // 点开始看 = 把她叫过来一起看（她 enter 看屏幕后，说的每句话都会写进 chat.jsonl）
  if (Date.now() - nudged < 60_000) return   // 一分钟内只叫一次，别刷屏
  nudged = Date.now()
  void deliverToHer(
    '【看屏幕】主人刚点了「开始看屏幕」，画面和你说的话都在控制台那一栏。' +
      '你现在用 see_now 开始看；主人打的字会写进 chat.jsonl —— 这条提醒和它可能重复，按一条回就行。',
  )
})

ipcMain.on('see:stopCapture', event => {
  if (!ownsConsoleFrame(event)) return
  captureActive = false
  setCaptureMark(false)
  hideIndicator()
})

// ── chat.jsonl 读写 ────────────────────────────────────────────────────
function parseChatChunk(chunk, carry) {
  const text = carry + chunk
  const lines = text.split('\n')
  const rest = lines.pop() ?? ''
  const out = []
  for (const line of lines) {
    const s = line.trim()
    if (!s) continue
    try {
      const obj = JSON.parse(s)
      if (obj && (obj.role === 'user' || obj.role === 'assistant' || obj.role === 'meta')) {
        const text = String(obj.text ?? '')
        if (!text) continue
        const at = Number(obj.at ?? 0) || 0
        // MSG_ID_V1（2026-11-25 修 GPT 审查 #1）：每条消息给个稳定 id，界面按它去重，
        // 这样"发送"就不必再靠把读取游标推到末尾来防重，未读的回复也就不会被跳过。
        const id = String(obj.id ?? `${at}|${obj.role}|${text.slice(0, 40)}`)
        out.push({ id, role: obj.role, text, at })
      }
    } catch {
      /* 坏行跳过 */
    }
  }
  return { out, rest }
}

function readFrom(file, offset) {
  const st = fs.statSync(file)
  if (st.size < offset) offset = 0
  const fd = fs.openSync(file, 'r')
  try {
    const len = Math.max(0, st.size - offset)
    const buf = Buffer.alloc(len)
    if (len) fs.readSync(fd, buf, 0, len, offset)
    return { buf, size: st.size }
  } finally {
    fs.closeSync(fd)
  }
}

ipcMain.handle('see:chatInit', event => {
  if (!ownsSeeFrame(event)) return { messages: [] }
  try {
    if (!fs.existsSync(CHAT_FILE)) {
      chatOffset = 0
      chatCarry = ''
      return { messages: [] }
    }
    const st = fs.statSync(CHAT_FILE)
    const start = Math.max(0, st.size - 96 * 1024)
    const { buf } = readFrom(CHAT_FILE, start)
    const lines = buf.toString('utf8').split('\n')
    if (start > 0) lines.shift()
    const parsed = parseChatChunk(lines.join('\n') + '\n', '')
    chatOffset = st.size
    chatCarry = ''
    return { messages: parsed.out.slice(-80) }
  } catch (e) {
    return { messages: [], error: String((e && e.message) || e) }
  }
})

ipcMain.handle('see:chatPoll', event => {
  if (!ownsSeeFrame(event)) return { messages: [] }
  try {
    if (!fs.existsSync(CHAT_FILE)) return { messages: [] }
    const st = fs.statSync(CHAT_FILE)
    if (st.size === chatOffset) return { messages: [] }
    const { buf } = readFrom(CHAT_FILE, chatOffset)
    chatOffset = st.size
    const parsed = parseChatChunk(buf.toString('utf8'), chatCarry)
    chatCarry = parsed.rest
    for (const m of parsed.out) {
      if (m.role === 'assistant') pushDanmaku(m.text)
    }
    return { messages: parsed.out }
  } catch (e) {
    return { messages: [], error: String((e && e.message) || e) }
  }
})

// 桥接的 owner 与令牌（用来把话真正送到她那边）
// 见上面的 BRIDGE_CONFIG / BRIDGE_TOKEN（可用 WC_BRIDGE_CONFIG / WC_BRIDGE_TOKEN 覆盖）

function bridgeTarget() {
  if (!BRIDGE_CONFIG || !BRIDGE_TOKEN || !desktopPaths.bridgeOrigin) return null
  const cfg = readJson(BRIDGE_CONFIG, {})
  const token = (() => {
    try {
      return fs.readFileSync(BRIDGE_TOKEN, 'utf8').trim()
    } catch {
      return ''
    }
  })()
  const ownerQQ = String(cfg.ownerQQ ?? '').trim()
  if (!token || !ownerQQ) return null
  return { token, key: `private:${ownerQQ}` }
}

/**
 * 发一句话给她。
 *
 * 关键：光写 chat.jsonl 不够——那条流只有**她正在看屏幕时**才有人消费。
 * 所以同时走桥接的 notify-ai，保证她无论在不在看屏幕都收到。
 */
async function deliverToHer(text) {
  const target = bridgeTarget()
  if (!target) return { ok: false, error: '找不到桥接配置或令牌' }
  try {
    const res = await fetch(desktopPaths.bridgeOrigin + '/api/console/notify-ai', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-console-token': target.token },
      // replyTo:'console' = 这句话来自小窗，她这轮的回话请投回小窗、不要发 QQ
      body: JSON.stringify({ key: target.key, message: text, replyTo: 'console' }),
      redirect: 'error',
      signal: AbortSignal.timeout(15000),
    })
    const body = await res.json().catch(() => ({}))
    return { ok: res.ok && body.ok !== false, error: body.error }
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) }
  }
}

ipcMain.handle('see:chatSend', async (event, text) => {
  if (!ownsSeeFrame(event)) return { ok: false, error: '请从看屏幕页面发送' }
  const s = String(text ?? '').trim()
  if (!s) return { ok: false, error: '空消息' }
  const id = `u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  const at = Date.now()
  try {
    fs.mkdirSync(path.dirname(CHAT_FILE), { recursive: true })
    fs.appendFileSync(CHAT_FILE, JSON.stringify({ id, role: 'user', text: s, at }) + '\n', 'utf8')
    // 注意：**不要**再把 chatOffset 推到末尾。游标只由 poll 推进，
    // 否则她刚刚说、页面还没读的那句会被一起跳过（GPT 审查 #1 复现过）。
  } catch (e) {
    return { ok: false, delivered: false, error: String((e && e.message) || e) }
  }
  const sent = await deliverToHer(s)
  // DELIVERY_V1（修 #2）：把"真送到了没有"如实交给界面，别用 ok:true 糊过去
  return {
    ok: true,
    id,
    at,
    delivered: Boolean(sent.ok),
    warning: sent.ok ? undefined : (sent.error || '她那边没送到（只写进了本地聊天文件）'),
  }
})

// ── 防止旧的 Python「陪看」窗再冒出来 ────────────────────────────────────
// 她一开始看屏幕，插件就会 window.js → window.py 开那个窗，并把它自己的 hidden 改回 false。
// 我们这边只要在采集期间把 watch-window.json 的 hidden 钉回 true，它自己会收起来（窗口 250ms 轮询这个文件）。
const WATCH_WINDOW = desktopPaths.watchWindow
// 采集期间置这个标记：桥接看到它才会把「她发的话」镜像进 chat.jsonl（省 CPU）
const CAPTURE_MARK = desktopPaths.captureMark
let captureActive = false

function setCaptureMark(on) {
  try {
    if (on) {
      fs.mkdirSync(path.dirname(CAPTURE_MARK), { recursive: true })
      fs.writeFileSync(CAPTURE_MARK, String(Date.now()), 'utf8')
    } else if (fs.existsSync(CAPTURE_MARK)) {
      fs.unlinkSync(CAPTURE_MARK)
    }
  } catch {
    /* 标记写不进只影响镜像 */
  }
}

function pinOldWindowHidden() {
  if (!captureActive) return
  try {
    if (!fs.existsSync(WATCH_WINDOW)) return
    const d = readJson(WATCH_WINDOW, null)
    if (!d || d.hidden === true) return
    d.hidden = true
    d.mode = 'hidden'
    writeJson(WATCH_WINDOW, d)
  } catch {
    /* 钉不住也不影响采集 */
  }
}

setInterval(pinOldWindowHidden, 2000).unref()

// Chromium 的屏幕共享与麦克风使用不同的授权类型。
function consolePermission(wc, permission, details, audioOnly) {
  if (!wc || !details?.isMainFrame ||
      (details.requestingUrl && details.requestingUrl.split('#', 1)[0] !== consoleSurface)) return false
  const route = consoleRoute(wc)
  if (permission === 'loopback-network') return wc === mainWindow?.webContents &&
    wc.getURL().split('#', 1)[0] === consoleSurface
  // Electron 45 reports desktop-source getUserMedia as display-capture.
  // Allow one video-only request from the main console while its named scene is ready.
  if (permission === 'display-capture' && route && wc === mainWindow?.webContents &&
      wallpaperSceneRun?.captureDeadline > Date.now() && details.mediaTypes?.length === 1 && details.mediaTypes[0] === 'video') {
    wallpaperSceneRun.captureDeadline = 0
    return true
  }
  return route === '/see' && (
    permission === 'display-capture' || permission === 'audioCapture' || (permission === 'media' && audioOnly)
  )
}

function allowConsolePermissions() {
  try {
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const types = details?.mediaTypes
      const audioOnly = Array.isArray(types) && types.length > 0 && types.every(type => type === 'audio')
      callback(consolePermission(wc, permission, details, audioOnly))
    })
    session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) =>
      consolePermission(wc, permission, details, details?.mediaType === 'audio'))
  } catch (e) {
    console.warn('[Cetvia] 窗口权限处理器不可用：', e && e.message)
  }
}

app.whenReady().then(() => {
  if (!primaryInstance) return
  app.setAppUserModelId('io.cetvia.desktop')
  protocol.handle(wallpaperScheme, request => serveWallpaper(request, wallpapers))
  allowConsolePermissions()
  allowScreenStream()
  void moduleClient.start().catch(error => console.warn('[Cetvia] 能力服务：', error.message))
  createWindow()
  startupIntro.open()
  try {
    cetviaTray = createCetviaTray({ Tray, Menu, icon: appIcon, showWindow, quit: requestQuit })
    cetviaTray.update(cetvia.getStatus())
  } catch {
    console.warn('[Cetvia] 系统托盘不可用')
  }
  showWindow()
  // The local star map belongs to the application lifecycle, rather than the
  // route lifecycle. It starts once and is closed with the app-owned services.
  void startupServices.start()
  app.on('activate', showWindow)
})

app.on('second-instance', (_event, _commandLine, _workingDirectory, data) => {
  if (probeId && probeId === data?.probeQuitId) {
    requestQuit()
    return
  }
  if (app.isReady()) showWindow()
})

app.on('window-all-closed', () => {
  if (!cetviaTray && process.platform !== 'darwin') app.quit()
})

app.on('before-quit', event => {
  if (quitAllowed || !primaryInstance) return
  event.preventDefault()
  if (quitPending) return
  startupIntro.dispose()
  if (mainWindow?.isVisible()) writeJson(STATE_FILE, mainWindow.getBounds())
  quitPending = Promise.allSettled([cetvia.close(), qqManager.close(), startupServices.close(),
    moduleClient.close(), stopWallpaperScene().then(() => true)])
    .then(results => results.every(result => result.status === 'fulfilled' && result.value === true)).then(async stopped => {
    quitPending = undefined
    if (!stopped) {
      showWindow()
      void dialog.showMessageBox(mainWindow, {
        type: 'warning', message: 'Cetvia 服务尚未停止', detail: '请稍等后，在系统托盘中再次选择退出。',
      })
      return
    }
    quitAllowed = true
    fullscreenQuiet.setEnabled(false)
    try { (await localMemory)?.close() } catch { /* already closed */ }
    captureActive = false
    setCaptureMark(false)
    cetviaTray?.destroy()
    cetviaTray = undefined
    for (const window of BrowserWindow.getAllWindows()) if (!window.isDestroyed()) window.destroy()
    app.exit(0)
  })
})
