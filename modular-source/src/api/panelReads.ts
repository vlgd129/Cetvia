import { computed, onActivated, onDeactivated, onMounted, onUnmounted, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import { bridgeReads, cacheFreshMs, localReads, localMemoryKey, syncBridgeReads } from './panelCache'
import { panelActivity, panelConn, panelContext, panelDiary, panelLetters, panelMemories, panelSnowluma, starmapView } from './endpoints'
import { parseDiary } from '@/pages/diary/types'
import { parseLetters } from '@/pages/letters/types'
import { parseMemories } from '@/pages/memories/types'
import { cetvia } from '@/cetvia'
import { qqEnabled } from '@/stores/qqIntegration'

export const statusReads = {
  conn: panelConn, context: panelContext, activity: panelActivity, snowluma: panelSnowluma, starmap: starmapView,
}
export const statusKey = (name: keyof typeof statusReads) => 'status:' + name
export const diaryRead = async () => parseDiary(await panelDiary())
export const lettersRead = async () => parseLetters(await panelLetters())
export const memoriesKey = (level: string, query: string, status: string) =>
  JSON.stringify(['memories', level, query.trim(), status])
export const memoriesRead = async (level: string, query: string, status: string) =>
  parseMemories(await panelMemories(level, query.trim(), status))
export async function localMemoryRead() {
  const snapshot = await cetvia?.memoryList()
  if (!snapshot) throw new Error('暂时无法读取本机记忆')
  return snapshot
}

export const panelRefreshEvent = 'cetvia:panel-refresh'
export const refreshablePanels = new Set(['/dashboard', '/status', '/starmap', '/starmap/star', '/starmap/galaxy',
  '/memories', '/diary', '/letters', '/local-memory', '/accounts', '/persona', '/params',
  '/maint', '/funcs', '/qq', '/snowluma', '/about', '/personalization', '/ashu', '/see'])

/** Keep form drafts intact while a retained page is inactive. Explicit refresh may replace a draft. */
interface ActivationReadOptions {
  canRefresh?: () => boolean
  now?: () => number
}
export function createActivationRead(
  handler: () => unknown | Promise<unknown>,
  { canRefresh = () => true, now = Date.now }: ActivationReadOptions = {},
) {
  let lastAttempt: number | undefined
  let pending: Promise<unknown> | undefined
  let revision = 0
  function refresh(force = false) {
    if (pending) return pending
    if (!force && (!canRefresh() || (lastAttempt !== undefined && now() - lastAttempt < cacheFreshMs))) {
      return Promise.resolve()
    }
    const version = revision
    pending = Promise.resolve().then(handler).catch(() => {
      // Panels retain their own error display. Activation must never reject into Vue's lifecycle.
    }).finally(() => {
      if (version === revision) lastAttempt = now()
      pending = undefined
    })
    return pending
  }
  function invalidate() { revision++; lastAttempt = undefined }
  function markFresh() { revision++; lastAttempt = now() }
  return { refresh, invalidate, markFresh }
}

export function usePanelActivation(
  handler: () => unknown | Promise<unknown>, options?: ActivationReadOptions,
) {
  const read = createActivationRead(handler, options)
  const active = shallowRef(true)
  onMounted(() => { active.value = true; void read.refresh() })
  onActivated(() => { active.value = true; void read.refresh() })
  onDeactivated(() => { active.value = false })
  onUnmounted(() => { active.value = false })
  usePanelRefresh(() => { void read.refresh(true) })
  return { ...read, active }
}

export function usePanelRead<T>(
  key: MaybeRefOrGetter<string>, request: () => Promise<T>, cache = bridgeReads,
) {
  syncBridgeReads()
  const snapshot = cache.view<T>(key)
  const data = computed(() => snapshot.value.data)
  const loading = computed(() => snapshot.value.loading || (data.value === undefined && !snapshot.value.error))
  const error = computed(() => snapshot.value.error)
  const stale = computed(() => data.value !== undefined && !!error.value)
  function refresh(force = false) {
    if (cache === bridgeReads) syncBridgeReads()
    return cache.load(toValue(key), request, force)
  }
  // Cache freshness and mutation invalidation remain owned by the read cache.
  onActivated(() => { void refresh() })
  return { data, loading, error, stale, refresh }
}

const groups = ['/status', '/starmap', '/memories', '/diary', '/letters']
const prefetchJobs: Record<string, Array<() => Promise<unknown>>> = {
  '/status': Object.entries(statusReads).map(([name, request]) => () =>
    name === 'snowluma' && !qqEnabled.value ? Promise.resolve() :
      bridgeReads.load(statusKey(name as keyof typeof statusReads), request)),
  '/starmap': [() => bridgeReads.load(statusKey('starmap'), statusReads.starmap)],
  '/memories': [() => bridgeReads.load(memoriesKey('all', '', 'active'), () => memoriesRead('all', '', 'active'))],
  '/diary': [() => bridgeReads.load('diary', diaryRead)],
  '/letters': [() => bridgeReads.load('letters', lettersRead)],
}

export function nearestPanels(current: string) {
  const route = groups.indexOf(current)
  if (route < 0) return groups.slice(0, 3)
  return groups.filter(name => name !== current)
    .sort((a, b) => Math.abs(groups.indexOf(a) - route) - Math.abs(groups.indexOf(b) - route)).slice(0, 3)
}

export function setupPanelPrefetch(route: () => string, authenticated: () => boolean) {
  return watch([route, authenticated, bridgeReads.generation], ([view, authorized], _previous, cleanup) => {
    if (typeof window === 'undefined' || !authorized) return
    let cancelled = false
    let second = 0
    let timer = 0
    let idle = 0
    const start = async () => {
      for (const panel of nearestPanels(view)) {
        if (cancelled) break
        await Promise.all(prefetchJobs[panel].map(job => job()))
      }
    }
    const first = window.requestAnimationFrame(() => {
      second = window.requestAnimationFrame(() => {
        if (window.requestIdleCallback) idle = window.requestIdleCallback(() => void start(), { timeout: 1200 })
        else timer = window.setTimeout(() => void start(), 80)
      })
    })
    cleanup(() => {
      cancelled = true
      window.cancelAnimationFrame(first)
      window.cancelAnimationFrame(second)
      window.clearTimeout(timer)
      if (idle) window.cancelIdleCallback(idle)
    })
  }, { immediate: true, flush: 'post' })
}

export function usePanelRefresh(handler: () => void) {
  let active = true
  function receive(event: Event) {
    const activePath = window.location.hash.slice(1).split('?', 1)[0]
    if (active && (event as CustomEvent<string>).detail === activePath) handler()
  }
  onActivated(() => { active = true })
  onDeactivated(() => { active = false })
  onMounted(() => window.addEventListener(panelRefreshEvent, receive))
  onUnmounted(() => window.removeEventListener(panelRefreshEvent, receive))
}

export function invalidateLocalMemory() {
  localReads.invalidate(localMemoryKey, true)
}
