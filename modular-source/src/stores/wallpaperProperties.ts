import { ref, shallowRef, watch } from 'vue'
import { cetvia, type WallpaperPropertySnapshot, type WallpaperPropertyValue, type WallpaperPropertyValues } from '@/cetvia'
import { workshopWallpaperId } from './appearance'

// Only the desktop process persists settings. These refs represent the active project in this window.
export const propertySnapshot = shallowRef<WallpaperPropertySnapshot>()
export const propertyValues = shallowRef<WallpaperPropertyValues>({})
export const propertyError = ref('')
export const propertiesLoading = ref(false)
export const propertiesResetting = ref(false)
export const propertyApiAvailable = typeof cetvia?.wallpaperProperties === 'function' &&
  typeof cetvia?.wallpaperSetProperties === 'function'

interface EditSession {
  id: string
  pending?: WallpaperPropertyValues | null
  timer?: ReturnType<typeof setTimeout>
  saving?: Promise<void>
}
let session: EditSession | undefined

function reportError(error: unknown, fallback: string) {
  const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : ''
  propertyError.value = /[\u3400-\u9fff]/.test(message) ? message : fallback
}

function accept(active: EditSession, result: WallpaperPropertySnapshot) {
  if (session !== active) return
  if (result.id !== active.id) throw new Error('壁纸已切换，请重新读取参数。')
  propertySnapshot.value = result
  propertyValues.value = { ...result.values, ...active.pending }
}

export async function loadWallpaperProperties() {
  const active = session
  if (!active || !cetvia || propertiesLoading.value) return
  propertiesLoading.value = true
  propertyError.value = ''
  try {
    accept(active, await cetvia.wallpaperProperties(active.id))
  } catch (error) {
    if (session === active) reportError(error, '壁纸参数读取失败。')
  } finally {
    if (session === active) propertiesLoading.value = false
  }
}

watch(workshopWallpaperId, id => {
  clearTimeout(session?.timer)
  session = id && propertyApiAvailable ? { id } : undefined
  propertySnapshot.value = undefined
  propertyValues.value = {}
  propertyError.value = ''
  propertiesLoading.value = false
  propertiesResetting.value = false
  void loadWallpaperProperties()
}, { immediate: true, flush: 'sync' })

async function savePending(active: EditSession) {
  while (session === active && active.pending !== undefined && cetvia) {
    const patch = active.pending
    active.pending = undefined
    try {
      accept(active, await cetvia.wallpaperSetProperties(active.id, patch))
      if (session === active) propertyError.value = ''
    } catch (error) {
      if (session !== active) return
      // Reconcile both a rejected write and one which saved but failed to reach a running scene.
      try {
        accept(active, await cetvia.wallpaperProperties(active.id))
      } catch {
        if (session === active) propertyValues.value = Object.assign({}, propertySnapshot.value?.values, active.pending)
      }
      if (session === active) reportError(error, '壁纸参数应用失败，请重试。')
    }
  }
}

export async function flushWallpaperProperties() {
  const active = session
  if (!active) return
  clearTimeout(active.timer)
  active.timer = undefined
  if (!active.saving && active.pending !== undefined) {
    active.saving = savePending(active).finally(() => { active.saving = undefined })
  }
  await active.saving
  if (session === active && active.pending !== undefined) await flushWallpaperProperties()
}

export function setWallpaperProperty(key: string, value: WallpaperPropertyValue) {
  const active = session
  if (!active || !propertySnapshot.value || propertiesResetting.value || propertyValues.value[key] === value) return
  propertyError.value = ''
  propertyValues.value = { ...propertyValues.value, [key]: value }
  active.pending = { ...active.pending, [key]: value }
  if (!active.timer && !active.saving) active.timer = setTimeout(() => { void flushWallpaperProperties() }, 100)
}

export async function resetWallpaperProperties() {
  const active = session
  if (!active || !propertySnapshot.value || propertiesResetting.value) return
  propertiesResetting.value = true
  active.pending = null
  try {
    await flushWallpaperProperties()
  } finally {
    if (session === active) propertiesResetting.value = false
  }
}
