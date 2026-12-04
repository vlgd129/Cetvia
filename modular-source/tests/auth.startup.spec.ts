import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { apiClient } from '../src/api/client'

const native = vi.hoisted(() => ({
  consoleAccess: vi.fn(),
  rememberConsoleAccess: vi.fn(),
}))

vi.mock('@/cetvia', () => ({ cetvia: native }))

class MemoryStorage {
  private values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
  removeItem(key: string) { this.values.delete(key) }
}

let storage: MemoryStorage

function response(body: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => body }
}

beforeEach(() => {
  vi.clearAllMocks()
  storage = new MemoryStorage()
  vi.stubGlobal('window', { location: { search: '' }, localStorage: storage } as unknown as Window)
  vi.stubGlobal('fetch', vi.fn(async () => response({ ok: true })))
  apiClient.baseUrl = ''
  apiClient.token = ''
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('startup bridge login', () => {
  it('uses the current bridge token, validates it, and removes stale browser credentials', async () => {
    const { useAuthStore } = await import('../src/stores/auth')
    storage.setItem('whalePanelToken', 'stale-browser-token')
    storage.setItem('cetviaConsoleOrigin', 'http://127.0.0.1:3100')
    apiClient.baseUrl = 'http://127.0.0.1:3100'
    apiClient.token = 'stale-browser-token'
    native.consoleAccess.mockResolvedValue({
      ok: true, origin: 'http://127.0.0.1:3100', token: 'current-bridge-token', source: 'bridge-config',
    })

    const auth = useAuthStore()
    await auth.initialize()

    expect(native.consoleAccess).toHaveBeenCalledTimes(1)
    expect(auth.loggedIn).toBe(true)
    expect(apiClient.token).toBe('current-bridge-token')
    expect(storage.getItem('whalePanelToken')).toBeNull()
    expect(storage.getItem('cetviaConsoleOrigin')).toBeNull()
    expect(storage.getItem('current-bridge-token')).toBeNull()
    const [, init] = vi.mocked(fetch).mock.calls[0]
    expect(new Headers(init.headers).get('x-console-token')).toBe('current-bridge-token')
  })

  it('shows the native discovery reason without attempting a request when the token is absent', async () => {
    const { useAuthStore } = await import('../src/stores/auth')
    native.consoleAccess.mockResolvedValue({
      ok: false, origin: 'http://127.0.0.1:3100', reason: '找不到桥接令牌文件；可手动填写访问令牌。',
    })

    const auth = useAuthStore()
    await auth.initialize()

    expect(auth.loggedIn).toBe(false)
    expect(auth.loginReason).toContain('手动填写')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sanitizes rejected-token errors instead of displaying server details', async () => {
    const { useAuthStore, connectionReason } = await import('../src/stores/auth')
    native.consoleAccess.mockResolvedValue({
      ok: true, origin: 'http://127.0.0.1:3100', token: 'secret-token-should-not-render', source: 'bridge-config',
    })
    vi.mocked(fetch).mockResolvedValue(response({ ok: false, error: '401 private response secret-token-should-not-render' }, false, 401) as never)

    const auth = useAuthStore()
    await auth.initialize()

    expect(auth.loggedIn).toBe(false)
    expect(auth.loginReason).toContain('未接受访问令牌')
    expect(auth.loginReason).not.toContain('secret-token')
    expect(connectionReason(new Error('timeout raw secret-token'))).not.toContain('secret-token')
  })

  it('does not automatically log back in after the user logs out', async () => {
    const { useAuthStore } = await import('../src/stores/auth')
    native.consoleAccess.mockResolvedValue({
      ok: true, origin: 'http://127.0.0.1:3100', token: 'current-bridge-token', source: 'bridge-config',
    })
    const auth = useAuthStore()
    await auth.initialize()
    expect(auth.loggedIn).toBe(true)
    auth.logout()
    await auth.initialize()

    expect(auth.loggedIn).toBe(false)
    expect(native.consoleAccess).toHaveBeenCalledTimes(1)
    expect(auth.loginReason).toContain('已退出登录')
  })
})
