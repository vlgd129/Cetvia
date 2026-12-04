/**
 * ApiClient —— 前端唯一与桥接对话的层。
 * 普通请求通过 `x-console-token` 请求头鉴权。
 * token 取值优先级：URL 查询串 ?token= → localStorage 的 whalePanelToken。
 */

export interface ApiClientOptions {
  baseUrl?: string
  token?: string
  timeoutMs?: number
}

export function controllerOrigin(value: string): string {
  const match = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})\/?$/.exec(value.trim())
  if (!match || Number(match[1]) > 65535) return ''
  return 'http://127.0.0.1:' + match[1]
}

interface ApiBody {
  ok?: boolean
  error?: string
  [key: string]: unknown
}

export class ApiClient {
  baseUrl: string
  /** 可变令牌：登录成功/退出时替换 */
  token: string
  readonly timeoutMs: number

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? '').replace(/\/+$/, '')
    this.timeoutMs = options.timeoutMs ?? 20_000
    this.token = options.token ?? this.readInitialToken()
  }

  private readInitialToken(): string {
    try {
      if (typeof window !== 'undefined') {
        const fromUrl = new URLSearchParams(window.location.search).get('token')
        if (fromUrl) return fromUrl
        return window.localStorage.getItem('whalePanelToken') ?? ''
      }
    } catch {
      /* 非浏览器环境（测试）或存储被禁：返回空 */
    }
    return ''
  }

  /**
   * 拼 URL：只负责拼地址。
   *
   * TOKEN_HEADER_V1（2026-11-25 修 GPT 审查 #12）：token **不再拼进查询串**
   * （URL 会进历史、日志、报错信息里）。改成请求头 x-console-token，
   * 桥接本来就认这个头（主进程那几个接口一直这么调）。
   */
  buildUrl(path: string): string {
    if (!this.baseUrl) throw new Error('请先在 Cetvia 中连接本机桥接')
    return /^https?:\/\//i.test(path) ? path : this.baseUrl + path
  }

  /**
   * 给 iframe / 新窗口用：这些场合没法带请求头，只能把 token 拼回查询串。
   * 普通接口一律用 buildUrl() + x-console-token 头，别用这个。
   */
  buildAuthedUrl(path: string): string {
    const full = this.buildUrl(path)
    if (!this.token) return full
    const sep = full.includes('?') ? '&' : '?'
    return full + sep + 'token=' + encodeURIComponent(this.token)
  }

  /**
   * 给 iframe / 新窗口用的**安全**地址：先用请求头换一张一次性票据（60 秒、绑定路径），
   * 地址里只带 ?ticket=，token 永远不进 URL。
   * 换不到票据（桥接太老）时退回 buildAuthedUrl，保证旧环境还能用。
   */
  async ticketUrl(path: string): Promise<string> {
    try {
      const r = await this.request<{ ok?: boolean; ticket?: string }>('/api/console/page-ticket', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ path }),
      })
      if (r?.ticket) return this.buildUrl(path) + (path.includes('?') ? '&' : '?') + 'ticket=' + encodeURIComponent(r.ticket)
    } catch {
      /* 换不到就走下面的兜底 */
    }
    return this.buildAuthedUrl(path)
  }

  /**
   * 统一请求入口：自动注入 token、默认 20 秒超时、错误归一。
   * 后端包络 {ok:false,error} 或 HTTP 非 2xx 一律抛 Error。
   * options.timeoutMs：个别慢接口（维护页「重新体检」最长 120s）单独放宽，其余仍用默认值。
   */
  async request<T = Record<string, any>>(
    path: string,
    init: RequestInit = {},
    options: { timeoutMs?: number } = {},
  ): Promise<T> {
    const url = this.buildUrl(path)
    if (new URL(url).origin !== new URL(this.baseUrl).origin) throw new Error('请求超出了已连接的控制台地址')
    const timeoutMs = options.timeoutMs ?? this.timeoutMs
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), timeoutMs)
    try {
      const headers = new Headers(init.headers ?? {})
      if (this.token && !headers.has('x-console-token')) headers.set('x-console-token', this.token)
      const res = await fetch(url, { ...init, headers, redirect: 'error', signal: ctrl.signal })
      const value: unknown = await res.json().catch((error: unknown) => {
        if (ctrl.signal.aborted) throw error
        return null
      })
      const body = value && typeof value === 'object' && !Array.isArray(value) ? value as ApiBody : null
      if (!res.ok || body?.ok === false) {
        throw new Error((typeof body?.error === 'string' && body.error) || 'HTTP ' + res.status)
      }
      if (!body) throw new Error('本机桥接返回了无效的响应，请检查连接地址。')
      return body as T
    } catch (err) {
      if (ctrl.signal.aborted) {
        throw new Error('请求超时（' + Math.round(timeoutMs / 1000) + 's）')
      }
      throw err
    } finally {
      clearTimeout(timer)
    }
  }
}

/** 应用级共享实例（stores / pages 都用它） */
export const apiClient = new ApiClient()
