import { describe, expect, it, vi } from 'vitest'
import { resolveStarmapSource } from '../src/pages/starmap/source'

describe('star chart source selection', () => {
  it('uses the existing bridge before starting any bundled service', async () => {
    const localUrl = vi.fn(async () => 'http://127.0.0.1:3336/starmap/galaxy')
    expect(await resolveStarmapSource({ bridgeAvailable: true, localOnly: false,
      bridgeUrl: async () => 'http://127.0.0.1:3100/starmap/galaxy?ticket=fixture', localUrl }))
      .toEqual({ source: 'bridge', url: 'http://127.0.0.1:3100/starmap/galaxy?ticket=fixture' })
    expect(localUrl).not.toHaveBeenCalled()
  })
  it.each([false, true])('falls back to the bundled service when bridge availability is %s', async bridgeAvailable => {
    expect(await resolveStarmapSource({ bridgeAvailable, localOnly: false,
      bridgeUrl: async () => { throw Error('fixture offline') },
      localUrl: async () => 'http://127.0.0.1:3336/starmap/galaxy' }))
      .toEqual({ source: 'local', url: 'http://127.0.0.1:3336/starmap/galaxy' })
  })
  it('explicit local mode bypasses the bridge and preserves actionable startup errors', async () => {
    const bridgeUrl = vi.fn(async () => 'unused')
    await expect(resolveStarmapSource({ bridgeAvailable: true, localOnly: true, bridgeUrl,
      localUrl: async () => { throw Error('3336 occupied') } })).rejects.toThrow('3336 occupied')
    expect(bridgeUrl).not.toHaveBeenCalled()
  })
})
