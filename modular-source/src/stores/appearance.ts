import { computed, reactive, readonly, ref, shallowRef, watch } from 'vue'
import { cetvia, type Wallpaper } from '@/cetvia'

export interface OceanSettings {
  surfaceMode: 'glass' | 'transparent'
  interfaceMotion: boolean
  /** 是否跟随真实时间自动昼夜 */
  autoTime: boolean
  /** 自动昼夜循环（12 分钟走完一天，源主题同款） */
  cycle: boolean
  /** 省电模式：较低海面分辨率，最高 30 帧/秒 */
  powerSave: boolean
  fullscreenQuiet: boolean
  /** 手动时刻 0-24（autoTime=false 时生效） */
  hour: number
  /** 波浪强度 0.2-2.2 */
  wave: number
  /** 波浪速度 0.2-2.5 */
  speed: number
  /** 日光/光晕强度 0.2-2.0 */
  glow: number
  /** 卡片玻璃不透明度 0.35-0.98 */
  glass: number
  glassTint: string
  glassBlur: number
}

const KEY = 'wc.ocean.settings'
const WALLPAPER_KEY = 'wc.appearance.wallpaper'

const DEFAULTS: OceanSettings = {
  surfaceMode: 'glass',
  interfaceMotion: true,
  autoTime: true,
  cycle: false,
  powerSave: false,
  fullscreenQuiet: false,
  hour: 21,
  wave: 1,
  speed: 1,
  glow: 1,
  glass: 0.74,
  glassTint: '#253d48',
  glassBlur: 16,
}

function load(): OceanSettings {
  try {
    const raw = localStorage.getItem(KEY)
    if (!raw) return { ...DEFAULTS }
    const o = JSON.parse(raw) as Partial<OceanSettings>
    return {
      surfaceMode: o.surfaceMode === 'transparent' ? 'transparent' : DEFAULTS.surfaceMode,
      interfaceMotion: o.interfaceMotion !== false,
      autoTime: typeof o.autoTime === 'boolean' ? o.autoTime : DEFAULTS.autoTime,
      cycle: typeof o.cycle === 'boolean' ? o.cycle : DEFAULTS.cycle,
      powerSave: typeof o.powerSave === 'boolean' ? o.powerSave : DEFAULTS.powerSave,
      fullscreenQuiet: o.fullscreenQuiet === true,
      hour: clamp(num(o.hour, DEFAULTS.hour), 0, 24),
      wave: clamp(num(o.wave, DEFAULTS.wave), 0.2, 2.2),
      speed: clamp(num(o.speed, DEFAULTS.speed), 0.2, 2.5),
      glow: clamp(num(o.glow, DEFAULTS.glow), 0.2, 2),
      glass: clamp(num(o.glass, DEFAULTS.glass), 0.35, 0.98),
      glassTint: normalizeTint(o.glassTint ?? '#1e4e7c'),
      glassBlur: clamp(num(o.glassBlur, DEFAULTS.glassBlur), 0, 32),
    }
  } catch {
    return { ...DEFAULTS }
  }
}

function num(v: unknown, fallback: number): number {
  if (typeof v !== 'number' && (typeof v !== 'string' || !v.trim())) return fallback
  const n = Number(v)
  return Number.isFinite(n) ? n : fallback
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v))
}

function normalizeTint(value: unknown): string {
  return typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : DEFAULTS.glassTint
}

export const ocean = reactive<OceanSettings>(load())
export const quietStatus = shallowRef({ active: false, unavailable: false })
export const fullscreenQuietSupported = Boolean(cetvia?.setFullscreenQuiet && cetvia.onFullscreenQuiet)
export const surfaceAppearance = computed(() => {
  const transparent = ocean.surfaceMode === 'transparent'
  return {
    tint: normalizeTint(ocean.glassTint),
    opacity: transparent ? 0 : clamp(ocean.glass, 0.35, 0.98),
    blur: transparent ? 0 : clamp(ocean.glassBlur, 0, 32),
    transparent,
  }
})

/** 与当前配色使用同一色相，同时保留默认渐变的深浅。 */
function applyGlass() {
  const root = globalThis.document?.documentElement
  if (!root) return
  const { tint, opacity, blur, transparent } = surfaceAppearance.value
  const deepOpacity = transparent ? 0 : Math.min(0.98, opacity + 0.06)
  root.dataset.surfaceMode = ocean.surfaceMode
  root.dataset.interfaceMotion = ocean.interfaceMotion && !ocean.powerSave && !quietStatus.value.active ? 'on' : 'off'
  const { style } = root
  const rgb = [1, 3, 5].map(offset => Number.parseInt(tint.slice(offset, offset + 2), 16))
  const scaled = (ratios: number[]) => rgb.map((channel, index) => Math.round(channel * ratios[index]!)).join(' ')
  style.setProperty('--wc-glass-rgb', rgb.join(' '))
  style.setProperty('--wc-glass-deep-rgb', scaled([16 / 30, 48 / 78, 82 / 124]))
  style.setProperty('--wc-glass-solid-rgb', scaled([22 / 30, 62 / 78, 100 / 124]))
  style.setProperty('--wc-glass-a', opacity.toFixed(3))
  style.setProperty('--wc-glass-b', deepOpacity.toFixed(3))
  style.setProperty('--wc-glass-blur', `${blur}px`)
}

watch(
  () => ({ ...ocean }),
  (v) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(v))
    } catch {
      /* 隐私模式下存不了，忽略 */
    }
    applyGlass()
  },
  { deep: true },
)

applyGlass()
watch(() => quietStatus.value.active, applyGlass)

async function readRestoredAppearance() {
  if (!cetvia?.restoredAppearance) return
  const value = await cetvia.restoredAppearance()
  if (!value) return
  // Acknowledge only after persistence. An interrupted startup retries the import.
  localStorage.setItem(KEY, JSON.stringify(value.settings))
  Object.assign(ocean, { fullscreenQuiet: false }, value.settings)
  await cetvia.restoredAppearance(value.id)
}
void readRestoredAppearance().catch(() => {})

const cachedWallpaper = shallowRef(readCachedWallpaper())
const wallpaperBusy = ref(false)
const wallpaperReady = ref(Boolean(cachedWallpaper.value) || !cetvia?.wallpaperCurrent)
const wallpaperSynced = ref(!cetvia?.wallpaperCurrent)
let wallpaperRevision = 0
export const wallpaper = readonly(cachedWallpaper)
export const wallpaperInitialized = readonly(wallpaperReady)
export const wallpaperPending = readonly(wallpaperBusy)
export const wallpaperAvailable = typeof cetvia?.wallpaperCurrent === 'function' &&
  typeof cetvia.wallpaperChoose === 'function' && typeof cetvia.wallpaperReset === 'function'

type WallpaperSceneStatus = { id: string; phase: 'loading' | 'playing' | 'paused' | 'error'; message?: string }
const sceneStatus = shallowRef<WallpaperSceneStatus | null>(null)
const sceneRetryCount = ref(0)
export const wallpaperSceneStatus = computed(() => sceneStatus.value?.id === wallpaper.value?.id ? sceneStatus.value : null)
export const wallpaperSceneRetryCount = readonly(sceneRetryCount)
export const wallpaperSceneId = computed(() => wallpaperSynced.value && wallpaper.value?.kind === 'scene'
  ? wallpaper.value.id : undefined)
export const workshopWallpaperId = computed(() => {
  const item = wallpaper.value
  return wallpaperSynced.value && item?.source === 'workshop' && (item.kind === 'scene' || item.kind === 'web')
    ? item.id : undefined
})

export function setWallpaperSceneStatus(status: WallpaperSceneStatus) {
  if (wallpaper.value?.id === status.id) sceneStatus.value = status
}

export function retryWallpaperScene() {
  if (wallpaper.value?.kind === 'scene') sceneRetryCount.value++
}

function validWallpaper(value: unknown): Wallpaper | null {
  if (!value || typeof value !== 'object') return null
  const { id, kind, name, source, url } = value as Partial<Wallpaper>
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id) ||
      (kind !== 'image' && kind !== 'video' && kind !== 'web' && kind !== 'scene') ||
      (source !== 'file' && source !== 'workshop' && source !== 'workshop-preview') ||
      typeof name !== 'string' || !name.trim() || typeof url !== 'string') return null
  if (kind === 'scene') {
    if (source !== 'workshop') return null
    if (!url) return { id, kind, name, source, url }
  }
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'cetvia-wallpaper:' || parsed.host !== id || parsed.pathname.length < 2 ||
        parsed.username || parsed.password || parsed.search || parsed.hash) return null
    return { id, kind, name, source, url }
  } catch {
    return null
  }
}

function readCachedWallpaper(): Wallpaper | null {
  if (!cetvia?.wallpaperCurrent) return null
  try {
    return validWallpaper(JSON.parse(localStorage.getItem(WALLPAPER_KEY) ?? 'null'))
  } catch {
    return null
  }
}

function setWallpaper(value: Wallpaper | null) {
  cachedWallpaper.value = value
  try {
    if (value) localStorage.setItem(WALLPAPER_KEY, JSON.stringify(value))
    else localStorage.removeItem(WALLPAPER_KEY)
  } catch {
    /* 当前会话仍可使用已保存到桌面端的壁纸。 */
  }
}

export async function refreshWallpaper() {
  if (!cetvia?.wallpaperCurrent || wallpaperBusy.value) return
  const revision = ++wallpaperRevision
  try {
    const value = await cetvia.wallpaperCurrent()
    if (revision === wallpaperRevision) setWallpaper(validWallpaper(value))
  } catch {
    // Keep the last known wallpaper if the desktop is temporarily unavailable.
  } finally {
    wallpaperReady.value = true
    wallpaperSynced.value = true
  }
}

export async function chooseWallpaper(source: 'file' | 'workshop') {
  if (!cetvia?.wallpaperChoose || wallpaperBusy.value) return
  wallpaperBusy.value = true
  try {
    const selection = await cetvia.wallpaperChoose(source)
    if (selection) {
      const accepted = validWallpaper(selection)
      if (!accepted) throw new Error('壁纸信息无效，请重新选择。')
      ++wallpaperRevision
      setWallpaper(accepted)
      wallpaperSynced.value = true
    }
  } finally {
    wallpaperBusy.value = false
  }
}

export async function resetWallpaper() {
  if (!cetvia?.wallpaperReset || wallpaperBusy.value) return
  wallpaperBusy.value = true
  try {
    await cetvia.wallpaperReset()
    ++wallpaperRevision
    setWallpaper(null)
  } finally {
    wallpaperBusy.value = false
  }
}

void refreshWallpaper()

const clockTick = ref(Date.now())
let clockTimer: ReturnType<typeof setTimeout> | undefined
function syncClock() {
  clearTimeout(clockTimer)
  clockTimer = undefined
  if (globalThis.document?.hidden || (!ocean.cycle && !ocean.autoTime)) return
  const now = Date.now()
  clockTick.value = now
  // 真实时钟一分钟跳一次，12 分钟循环仍需要逐秒更新。
  clockTimer = setTimeout(syncClock, ocean.cycle ? 1_000 : 60_000 - (now % 60_000))
}

function localHour(timestamp: number): number {
  const d = new Date(timestamp)
  return d.getHours() + d.getMinutes() / 60 + d.getSeconds() / 3600
}

/** 打开循环时，以切换前的真实/手动时刻为起点，不读已切到循环的 computed。 */
let cycleStart = clockTick.value
let cycleBase = ocean.hour
watch(
  () => ocean.cycle,
  (on) => {
    const timestamp = Date.now()
    if (on) {
      cycleStart = timestamp
      cycleBase = ocean.autoTime ? localHour(timestamp) : ocean.hour
    }
    clockTick.value = timestamp
  },
  { flush: 'sync' },
)
const stopClockWatch = watch(() => [ocean.autoTime, ocean.cycle], syncClock, { immediate: true })
globalThis.document?.addEventListener?.('visibilitychange', syncClock)
if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    stopClockWatch()
    clearTimeout(clockTimer)
    globalThis.document?.removeEventListener?.('visibilitychange', syncClock)
  })
}

/** 当前时刻（0-24）：循环 > 真实时间 > 手动 */
export const currentHour = computed(() => {
  const timestamp = clockTick.value
  if (ocean.cycle) {
    // 12 分钟 = 24 小时 → 每小时现实时间 30 秒
    const hoursPassed = (timestamp - cycleStart) / 1000 / 30
    return (cycleBase + hoursPassed) % 24
  }
  if (!ocean.autoTime) return ocean.hour
  return localHour(timestamp)
})

export function resetOcean(surfaceOnly = false) {
  if (surfaceOnly) {
    const { surfaceMode, glass, glassTint, glassBlur } = DEFAULTS
    Object.assign(ocean, { surfaceMode, glass, glassTint, glassBlur })
    return
  }
  Object.assign(ocean, DEFAULTS)
}
