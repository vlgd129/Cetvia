import { afterEach, describe, expect, it, vi } from 'vitest'
import { ApiClient, controllerOrigin } from '../src/api/client'

/** 模拟 fetch：返回指定 JSON 包络 */
function mockFetch(body: unknown, ok = true, status = 200) {
  return vi.fn(async (_url: string, _init: RequestInit) => ({ ok, status, json: async () => body }))
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('ApiClient', () => {
  it('未配置地址时不请求桥接，访问令牌不会发往其他服务', async () => {
    const fetchMock = mockFetch({ ok: true })
    vi.stubGlobal('fetch', fetchMock)
    const client = new ApiClient({ baseUrl: '', token: 'fixture' })
    await expect(client.request('/api/panel/conn')).rejects.toThrow('请先在 Cetvia 中连接本机桥接')
    client.baseUrl = 'http://127.0.0.1:3100'
    await expect(client.request('http://127.0.0.1:3101/api/panel/conn')).rejects.toThrow('超出了已连接')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('接受明确填写的本机地址，拒绝外部地址及带路径的地址', () => {
    expect(controllerOrigin(' http://127.0.0.1:3100/ ')).toBe('http://127.0.0.1:3100')
    for (const address of ['https://example.test:3100', 'http://127.0.0.1',
      'http://127.0.0.1:65536', 'http://127.0.0.1:3100/start', 'http://127.0.0.1:3100/?token=fixture']) {
      expect(controllerOrigin(address)).toBe('')
    }
  })

  it('无 token 时 URL 只拼 baseUrl + path，也不发送鉴权头', async () => {
    const fetchMock = mockFetch({ ok: true })
    vi.stubGlobal('fetch', fetchMock)

    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:3100', token: '' })
    await client.request('/api/panel/conn')

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const url = fetchMock.mock.calls[0][0] as string
    expect(url).toBe('http://127.0.0.1:3100/api/panel/conn')
    expect(new Headers(fetchMock.mock.calls[0][1].headers).get('x-console-token')).toBeNull()
  })

  it('令牌通过鉴权头发送，URL 不含令牌', async () => {
    const fetchMock = mockFetch({ ok: true })
    vi.stubGlobal('fetch', fetchMock)

    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:3100', token: 'a b&c' })
    await client.request('/api/panel/conn')

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:3100/api/panel/conn')
    expect(new Headers(init.headers).get('x-console-token')).toBe('a b&c')
  })

  it('保留调用方的查询串，使用鉴权头发送令牌', async () => {
    const fetchMock = mockFetch({ ok: true })
    vi.stubGlobal('fetch', fetchMock)

    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:3100', token: 't' })
    await client.request('/api/roles/content?name=温柔小鲸鱼')

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('http://127.0.0.1:3100/api/roles/content?name=温柔小鲸鱼')
    expect(new Headers(init.headers).get('x-console-token')).toBe('t')
  })

  it('后端返回 {ok:false,error} 时归一抛 Error(error)', async () => {
    vi.stubGlobal('fetch', mockFetch({ ok: false, error: '令牌不对' }))

    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:3100', token: 'x' })
    await expect(client.request('/api/panel/conn')).rejects.toThrow('令牌不对')
  })

  it('HTTP 非 2xx 且无 error 字段时抛 HTTP 状态', async () => {
    vi.stubGlobal('fetch', mockFetch({}, false, 502))

    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:3100', token: 'x' })
    await expect(client.request('/api/panel/conn')).rejects.toThrow('HTTP 502')
  })

  it('返回 HTML 的 HTTP 200 不会被当作桥接连接成功', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<html>Not Cetvia</html>')))
    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:3100', token: 'x' })
    await expect(client.request('/api/panel/conn')).rejects.toThrow('本机桥接返回了无效的响应')
  })

  it('收到响应头后，读取超时的正文也会报告请求超时', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('fetch', vi.fn(async (_url, options: RequestInit) => ({
      ok: true,
      status: 200,
      json: () => new Promise((_resolve, reject) => {
        options.signal?.addEventListener('abort', () => reject(options.signal?.reason), { once: true })
      }),
    })))
    const client = new ApiClient({ baseUrl: 'http://127.0.0.1:3100', token: 'x', timeoutMs: 1000 })
    const result = expect(client.request('/api/panel/conn')).rejects.toThrow('请求超时（1s）')
    await vi.advanceTimersByTimeAsync(1000)
    await result
  })
})
