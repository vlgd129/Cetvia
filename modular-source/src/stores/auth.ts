import { defineStore } from 'pinia'
import { apiClient, controllerOrigin } from '@/api/client'
import { panelConn } from '@/api/endpoints'
import { bridgeReads, syncBridgeReads } from '@/api/panelCache'
import { cetvia } from '@/cetvia'

const TOKEN_KEY = 'whalePanelToken'
const ORIGIN_KEY = 'cetviaConsoleOrigin'
const initializations = new WeakMap<object, Promise<void>>()

export function connectionReason(error: unknown): string {
  const text = error instanceof Error ? error.message : ''
  if (/401|403|令牌|鉴权|unauthori[sz]ed/i.test(text)) return '本机桥接未接受访问令牌，请检查令牌是否已更新，或手动填写。'
  if (/超时|timeout|timed out/i.test(text)) return '连接本机桥接超时，请确认桥接正在运行后再手动连接。'
  return '连接不到本机桥接，请确认地址和桥接运行状态，或手动填写访问令牌。'
}

/**
 * 鉴权：token 读写（localStorage）、登录态。
 * login(token)：调 /api/panel/conn 验证，成功才持久化，失败回滚并抛错。
 */
export const useAuthStore = defineStore('auth', {
  state: () => ({
    token: apiClient.token,
    loggedIn: false,
    verifying: false,
    initialized: false,
    initializing: false,
    loginOrigin: '',
    loginReason: '',
    autoSuppressed: false,
  }),
  actions: {
    /** Startup verifies the current native configuration before any route trusts a previous session. */
    async initialize(): Promise<void> {
      if (this.initialized || this.autoSuppressed) return
      const running = initializations.get(this)
      if (running) return running
      const work = (async () => {
        this.initializing = true
        this.loggedIn = false
        this.loginReason = ''
        try {
          if (cetvia?.consoleAccess) {
            // Native installations recover from their current bridge file or local credential file.
            // Remove the old browser copy so a rotated token cannot bypass this verification.
            this.clearBrowserCredential()
            apiClient.token = ''
            apiClient.baseUrl = ''
            this.token = ''
            syncBridgeReads()
            const access = await cetvia.consoleAccess()
            this.loginOrigin = access.origin || ''
            if (!access.ok || !access.token) {
              this.loginReason = access.reason || '未能自动读取本机令牌，请手动填写。'
              return
            }
            try {
              await this.login(access.origin, access.token, { persist: false })
              return
            } catch (error) {
              this.loginReason = connectionReason(error)
              // A valid manually saved token can recover an outdated sibling file.
              const fallback = await cetvia.consoleAccess(true)
              if (fallback.ok && fallback.token && fallback.source === 'local' &&
                  (fallback.origin !== access.origin || fallback.token !== access.token)) {
                try {
                  await this.login(fallback.origin, fallback.token, { persist: false })
                  return
                } catch (fallbackError) { this.loginReason = connectionReason(fallbackError) }
              }
            }
          } else {
            // Browser-only use keeps its old saved login, but verifies it before granting access.
            let savedOrigin = ''
            try { savedOrigin = controllerOrigin(window.localStorage.getItem(ORIGIN_KEY) ?? '') } catch {}
            const savedToken = apiClient.token
            this.loginOrigin = savedOrigin
            if (savedOrigin && savedToken) {
              try { await this.login(savedOrigin, savedToken) }
              catch (error) { this.loginReason = connectionReason(error) }
            } else this.loginReason = '请填写本机桥接地址和访问令牌。'
          }
        } catch { this.loginReason = '无法读取本机连接设置；可手动填写访问令牌。' }
        finally {
          this.initializing = false
          this.initialized = true
        }
      })()
      initializations.set(this, work)
      try { await work } finally { initializations.delete(this) }
    },
    /** 用候选令牌调 /api/panel/conn 验证；成功才持久化，失败回滚并抛错 */
    async login(address: string, token: string, options: { persist?: boolean } = {}): Promise<void> {
      const origin = controllerOrigin(address)
      if (!origin) throw new Error('请输入 http://127.0.0.1:端口 格式的控制台桥接地址')
      const prev = apiClient.token
      const prevOrigin = apiClient.baseUrl
      apiClient.token = token
      apiClient.baseUrl = origin
      syncBridgeReads()
      this.verifying = true
      try {
        const connected = await panelConn()
        bridgeReads.set('status:conn', connected)
        if (options.persist !== false) this.persist(origin, token)
        this.token = token
        this.loggedIn = true
        this.loginOrigin = origin
        this.loginReason = ''
        this.autoSuppressed = false
      } catch (err) {
        apiClient.token = prev
        apiClient.baseUrl = prevOrigin
        syncBridgeReads()
        throw err
      } finally {
        this.verifying = false
      }
    },
    /** 清除本地令牌，回到未登录 */
    logout() {
      apiClient.token = ''
      apiClient.baseUrl = ''
      syncBridgeReads()
      this.token = ''
      this.loggedIn = false
      this.autoSuppressed = true
      this.initialized = true
      this.loginReason = '已退出登录。可手动连接；本次运行不会自动重新登录。'
      this.clearBrowserCredential()
    },
    clearBrowserCredential() {
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.removeItem(TOKEN_KEY)
          window.localStorage.removeItem(ORIGIN_KEY)
        }
      } catch {
        /* 存储不可用时忽略 */
      }
    },
    persist(origin: string, token: string) {
      try {
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(ORIGIN_KEY, origin)
          window.localStorage.setItem(TOKEN_KEY, token)
        }
      } catch {
        /* 写不进存储时仅本次会话有效 */
      }
    },
  },
})
