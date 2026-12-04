import { describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import { apiClient } from '../src/api/client'
import { bridgeReads, cacheFreshMs, createReadCache, syncBridgeReads } from '../src/api/panelCache'
import { createActivationRead, nearestPanels } from '../src/api/panelReads'

describe('panel read cache', () => {
  it('deduplicates simultaneous requests and skips repeated fetches for 60 seconds', async () => {
    let now = 100
    const cache = createReadCache(() => now)
    const request = vi.fn(async () => ({ value: 1 }))
    const same = cache.load('status', request)
    expect(cache.load('status', request)).toBe(same)
    await same
    now += cacheFreshMs - 1
    expect(cache.view('status').value.data).toEqual({ value: 1 })
    await cache.load('status', request)
    expect(request).toHaveBeenCalledTimes(1)
    now++
    await cache.load('status', request)
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('ten retained-page activations keep one initial request until 60 seconds expire', async () => {
    let now = 100
    const request = vi.fn(async () => 'panel-data')
    const read = createActivationRead(request, { now: () => now })
    await read.refresh()
    for (let activation = 0; activation < 10; activation++) {
      now += 1000
      await read.refresh()
    }
    expect(request).toHaveBeenCalledTimes(1)
    now += 50_000
    await read.refresh()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('a dirty retained draft blocks automatic refresh and explicit invalidation refreshes clean data', async () => {
    let now = 100
    let dirty = false
    const request = vi.fn(async () => 'panel-data')
    const read = createActivationRead(request, { now: () => now, canRefresh: () => !dirty })
    await read.refresh()
    now += cacheFreshMs
    dirty = true
    await read.refresh()
    expect(request).toHaveBeenCalledTimes(1)
    dirty = false
    read.invalidate()
    await read.refresh()
    expect(request).toHaveBeenCalledTimes(2)
    read.markFresh()
    await read.refresh()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('keeps previous data in a background refresh and retains it if the request fails', async () => {
    const cache = createReadCache()
    const response = cache.view<number>('diary')
    await cache.load('diary', async () => 1)
    let reject!: (value: unknown) => void
    const failing = cache.load('diary', () => new Promise((_, done) => { reject = done }), true)
    expect(response.value).toEqual({ data: 1, loading: true, error: '' })
    reject(new Error('fixture offline'))
    await failing
    expect(response.value).toEqual({ data: 1, loading: false, error: 'fixture offline' })
    await cache.load('diary', async () => 2, true)
    expect(response.value).toEqual({ data: 2, loading: false, error: '' })
  })

  it('scopes separate memory queries and discard responses invalidated by a mutation', async () => {
    const cache = createReadCache()
    const key = ref('all')
    const response = cache.view<number>(key)
    await cache.load('all', async () => 1)
    key.value = 'facts'
    expect(response.value.data).toBeUndefined()
    const old = Promise.withResolvers<number>()
    const pending = cache.load('facts', () => old.promise)
    cache.invalidate('facts', true)
    await cache.load('facts', async () => 2)
    old.resolve(3)
    await pending
    expect(response.value.data).toBe(2)
    key.value = 'all'
    expect(response.value.data).toBe(1)
  })

  it('purges session data and drops pending responses on token and origin change', async () => {
    const previous = { token: apiClient.token, origin: apiClient.baseUrl }
    const view = bridgeReads.view<number>('letters')
    try {
      apiClient.token = 'fake-token-first'
      apiClient.baseUrl = 'http://127.0.0.1:49111'
      syncBridgeReads()
      bridgeReads.set('letters', 0)
      const read = Promise.withResolvers<number>()
      const old = bridgeReads.load('letters', () => read.promise, true)
      apiClient.baseUrl = 'http://127.0.0.1:49112'
      syncBridgeReads()
      expect(view.value.data).toBeUndefined()
      bridgeReads.set('letters', 1)
      read.resolve(2)
      await old
      expect(view.value.data).toBe(1)
      apiClient.token = 'fake-token-second'
      syncBridgeReads()
      expect(view.value.data).toBeUndefined()
    } finally {
      apiClient.baseUrl = previous.origin
      apiClient.token = previous.token
      syncBridgeReads()
    }
  })

  it('selects at most three adjacent read views', () => {
    expect(nearestPanels('/chat')).toEqual(['/status', '/starmap', '/memories'])
    expect(nearestPanels('/memories')).toEqual(['/starmap', '/diary', '/status'])
    expect(nearestPanels('/letters')).toEqual(['/diary', '/memories', '/starmap'])
  })
})
