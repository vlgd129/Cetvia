import type { UsageSnapshot, AccountBalance } from '@/pages/dashboard/types'
export interface ChatBounds { x: number; y: number; width: number; height: number }
export interface ChatToolReceipt { name: string; label: string; summary: string }
export interface PartnerBackupSummary {
  createdAt: number
  memories: number
  roles: number
  diary: number
  letters: number
  notes: number
  profile: boolean
  avatars: number
  appearance: boolean
  bridgePersonaName?: string
}
export interface PartnerBackupScope extends Omit<PartnerBackupSummary,'createdAt'|'bridgePersonaName'> {
  localRoles: string[]
  legacyPersona: boolean
  chatPersona: boolean
  bridge: {name?: string; revision?: string; error?: string} | null
}
export type PartnerBackupAction = 'export' | 'preview' | 'restore' | 'discard' | 'status' | 'restart' | 'cancel' | 'scope' | 'openCopies'
export interface ChatStatus {
  connectionText: string
  connectionTone: 'online' | 'pending' | 'offline'
  deliveryText: string
  deliveryTone: 'delivered' | 'thinking' | 'down' | ''
}
export interface ChatContext {
  mode: string
  session: string
  persona: string
  personaSource: string
  confirmed?: string[] | null
  published?: string[] | null
  plugins?: string[] | null
  toolNote: string
}
export type ChatLaunchResult = { ok: true } | { ok: false; code: string }
export type SignatureStatus = 'Valid' | 'UnknownError' | 'NotTrusted' | 'NotSigned' | 'HashMismatch'
  | 'NotSupportedFileFormat' | 'Incompatible' | 'Unavailable' | 'NotApplicable'
export interface CetviaConsoleAccess { ok: boolean; origin: string; token?: string; source?: 'bridge-config' | 'local'; reason?: string }
export interface CetviaConsoleAccessSave { ok: boolean; reason?: string }
export interface CetviaAbout {
  version: string
  status: SignatureStatus
  publisher: string | null
  thumbprint: string | null
  selfIssued: boolean
}

export interface CetviaProfile {
  name: string
  subtitle: string
  birthday: string
  avatar: string
}
export interface CetviaProfileSnapshot {
  ok: boolean
  profile?: CetviaProfile
  displayName?: string
  avatarUrl?: string | null
  revision?: string
  roleName?: string
  error?: string
  reason?: string
}
export interface CetviaProfileSave extends Pick<CetviaProfile, 'name' | 'subtitle' | 'birthday'> {
  avatarDataUrl?: string | null
  revision?: string
}

export interface CetviaQqStatus {
  mode: 'bundled' | 'external'
  state: 'idle' | 'connected' | 'login-required' | 'degraded'
  qqProcessCount: number | null
  snowlumaProcessCount?: number | null
  qqLoggedIn?: boolean | null
  qqUserId?: string | null
  memoryCount?: number | null
  starmapMemoryCount?: number | null
  bridgeRttMs?: number | null
  diagnostics?: string[]
  modeLocked?: boolean
  modeNotice?: string
  webUiPortOpen: boolean | null
  webUiPort?: number | null
  oneBotHttpOpen: boolean | null
  oneBotWsOpen: boolean | null
  nickname: string | null
  friendListLatencyMs: number | null
  bridgePort: number
  bridgeHealthy: boolean | null
  bridgeOwned: boolean
  qqOwned: boolean
  dshReady: boolean | null
  messagingReady?: boolean | null
  toolsReady?: boolean | null
  sendingEnabled?: boolean | null
  busy: boolean
  message: string | null
  cooldownUntil: number | null
  snowlumaSource?: 'bundled' | 'external' | 'missing'
  snowlumaDirectory?: string
  snowlumaOwned?: boolean
  snowlumaPhase?: string
  injectionConfirmed?: boolean
  snowlumaCooldownUntil?: number | null
  snowlumaDownloadUrl?: string
}

export interface CetviaSnowlumaSettings {
  source: 'bundled' | 'external' | 'missing'
  directory: string
  version: string | null
  snowlumaDir: string
  qqExecutable: string
  passwordSaved: boolean
  downloadUrl: string
  localData: string
  cooldownUntil: number | null
}

export type CetviaMemoryLevel = 'soul' | 'user' | 'project' | 'fact' | 'lesson' | 'topic' | 'rules'
export type ChatStarMessage = { role: 'user' | 'assistant'; at: number; text: string }
export type ModelHistoryContext = { scope: string; epoch: string; volatile?: boolean }
export type ModelHistoryMessage = { id: string; at: number; role: 'user' | 'assistant'; content: string }
export type ModelHistoryState = ModelHistoryContext & { ok: true; enabled: boolean; messages: ModelHistoryMessage[]; error?: string }
export type SavedChatStar = { key: string; title: string; stamp: string; revision: number; canUndo: boolean; includesQuestion: boolean }
export type ChatStarResponse = { target?: 'bridge' | 'local'; token?: string; selected?: ChatStarMessage; question?: ChatStarMessage | null; saved?: SavedChatStar | null; error?: string; disabled?: boolean }
export interface CetviaStarMemory {
  id: string
  level: CetviaMemoryLevel
  title: string | null
  content: string
  updatedAt: number
  origin?: { messages: Array<{ role: 'user' | 'assistant'; at: number; text: string }> } | null
}
export interface CetviaQqSettings {
  ownerQQ: string
  botQQ: string
  whitelist: string[]
  dshBaseUrl: string
  provider: 'onebot' | 'snowluma' | 'napcat' | 'llonebot' | 'lagrange'
  forwarding: boolean
  tokenSaved: boolean
  toolsEnabled?: boolean
  sendingEnabled?: boolean
  selfHeal?: boolean
  groupTargets?: string[]
  groupAdminTargets?: string[]
}
export interface CetviaToolResult { ok: boolean; result?: unknown; error?: string }
export type CetviaBridgeMaintenanceAction = 'health' | 'backup' | 'snowlumaStart' | 'restart'
export type ChannelConnectionAction = 'check' | 'connect' | 'pair'
export interface ChannelConnectionResult {
  ok: boolean
  summary: string
  checks: {
    id: string
    label: string
    state: 'ok' | 'attention' | 'error' | 'skipped'
    detail: string
  }[]
  actions?: string[]
  needsApproval?: boolean
  approvalKind?: 'scope' | 'pair'
  fingerprint?: string
  expiresAt?: number
}
export interface CetviaExternalSettings {
  expectedSelf: string
  privateTargets: string[]
  groupTargets: string[]
}
export interface CetviaExternalReceipt {
  status: 'confirmed' | 'rejected' | 'unknown'
  messageId?: string
  serverConfirmed: boolean
  code?: string
}
export interface CetviaMemoryStatus {
  enabled: boolean
  count: number
  counts: Record<CetviaMemoryLevel, number>
}
export interface CetviaMemorySnapshot extends CetviaMemoryStatus {
  items: Array<{ id: string; level: CetviaMemoryLevel; content: string; createdAt: number; title: string | null }>
}

export interface CetviaWorkspaceSnapshot {
  ok: boolean
  error?: string
  page?: string
  source?: 'local' | 'external'
  readOnly?: boolean
  roleName?: string
  text?: string
  revision?: string
  id?: string
  entries?: string[]
  message?: string
  logs?: string
  config?: { port: number; ownerQQ: string; botQQ: string; allow: { private: string[]; groups: string[] };
    dshBaseUrl: string; httpOrigin: string; wsUrl: string; provider: string; forwarding: boolean;
    toolsEnabled: boolean; sendingEnabled: boolean; selfHeal: boolean }
  snowluma?: CetviaSnowlumaSettings | null
  bridge?: CetviaQqStatus | null
  starmap?: { running: boolean; owned: boolean; port: number; message?: string }
  chat?: { state?: string; status?: string }
}
export interface CetviaOnboardingStatus {
  distributionSetup?: boolean
  setupSteps?: Record<string, string>
  savedModel?: { baseUrl: string; model: string; hasApiKey?: boolean }
  savedPersona?: { name: string; template: 'friendly' | 'custom'; instructions: string }
  providerChat?: boolean
  partnerName?: string
  ok: boolean
  completed: boolean
  existingInstallation: boolean
  revision: string
  defaults: { mode: 'bundled-dsh' | 'existing-bridge'; ownerQQ: string; botQQ: string; provider: string; bridgeOrigin: string; bridgeConfig: string }
  message?: string
  error?: string
  restartRequired?: boolean
}

export interface Wallpaper {
  id: string
  kind: 'image' | 'video' | 'web' | 'scene'
  name: string
  url: string
  source: 'file' | 'workshop' | 'workshop-preview'
}

export type WallpaperPropertyValue = string | number | boolean
export type WallpaperPropertyValues = Record<string, WallpaperPropertyValue>

export interface WallpaperProperty {
  key: string
  label: string
  type: 'slider' | 'bool' | 'color' | 'combo' | 'textinput' | 'group' | 'text'
  defaultValue?: WallpaperPropertyValue
  min?: number
  max?: number
  step?: number
  options?: { label: string; value: string | number }[]
  condition?: string
}

export interface WallpaperPropertySnapshot {
  id: string
  definitions: WallpaperProperty[]
  values: WallpaperPropertyValues
}

export type CetviaSearchHit = { key: string; title: string; detail: string }

export const cetvia = typeof window === 'undefined' ? undefined : (window as Window & {
  cetvia?: {
    setFullscreenQuiet?: (enabled: boolean) => void
    onFullscreenQuiet?: (callback: (status: { active: boolean; unavailable: boolean }) => void) => () => void
    wallpaperCurrent: () => Promise<Wallpaper | null>
    wallpaperChoose: (source: 'file' | 'workshop') => Promise<Wallpaper | null>
    wallpaperReset: () => Promise<null>
    wallpaperProperties: (id: string) => Promise<WallpaperPropertySnapshot>
    wallpaperSetProperties: (id: string, patch: WallpaperPropertyValues | null) => Promise<WallpaperPropertySnapshot>
    wallpaperSceneStart: (id: string) => Promise<{ sourceId: string }>
    wallpaperSceneStop: (id: string) => Promise<void>
    profileRead: () => Promise<CetviaProfileSnapshot>
    profileSave: (input: CetviaProfileSave) => Promise<CetviaProfileSnapshot>
    profilePickAvatar: () => Promise<{ ok: boolean; canceled?: boolean; cancelled?: boolean; avatarDataUrl?: string; error?: string; reason?: string }>
    partnerBackup?: (action: PartnerBackupAction, input?: unknown) => Promise<{ok:boolean; error?:string; canceled?:boolean; message?:string; pending?:boolean; hasCopies?:boolean; ticket?:string; summary?:PartnerBackupSummary; scope?:PartnerBackupScope}>
    restoredAppearance?: (ack?:string) => Promise<{id:string;settings:import('@/stores/appearance').OceanSettings} | null>
    onProfileChanged: (callback: (snapshot: CetviaProfileSnapshot) => void) => () => void
    openChat: () => Promise<ChatLaunchResult>
    searchContent?: (query: string, includeChat: boolean) => Promise<{ chats: CetviaSearchHit[] | null; stars: CetviaSearchHit[] | null } | null>
    focusChatResult?: (key: string) => Promise<boolean>
    onSearchShortcut?: (callback: () => void) => () => void
    addChatDraft: (text: string, append: boolean) => Promise<'ok' | 'occupied' | 'long' | 'busy'>
    chatBounds: (bounds: ChatBounds) => void
    chatStatus: () => Promise<ChatStatus | null>
    chatContext?: (selected?: {id:string; module?:boolean}) => Promise<ChatContext | null>
    onChatStatusChanged: (callback: (status: ChatStatus | null) => void) => () => void
    chatGlass: (value: { tint: string; opacity: number; blur: number; transparent?: boolean; motion?: boolean }) => void
    hideChat: () => void
    bridgeOrigin: () => Promise<string>
    consoleAccess: (preferLocal?: boolean) => Promise<CetviaConsoleAccess>
    rememberConsoleAccess: (input: { origin: string; token: string }) => Promise<CetviaConsoleAccessSave>
    about: () => Promise<CetviaAbout | null>
    usageDashboard: (input?: { hours?: number }) => Promise<UsageSnapshot>
    usageBalance: () => Promise<AccountBalance>
    integrationQqStatus: () => Promise<{ enabled: boolean }>
    integrationQqSetEnabled: (enabled: boolean) => Promise<{ enabled: boolean }>
    qqStatus: () => Promise<CetviaQqStatus | null>
    qqStart: () => Promise<CetviaQqStatus | null>
    qqStop: () => Promise<CetviaQqStatus | null>
    qqSetMode: (mode: CetviaQqStatus['mode']) => Promise<CetviaQqStatus | null>
    qqSetPort: (port: number) => Promise<CetviaQqStatus | null>
    qqSettings: () => Promise<CetviaQqSettings | null>
    qqConfigure: (config: Omit<CetviaQqSettings, 'tokenSaved'> & { accessToken: string; clearToken: boolean }) => Promise<CetviaQqStatus | null>
    qqTool: (name: string, args: Record<string, unknown>) => Promise<CetviaToolResult>
    qqPickMedia: (kind: 'image' | 'sticker', note?: string) => Promise<CetviaToolResult>
    qqOpenSetup: () => Promise<boolean>
    qqSnowlumaSettings: () => Promise<CetviaSnowlumaSettings | null>
    qqSnowlumaConfigure: (settings: { snowlumaDir: string; qqExecutable: string; webuiPassword: string; clearPassword: boolean }) => Promise<CetviaQqStatus | null>
    qqSnowlumaStart: () => Promise<CetviaQqStatus | null>
    qqSnowlumaStop: () => Promise<CetviaQqStatus | null>
    qqExternalSettings: () => Promise<CetviaExternalSettings | null>
    qqExternalConfigure: (settings: CetviaExternalSettings) => Promise<CetviaToolResult>
    qqExternalPickImage: () => Promise<CetviaToolResult>
    qqExternalSend: (input: { kind: 'private' | 'group'; targetId: string; text: string; imageId: string; requestId: string }) => Promise<CetviaExternalReceipt>
    memoryList: () => Promise<CetviaMemorySnapshot | null>
    starMemoryRead: (key: string, origin?: boolean) => Promise<CetviaStarMemory | null>
    chatStar: (action: 'prepare' | 'save' | 'undo' | 'close', input: Record<string, unknown>) => Promise<ChatStarResponse>
    bridgeChatStarOrigin?: (id: string, access: { origin: string; token: string }) => Promise<{ messages: ChatStarMessage[] } | null>
    onChatStarRequested?: (callback: (id: string) => void) => () => void
    starMemoryCorrect: (input: { key: string; title: string; content: string; updatedAt: number }) => Promise<boolean>
    memoryEnabled: (enabled: boolean) => Promise<CetviaMemoryStatus | null>
    memoryRemember: (entry: { level: CetviaMemoryLevel; content: string; project?: string }) => Promise<boolean>
    starmapOpen: () => Promise<{ ok: boolean; url?: string; bridgeUrl?: string; owned?: boolean; code?: string; message?: string }>
    workspaceRead: (page: string, input?: { id?: string; source?: 'current' | 'local' }) => Promise<CetviaWorkspaceSnapshot>
    tools: (operation: string, input?: Record<string, unknown>) => Promise<unknown>
    workspaceSave: (page: string, input: { revision: string; text?: string; id?: string; config?: Record<string, unknown> }) => Promise<CetviaWorkspaceSnapshot>
    workspaceAction: (action: string) => Promise<CetviaWorkspaceSnapshot>
    channelConnection?: (action: ChannelConnectionAction) => Promise<ChannelConnectionResult>
    openDsh?: () => Promise<{ ok: boolean; message: string }>
    bridgeMaintenance: (action: CetviaBridgeMaintenanceAction, input: { origin: string; token: string }) =>
      Promise<{ ok: boolean; error?: string; [key: string]: unknown }>
    onboardingStatus: () => Promise<CetviaOnboardingStatus>
    distributionStep: (input: Record<string, unknown>) => Promise<{ ok: boolean; message?: string; error?: string }>
    distributionSave: () => Promise<{ ok: boolean; providerChat?: boolean; error?: string }>
    modelHistory?: (input: { action: 'read' } | (ModelHistoryContext & { action: 'enable' | 'disable' | 'clear' })) =>
      Promise<ModelHistoryState | { ok: false; error?: string }>
    distributionChat: (input: { role: 'user' | 'assistant'; content: string }[] | {
      history: { role: 'user' | 'assistant'; content: string }[]; ability?: { id: string; module?: boolean }; turn?: ModelHistoryContext & { id: string; at: number }
    }) => Promise<{ ok: boolean; message?: string; error?: string; tool?: string; receipt?: ChatToolReceipt; verification?: string; awaitingTool?: boolean; answerId?: string; answeredAt?: number; historyWarning?: string }>
    distributionSearchAction: (id: string, action: 'open' | 'resume', history?: ModelHistoryContext & { messageId: string }) => Promise<{ ok: boolean; message?: string; error?: string; receipt?: ChatToolReceipt; verification?: string; historyWarning?: string }>
    onboardingSave: (input: Record<string, unknown>) => Promise<CetviaOnboardingStatus>
    onboardingKeepExisting: (input: { revision: string }) => Promise<CetviaOnboardingStatus>
    onboardingProbe: (input: Record<string, unknown>) => Promise<{ ok: boolean; message?: string; reason?: string; error?: string }>
    onboardingPickBridge: () => Promise<{ ok: boolean; path?: string; cancelled?: boolean; reason?: string }>
    onboardingPickPersona: () => Promise<{ ok: boolean; text?: string; name?: string; cancelled?: boolean; reason?: string }>
    desktopShortcut: () => Promise<{ ok: boolean; reason?: string }>
  }
}).cetvia
