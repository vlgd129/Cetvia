import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiClient } from '../src/api/client'
import * as panel from '../src/api/endpoints'

const fixtureOrigin = 'http://127.0.0.1:39417'
const fixtureToken = 'fixture-console-token'
const original = { baseUrl: apiClient.baseUrl, token: apiClient.token }
const fixtureResult = { ok: true, marker: 'fixture response' }
const fetchMock = vi.fn(async (_url: string, _options: RequestInit) => Response.json(fixtureResult))

beforeEach(() => {
  apiClient.baseUrl = fixtureOrigin
  apiClient.token = fixtureToken
  fetchMock.mockClear()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  Object.assign(apiClient, original)
  vi.unstubAllGlobals()
})

function onlyRequest(route: string, method: 'GET' | 'POST') {
  expect(fetchMock).toHaveBeenCalledTimes(1)
  const [address, options] = fetchMock.mock.calls[0]!
  expect(address).toBe(fixtureOrigin + route)
  expect(options.method ?? 'GET').toBe(method)
  expect(options.redirect).toBe('error')
  expect(new URL(address).searchParams.has('token')).toBe(false)
  const headers = new Headers(options.headers)
  expect(headers.get('x-console-token')).toBe(fixtureToken)
  if (method === 'POST') expect(headers.get('content-type')).toBe('application/json')
  return options
}

type PanelCall = () => Promise<unknown>

describe('已有桥接控制台协议', () => {
  const role = '合成人格 / 小鲸'
  const keyword = '星图 & 日记'
  const reads: [PanelCall, string][] = [
    [panel.panelConn, '/api/panel/conn'],
    [panel.panelActivity, '/api/panel/activity'],
    [panel.panelContext, '/api/panel/context'],
    [panel.panelFeatures, '/api/panel/features'],
    [panel.panelHealth, '/api/panel/health'],
    [() => panel.panelLogs(87), '/api/panel/logs?lines=87'],
    [panel.panelParams, '/api/panel/params'],
    [panel.panelSnowluma, '/api/panel/snowluma'],
    [() => panel.rolesContent(role), '/api/roles/content?name=' + encodeURIComponent(role)],
    [panel.starmapView, '/api/starmap/view'],
    [panel.panelWhitelist, '/api/whitelist'],
    [
      () => panel.panelMemories('fact', keyword, 'active'),
      '/api/panel/memories?level=fact&q=' + encodeURIComponent(keyword) + '&status=active',
    ],
    [panel.panelDiary, '/api/panel/diary'],
    [panel.panelLetters, '/api/panel/letters'],
  ]

  it.each(reads)('读取资料时通过已鉴权的现有控制台接口 %s %s', async (run, route) => {
    await expect(run()).resolves.toEqual(fixtureResult)
    expect(onlyRequest(route, 'GET').body).toBeUndefined()
  })

  const writes: [PanelCall, string, object][] = [
    [panel.panelBackup, '/api/panel/backup', {}],
    [() => panel.panelFeaturesSave({ pc: false }), '/api/panel/features', { features: { pc: false } }],
    [panel.panelHealthRun, '/api/panel/health/run', {}],
    [() => panel.panelModeSet('silent'), '/api/panel/mode', { mode: 'silent' }],
    [
      () => panel.panelParamsSave({ mood: { baseline: 1 } }),
      '/api/panel/params',
      { params: { mood: { baseline: 1 } } },
    ],
    [() => panel.panelSnowlumaAction('restart'), '/api/panel/snowluma', { action: 'restart' }],
    [panel.panelWake, '/api/panel/wake', {}],
    [panel.panelRestart, '/api/restart', {}],
    [() => panel.rolesUpdate(role, '这是合成文档'), '/api/roles/update', { name: role, content: '这是合成文档' }],
    [() => panel.panelWhitelistSave({ allow: [], deny: [] }), '/api/whitelist', { allow: [], deny: [] }],
  ]

  it.each(writes)('显式的原控制台操作保留 POST 合同 %s %s', async (run, route, payload) => {
    await expect(run()).resolves.toEqual(fixtureResult)
    expect(JSON.parse(String(onlyRequest(route, 'POST').body))).toEqual(payload)
  })

  it('记忆星图使用该桥接签发的路径票据', async () => {
    fetchMock.mockImplementationOnce(async () => Response.json({ ok: true, ticket: 'fixture-stars' }))
    await expect(apiClient.ticketUrl('/starmap/galaxy')).resolves.toBe(fixtureOrigin + '/starmap/galaxy?ticket=fixture-stars')
    expect(JSON.parse(String(onlyRequest('/api/console/page-ticket', 'POST').body))).toEqual({ path: '/starmap/galaxy' })
  })
})
