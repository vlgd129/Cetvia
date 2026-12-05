import { createSSRApp, nextTick } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Wallpaper, WallpaperPropertySnapshot, WallpaperPropertyValues } from '../src/cetvia'

const glassKey = 'wc.ocean.settings'
const wallpaperKey = 'wc.appearance.wallpaper'
const selected = {
  id: 'ff75ecb5-2fc2-4d2a-a89d-781cf0c793a3',
  kind: 'image',
  name: '海岸.png',
  source: 'file',
  url: 'cetvia-wallpaper://ff75ecb5-2fc2-4d2a-a89d-781cf0c793a3/wallpaper.png',
} satisfies Wallpaper
const workshop: Wallpaper = { ...selected, kind: 'scene', source: 'workshop', url: '' }
const defaults: WallpaperPropertySnapshot = {
  id: workshop.id,
  definitions: [
    { key: 'header', type: 'group', label: '时钟' },
    { key: 'clock', type: 'bool', label: '显示时钟', defaultValue: false },
    { key: 'glow', type: 'slider', label: '时钟亮度', min: 0, max: 2, step: 0.1, defaultValue: 0.9, condition: 'clock.value == true' },
    { key: 'ripple', type: 'slider', label: '涟漪强度', min: 0, max: 1, step: 0.01, defaultValue: 0.5, condition: 'otherkey.value == XYZ' },
    { key: 'info', type: 'text', label: '<b>说明</b>' },
  ],
  values: { clock: false, glow: 0.9, ripple: 0.5 },
}

let storage: Map<string, string>
let css: Map<string, string>
let dataset: Record<string, string>
let desktop: {
  wallpaperCurrent: ReturnType<typeof vi.fn<() => Promise<Wallpaper | null>>>
  wallpaperChoose: ReturnType<typeof vi.fn<(source: 'file' | 'workshop') => Promise<Wallpaper | null>>>
  wallpaperReset: ReturnType<typeof vi.fn<() => Promise<void>>>
  wallpaperProperties: ReturnType<typeof vi.fn<(id: string) => Promise<WallpaperPropertySnapshot>>>
  wallpaperSetProperties: ReturnType<typeof vi.fn<(id: string, patch: WallpaperPropertyValues | null) => Promise<WallpaperPropertySnapshot>>>
}

beforeEach(() => {
  vi.resetModules()
  vi.useFakeTimers()
  storage = new Map()
  css = new Map()
  dataset = {}
  desktop = {
    wallpaperCurrent: vi.fn<() => Promise<Wallpaper | null>>().mockResolvedValue(null),
    wallpaperChoose: vi.fn<(source: 'file' | 'workshop') => Promise<Wallpaper | null>>().mockResolvedValue(null),
    wallpaperReset: vi.fn<() => Promise<void>>().mockResolvedValue(undefined),
    wallpaperProperties: vi.fn<(id: string) => Promise<WallpaperPropertySnapshot>>().mockResolvedValue(defaults),
    wallpaperSetProperties: vi.fn<(id: string, patch: WallpaperPropertyValues | null) => Promise<WallpaperPropertySnapshot>>()
      .mockImplementation(async (id, patch) => ({ ...defaults, id, values: { ...defaults.values, ...patch } })),
  }
  vi.stubGlobal('window', { cetvia: desktop })
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  })
  vi.stubGlobal('document', { documentElement: { dataset, style: { setProperty: (key: string, value: string) => css.set(key, value) } } })
})

afterEach(() => {
  vi.clearAllTimers()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('loads old opacity, supplies new defaults and persists live glass controls', async () => {
  storage.set(glassKey, '{"glass":0.61,"hour":18}')
  const { ocean, resetOcean } = await import('../src/stores/appearance')
  expect(ocean).toMatchObject({ glass: 0.61, hour: 18, glassTint: '#1e4e7c', glassBlur: 16 })
  expect(dataset.surfaceMode).toBe('glass')
  expect(css.get('--wc-glass-deep-rgb')).toBe('16 48 82')
  expect(css.get('--wc-glass-a')).toBe('0.610')

  Object.assign(ocean, { glass: 0.88, glassBlur: 4, glassTint: '#aa7766' })
  await nextTick()
  expect(css.get('--wc-glass-rgb')).toBe('170 119 102')
  expect(css.get('--wc-glass-blur')).toBe('4px')
  expect(JSON.parse(storage.get(glassKey)!)).toMatchObject({ glass: 0.88, glassBlur: 4, glassTint: '#aa7766' })

  resetOcean()
  await nextTick()
  expect(css.get('--wc-glass-a')).toBe('0.740')
  expect(css.get('--wc-glass-blur')).toBe('16px')
})

it('restores transparent mode and recovers glass settings after switching back', async () => {
  storage.set(glassKey, '{"surfaceMode":"transparent","glass":0.66,"glassBlur":7,"glassTint":"#aabbcc"}')
  const { ocean, surfaceAppearance } = await import('../src/stores/appearance')
  expect(surfaceAppearance.value).toEqual({ tint: '#aabbcc', opacity: 0, blur: 0, transparent: true })
  expect(dataset.surfaceMode).toBe('transparent')
  expect(css.get('--wc-glass-a')).toBe('0.000')
  expect(css.get('--wc-glass-b')).toBe('0.000')
  expect(css.get('--wc-glass-blur')).toBe('0px')

  ocean.surfaceMode = 'glass'
  await nextTick()
  expect(surfaceAppearance.value).toEqual({ tint: '#aabbcc', opacity: 0.66, blur: 7, transparent: false })
  expect(dataset.surfaceMode).toBe('glass')
  expect(css.get('--wc-glass-a')).toBe('0.660')
  expect(css.get('--wc-glass-blur')).toBe('7px')
  expect(JSON.parse(storage.get(glassKey)!)).toMatchObject({ surfaceMode: 'glass', glass: 0.66, glassBlur: 7 })
})

it('keeps quiet mode opt-in and resumes the user’s selected motion setting after fullscreen', async () => {
  const { ocean, quietStatus } = await import('../src/stores/appearance')
  expect(ocean.fullscreenQuiet).toBe(false)
  ocean.fullscreenQuiet = true
  quietStatus.value = { active: true, unavailable: false }
  await nextTick()
  expect(dataset.interfaceMotion).toBe('off')
  expect(JSON.parse(storage.get(glassKey)!)).toMatchObject({ fullscreenQuiet: true, interfaceMotion: true })
  quietStatus.value = { active: false, unavailable: false }
  await nextTick()
  expect(dataset.interfaceMotion).toBe('on')
  ocean.interfaceMotion = false
  quietStatus.value = { active: true, unavailable: false }
  await nextTick()
  quietStatus.value = { active: false, unavailable: false }
  await nextTick()
  expect(dataset.interfaceMotion).toBe('off')
})

it('renders the cached wallpaper immediately and preserves the selection on cancellation or failure', async () => {
  storage.set(wallpaperKey, JSON.stringify(selected))
  desktop.wallpaperCurrent.mockReturnValue(new Promise(() => {}))
  const { wallpaper, chooseWallpaper, wallpaperPending, resetWallpaper } = await import('../src/stores/appearance')
  expect(wallpaper.value).toEqual(selected)

  const choice = chooseWallpaper('workshop')
  expect(wallpaperPending.value).toBe(true)
  await choice
  expect(desktop.wallpaperChoose).toHaveBeenCalledWith('workshop')
  expect(wallpaper.value).toEqual(selected)

  desktop.wallpaperReset.mockRejectedValueOnce(new Error('fixture'))
  await expect(resetWallpaper()).rejects.toThrow('fixture')
  expect(wallpaperPending.value).toBe(false)
  expect(storage.get(wallpaperKey)).toBeDefined()
  await resetWallpaper()
  expect(wallpaper.value).toBeNull()
  expect(storage.has(wallpaperKey)).toBe(false)
})

it('ignores a late startup result after a native wallpaper selection', async () => {
  let finishStartup!: (wallpaper: Wallpaper | null) => void
  desktop.wallpaperCurrent.mockReturnValue(new Promise(resolve => { finishStartup = resolve }))
  desktop.wallpaperChoose.mockResolvedValue(selected)
  storage.set(wallpaperKey, JSON.stringify({ ...selected, url: 'https://example.invalid/image.png' }))
  const { wallpaper, chooseWallpaper } = await import('../src/stores/appearance')
  expect(wallpaper.value).toBeNull()
  await chooseWallpaper('file')
  finishStartup(null)
  await nextTick()
  expect(wallpaper.value).toEqual(selected)
  expect(JSON.parse(storage.get(wallpaperKey)!)).toEqual(selected)
})

it('keeps loading an existing native wallpaper when the picker is canceled before startup completes', async () => {
  let finishStartup!: (wallpaper: Wallpaper) => void
  desktop.wallpaperCurrent.mockReturnValue(new Promise(resolve => { finishStartup = resolve }))
  const { wallpaper, chooseWallpaper } = await import('../src/stores/appearance')
  await chooseWallpaper('workshop')
  finishStartup(selected)
  await nextTick()
  expect(wallpaper.value).toEqual(selected)
})

it('restores a Workshop scene without a poster and scopes playback status to its selection', async () => {
  const scene = { ...selected, kind: 'scene', source: 'workshop', url: '' } satisfies Wallpaper
  storage.set(wallpaperKey, JSON.stringify(scene))
  desktop.wallpaperCurrent.mockResolvedValue(scene)
  const { wallpaper, wallpaperSceneStatus, setWallpaperSceneStatus, chooseWallpaper } = await import('../src/stores/appearance')
  expect(wallpaper.value).toEqual(scene)
  setWallpaperSceneStatus({ id: scene.id, phase: 'loading' })
  expect(wallpaperSceneStatus.value?.phase).toBe('loading')
  desktop.wallpaperChoose.mockResolvedValue({ ...selected, id: 'eb089781-f125-4e08-9880-137672f197f1',
    url: 'cetvia-wallpaper://eb089781-f125-4e08-9880-137672f197f1/wallpaper.png' })
  await chooseWallpaper('file')
  setWallpaperSceneStatus({ id: scene.id, phase: 'playing' })
  expect(wallpaperSceneStatus.value).toBeNull()
})

it('shows authored options from a pre-update selection, applies conditions and renders project text literally', async () => {
  desktop.wallpaperCurrent.mockResolvedValue(workshop)
  const settings = await import('../src/stores/wallpaperProperties')
  const { default: Properties } = await import('../src/components/WallpaperProperties.vue')
  await nextTick()
  expect(desktop.wallpaperProperties).toHaveBeenCalledWith(workshop.id)
  let markup = await renderToString(createSSRApp(Properties))
  expect(markup).toContain('>时钟</summary>')
  expect(markup).not.toContain('时钟亮度')
  expect(markup).toContain('涟漪强度')
  expect(markup).toContain('&lt;b&gt;说明&lt;/b&gt;')
  settings.setWallpaperProperty('clock', true)
  markup = await renderToString(createSSRApp(Properties))
  expect(markup).toContain('时钟亮度')
})

it('coalesces edits, preserves newer drafts across an in-flight save and resets only this project', async () => {
  desktop.wallpaperCurrent.mockResolvedValue(workshop)
  const settings = await import('../src/stores/wallpaperProperties')
  await nextTick()
  let finish!: (result: WallpaperPropertySnapshot) => void
  desktop.wallpaperSetProperties.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  settings.setWallpaperProperty('glow', 1.5)
  settings.setWallpaperProperty('glow', 1.7)
  settings.setWallpaperProperty('ripple', 0.8)
  const saving = settings.flushWallpaperProperties()
  expect(desktop.wallpaperSetProperties).toHaveBeenCalledWith(workshop.id, { glow: 1.7, ripple: 0.8 })
  settings.setWallpaperProperty('glow', 1.8)
  let finishSecond!: (result: WallpaperPropertySnapshot) => void
  desktop.wallpaperSetProperties.mockReturnValueOnce(new Promise(resolve => { finishSecond = resolve }))
  finish({ ...defaults, values: { ...defaults.values, glow: 1.7, ripple: 0.8 } })
  await nextTick()
  expect(settings.propertyValues.value).toMatchObject({ glow: 1.8, ripple: 0.8 })
  expect(desktop.wallpaperSetProperties).toHaveBeenLastCalledWith(workshop.id, { glow: 1.8 })
  finishSecond({ ...defaults, values: { ...defaults.values, glow: 1.8, ripple: 0.8 } })
  await saving
  expect(settings.propertySnapshot.value?.values.glow).toBe(1.8)
  await settings.resetWallpaperProperties()
  expect(desktop.wallpaperSetProperties).toHaveBeenLastCalledWith(workshop.id, null)
  expect(settings.propertyValues.value).toEqual(defaults.values)
})

it('reconciles a rejected live change and discards late responses from a previous wallpaper', async () => {
  desktop.wallpaperCurrent.mockResolvedValue(workshop)
  const settings = await import('../src/stores/wallpaperProperties')
  const appearance = await import('../src/stores/appearance')
  await nextTick()
  desktop.wallpaperSetProperties.mockRejectedValueOnce(new Error('无法连接壁纸引擎。'))
  settings.setWallpaperProperty('glow', 0.3)
  await settings.flushWallpaperProperties()
  expect(settings.propertyError.value).toMatch('无法连接壁纸引擎')
  expect(settings.propertyValues.value.glow).toBe(0.9)
  let finish!: (result: WallpaperPropertySnapshot) => void
  desktop.wallpaperSetProperties.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
  settings.setWallpaperProperty('clock', true)
  const saving = settings.flushWallpaperProperties()
  await appearance.resetWallpaper()
  finish({ ...defaults, values: { ...defaults.values, clock: true } })
  await saving
  expect(settings.propertySnapshot.value).toBeUndefined()
  expect(settings.propertyError.value).toBe('')
})
