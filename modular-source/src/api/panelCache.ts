import { computed, shallowReactive, shallowRef, toValue, type MaybeRefOrGetter, type ShallowRef } from 'vue'
import { apiClient } from './client'

export const cacheFreshMs = 60_000

export interface ReadSnapshot<T> {
  data: T | undefined
  loading: boolean
  error: string
}
interface Entry<T> {
  state: ShallowRef<ReadSnapshot<T>>
  lastAttempt: number | undefined
  pending?: Promise<ReadSnapshot<T>>
  revision: number
}

export function createReadCache(now = Date.now, limit = 64) {
  const entries = shallowReactive(new Map<string, Entry<unknown>>())
  const generation = shallowRef(0)

  function get<T>(key: string): Entry<T> {
    const current = entries.get(key)
    if (current) return current as Entry<T>
    const entry: Entry<unknown> = {
      state: shallowRef({ data: undefined, loading: false, error: '' }),
      lastAttempt: undefined,
      revision: 0,
    }
    entries.set(key, entry)
    if (entries.size > limit) {
      for (const [name, old] of entries) {
        if (name !== key && !old.pending) {
          entries.delete(name)
          break
        }
      }
    }
    return entry as Entry<T>
  }

  function view<T>(key: MaybeRefOrGetter<string>) {
    return computed(() => {
      // Invalidating a session also drops every previously cached record.
      void generation.value
      const entry = entries.get(toValue(key)) as Entry<T> | undefined
      return entry?.state.value ?? { data: undefined, loading: false, error: '' }
    })
  }

  function load<T>(key: string, request: () => Promise<T>, force = false): Promise<ReadSnapshot<T>> {
    const entry = get<T>(key)
    if (entry.pending) return entry.pending
    if (!force && entry.lastAttempt !== undefined && now() - entry.lastAttempt < cacheFreshMs) {
      return Promise.resolve(entry.state.value)
    }
    const revision = entry.revision
    const activeGeneration = generation.value
    const current = () => generation.value === activeGeneration && entry.revision === revision
    entry.state.value = { ...entry.state.value, loading: true }
    let response: Promise<T>
    try { response = Promise.resolve(request()) }
    catch (error) { response = Promise.reject(error) }
    entry.pending = (async () => {
      try {
        const data = await response
        if (current()) entry.state.value = { data, loading: false, error: '' }
      } catch (error) {
        if (current()) entry.state.value = {
          ...entry.state.value, loading: false, error: error instanceof Error ? error.message : String(error),
        }
      } finally {
        if (current()) {
          entry.pending = undefined
          entry.lastAttempt = now()
        }
      }
      return entry.state.value
    })()
    return entry.pending
  }

  function invalidate(key: string, drop = false) {
    const entry = get(key)
    entry.revision++
    entry.pending = undefined
    entry.lastAttempt = undefined
    entry.state.value = { ...entry.state.value, loading: false, ...(drop ? { data: undefined, error: '' } : {}) }
  }

  function set<T>(key: string, data: T) {
    const entry = get<T>(key)
    entry.revision++
    entry.pending = undefined
    entry.lastAttempt = now()
    entry.state.value = { data, loading: false, error: '' }
  }

  function clear() {
    for (const entry of entries.values()) entry.state.value = { data: undefined, loading: false, error: '' }
    entries.clear()
    generation.value++
  }

  return { view, load, invalidate, set, clear, generation }
}

export const bridgeReads = createReadCache()
export const localReads = createReadCache()
export const localMemoryKey = 'local-memory'

let sessionOrigin = ''
let sessionToken = ''

export function syncBridgeReads() {
  if (apiClient.baseUrl === sessionOrigin && apiClient.token === sessionToken) return
  sessionOrigin = apiClient.baseUrl
  sessionToken = apiClient.token
  bridgeReads.clear()
}
