// 预加载脚本：只给「看屏幕」页暴露必要接口，不开放 Node
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('cetvia', {
  wallpaperCurrent: () => ipcRenderer.invoke('cetvia:wallpaperCurrent'),
  wallpaperChoose: source => ipcRenderer.invoke('cetvia:wallpaperChoose', source),
  wallpaperReset: () => ipcRenderer.invoke('cetvia:wallpaperReset'),
  wallpaperProperties: id => ipcRenderer.invoke('cetvia:wallpaperProperties', id),
  wallpaperSetProperties: (id, patch) => ipcRenderer.invoke('cetvia:wallpaperSetProperties', id, patch),
  wallpaperSceneStart: id => ipcRenderer.invoke('cetvia:wallpaperSceneStart', id),
  wallpaperSceneStop: id => ipcRenderer.invoke('cetvia:wallpaperSceneStop', id),
  profileRead: () => ipcRenderer.invoke('cetvia:profileRead'),
  profileSave: input => ipcRenderer.invoke('cetvia:profileSave', input),
  profilePickAvatar: () => ipcRenderer.invoke('cetvia:profilePickAvatar'),
  onProfileChanged: callback => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, snapshot) => callback(snapshot)
    ipcRenderer.on('cetvia:profileChanged', listener)
    return () => ipcRenderer.removeListener('cetvia:profileChanged', listener)
  },
  openChat: () => ipcRenderer.invoke('cetvia:openChat'),
  chatBounds: bounds => ipcRenderer.send('cetvia:chatBounds', bounds),
  chatGlass: value => ipcRenderer.send('cetvia:chatGlass', value),
  chatStatus: () => ipcRenderer.invoke('cetvia:chatStatus'),
  onChatStatusChanged: callback => {
    if (typeof callback !== 'function') return () => {}
    const listener = (_event, status) => callback(status)
    ipcRenderer.on('cetvia:chatStatusChanged', listener)
    return () => ipcRenderer.removeListener('cetvia:chatStatusChanged', listener)
  },
  hideChat: () => ipcRenderer.send('cetvia:hideChat'),
  bridgeOrigin: () => ipcRenderer.invoke('cetvia:bridgeOrigin'),
  consoleAccess: preferLocal => ipcRenderer.invoke('cetvia:consoleAccess', preferLocal),
  rememberConsoleAccess: input => ipcRenderer.invoke('cetvia:rememberConsoleAccess', input),
  about: () => ipcRenderer.invoke('cetvia:about'),
  usageDashboard: input => ipcRenderer.invoke('cetvia:usageDashboard', input),
  usageBalance: () => ipcRenderer.invoke('cetvia:usageBalance'),
  integrationQqStatus: () => ipcRenderer.invoke('cetvia:integrationQqStatus'),
  integrationQqSetEnabled: enabled => ipcRenderer.invoke('cetvia:integrationQqSetEnabled', enabled),
  qqStatus: () => ipcRenderer.invoke('cetvia:qqStatus'),
  qqStart: () => ipcRenderer.invoke('cetvia:qqStart'),
  qqStop: () => ipcRenderer.invoke('cetvia:qqStop'),
  qqSetMode: mode => ipcRenderer.invoke('cetvia:qqSetMode', mode),
  qqSetPort: port => ipcRenderer.invoke('cetvia:qqSetPort', port),
  qqSettings: () => ipcRenderer.invoke('cetvia:qqSettings'),
  qqConfigure: settings => ipcRenderer.invoke('cetvia:qqConfigure', settings),
  qqSnowlumaSettings: () => ipcRenderer.invoke('cetvia:qqSnowlumaSettings'),
  qqSnowlumaConfigure: settings => ipcRenderer.invoke('cetvia:qqSnowlumaConfigure', settings),
  qqSnowlumaStart: () => ipcRenderer.invoke('cetvia:qqSnowlumaStart'),
  qqSnowlumaStop: () => ipcRenderer.invoke('cetvia:qqSnowlumaStop'),
  qqTool: (name, args) => ipcRenderer.invoke('cetvia:qqTool', name, args),
  qqPickMedia: (kind, note) => ipcRenderer.invoke('cetvia:qqPickMedia', kind, note),
  qqOpenSetup: () => ipcRenderer.invoke('cetvia:qqOpenSetup'),
  qqExternalSettings: () => ipcRenderer.invoke('cetvia:qqExternalSettings'),
  qqExternalConfigure: settings => ipcRenderer.invoke('cetvia:qqExternalConfigure', settings),
  qqExternalPickImage: () => ipcRenderer.invoke('cetvia:qqExternalPickImage'),
  qqExternalSend: input => ipcRenderer.invoke('cetvia:qqExternalSend', input),
  memoryList: () => ipcRenderer.invoke('cetvia:memoryList'),
  memoryEnabled: enabled => ipcRenderer.invoke('cetvia:memoryEnabled', enabled),
  memoryRemember: entry => ipcRenderer.invoke('cetvia:memoryRemember', entry),
  starmapOpen: () => ipcRenderer.invoke('cetvia:starmapOpen'),
  workspaceRead: (page, input) => ipcRenderer.invoke('cetvia:workspaceRead', page, input),
  tools: (operation, input) => ipcRenderer.invoke('cetvia:tools', operation, input),
  workspaceSave: (page, input) => ipcRenderer.invoke('cetvia:workspaceSave', page, input),
  workspaceAction: action => ipcRenderer.invoke('cetvia:workspaceAction', action),
  channelConnection: action => ipcRenderer.invoke('cetvia:channelConnection', action),
  bridgeMaintenance: (action, input) => ipcRenderer.invoke('cetvia:bridgeMaintenance', action, input),
  onboardingStatus: () => ipcRenderer.invoke('cetvia:onboardingStatus'),
  distributionStep: input => ipcRenderer.invoke('cetvia:distributionStep', input),
  distributionSave: () => ipcRenderer.invoke('cetvia:distributionSave'),
  distributionChat: history => ipcRenderer.invoke('cetvia:distributionChat', history),
  onboardingSave: input => ipcRenderer.invoke('cetvia:onboardingSave', input),
  onboardingKeepExisting: input => ipcRenderer.invoke('cetvia:onboardingKeepExisting', input),
  onboardingProbe: input => ipcRenderer.invoke('cetvia:onboardingProbe', input),
  onboardingPickBridge: () => ipcRenderer.invoke('cetvia:onboardingPickBridge'),
  onboardingPickPersona: () => ipcRenderer.invoke('cetvia:onboardingPickPersona'),
  desktopShortcut: () => ipcRenderer.invoke('cetvia:desktopShortcut'),
})

contextBridge.exposeInMainWorld('seeApi', {
  frame: () => ipcRenderer.invoke('see:frame'),
  startCapture: () => ipcRenderer.send('see:startCapture'),
  stopCapture: () => ipcRenderer.send('see:stopCapture'),
  chatInit: () => ipcRenderer.invoke('see:chatInit'),
  chatPoll: () => ipcRenderer.invoke('see:chatPoll'),
  chatSend: (text) => ipcRenderer.invoke('see:chatSend', text),
  setDanmaku: (on) => ipcRenderer.invoke('see:setDanmaku', on),
  transcribe: (audioBase64) => ipcRenderer.invoke('see:transcribe', { audio: audioBase64 }),
})
