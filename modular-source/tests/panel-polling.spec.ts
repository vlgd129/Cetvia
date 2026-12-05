import { nextTick } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import SeeNowPage from '../src/pages/see/SeeNowPage.vue'
import CetviaQqPage from '../src/pages/qq/CetviaQqPage.vue'
import SnowlumaLoginPage from '../src/pages/login/SnowlumaLoginPage.vue'
import { panelSnowluma } from '../src/api/endpoints'
import { mountPanel, unmountPanels } from './support/mountPanel'

const { qqStatus } = vi.hoisted(() => ({ qqStatus: vi.fn() }))
vi.mock('@/cetvia', () => ({ cetvia: { qqStatus } }))
vi.mock('../src/api/endpoints', async importOriginal => ({
  ...await importOriginal<typeof import('../src/api/endpoints')>(), panelSnowluma: vi.fn(),
}))

const seeApi = {
  chatInit: vi.fn(), chatPoll: vi.fn(), startCapture: vi.fn(), stopCapture: vi.fn(), frame: vi.fn(), setDanmaku: vi.fn(),
}
let doc: EventTarget & { hidden: boolean }
function showWindow(visible: boolean) {
  doc.hidden = !visible
  doc.dispatchEvent(new Event('visibilitychange'))
}

beforeEach(() => {
  vi.useFakeTimers()
  doc = Object.assign(new EventTarget(), { hidden: false })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', Object.assign(new EventTarget(), { seeApi, setInterval, clearInterval }))
  seeApi.chatInit.mockResolvedValue({ messages: [] })
  seeApi.chatPoll.mockResolvedValue({ messages: [] })
})
afterEach(() => {
  unmountPanels()
  vi.resetAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('pauses hidden or collapsed chat reads, catches up on return and keeps explicit danmaku running', async () => {
  const page = await mountPanel(SeeNowPage)
  await vi.advanceTimersByTimeAsync(0)
  expect(seeApi.chatInit).toHaveBeenCalledOnce()
  showWindow(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(seeApi.chatPoll).not.toHaveBeenCalled()
  expect(seeApi.stopCapture).not.toHaveBeenCalled()
  showWindow(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(seeApi.chatPoll).toHaveBeenCalledOnce()
  page.chatOpen = false
  await vi.advanceTimersByTimeAsync(60_000)
  expect(seeApi.chatPoll).toHaveBeenCalledOnce()
  showWindow(false)
  await page.toggleDanmaku()
  await vi.advanceTimersByTimeAsync(700)
  expect(seeApi.chatPoll).toHaveBeenCalledTimes(3)
  await page.toggleDanmaku()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(seeApi.chatPoll).toHaveBeenCalledTimes(3)
})

it('serializes history and increments and keeps a cursor batch that finishes while collapsed', async () => {
  const history = Promise.withResolvers<{ messages: unknown[] }>()
  const increment = Promise.withResolvers<{ messages: unknown[] }>()
  seeApi.chatInit.mockReturnValueOnce(history.promise)
  seeApi.chatPoll.mockReturnValueOnce(increment.promise)
  const page = await mountPanel(SeeNowPage)
  await vi.advanceTimersByTimeAsync(2100)
  expect(seeApi.chatPoll).not.toHaveBeenCalled()
  history.resolve({ messages: [] })
  await vi.advanceTimersByTimeAsync(2100)
  expect(seeApi.chatPoll).toHaveBeenCalledOnce()
  page.chatOpen = false
  increment.resolve({ messages: [{ id: '1', role: 'assistant', text: '完整回复', at: 1 }] })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(page.messages.map((m: { text: string }) => m.text)).toEqual(['完整回复'])
  expect(seeApi.chatPoll).toHaveBeenCalledOnce()
  page.chatOpen = true
  await vi.advanceTimersByTimeAsync(0)
  expect(seeApi.chatPoll).toHaveBeenCalledTimes(2)
})

it('only acquires one fallback preview at a time and keeps capture enabled while the preview is hidden', async () => {
  const firstFrame = Promise.withResolvers<string>()
  seeApi.frame.mockReturnValueOnce(firstFrame.promise).mockResolvedValue('second frame')
  const getDisplayMedia = vi.fn().mockRejectedValue(Error('stream unavailable'))
  vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } })
  const page = await mountPanel(SeeNowPage)
  await Promise.all([page.startCapture(), page.startCapture()])
  await vi.advanceTimersByTimeAsync(5000)
  expect(getDisplayMedia).toHaveBeenCalledOnce()
  expect(seeApi.startCapture).toHaveBeenCalledOnce()
  expect(seeApi.frame).toHaveBeenCalledOnce()
  firstFrame.resolve('first frame')
  await vi.advanceTimersByTimeAsync(0)
  showWindow(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(seeApi.frame).toHaveBeenCalledOnce()
  expect(seeApi.stopCapture).not.toHaveBeenCalled()
  expect(page.capturing).toBe(true)
  showWindow(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(page.shot).toBe('second frame')
  expect(seeApi.frame).toHaveBeenCalledTimes(2)
  page.stopCapture()
  await vi.advanceTimersByTimeAsync(1500)
  expect(seeApi.stopCapture).toHaveBeenCalledOnce()
  expect(seeApi.frame).toHaveBeenCalledTimes(2)
})

it('only ticks during visible QQ cooldowns and expires overdue deadlines on return', async () => {
  qqStatus.mockResolvedValue({ mode: 'bundled', cooldownUntil: null, snowlumaCooldownUntil: null })
  const page = await mountPanel(CetviaQqPage)
  await vi.advanceTimersByTimeAsync(0)
  const idle = page.now
  await vi.advanceTimersByTimeAsync(60_000)
  expect(page.now).toBe(idle)
  page.applyStatus({ mode: 'bundled', cooldownUntil: Date.now() + 1500, snowlumaCooldownUntil: Date.now() + 3000 })
  await nextTick()
  expect([page.cooldown, page.snowCooldown]).toEqual([2, 3])
  await vi.advanceTimersByTimeAsync(1000)
  expect([page.cooldown, page.snowCooldown]).toEqual([1, 2])
  showWindow(false)
  await nextTick()
  const hidden = page.now
  await vi.advanceTimersByTimeAsync(60_000)
  expect(page.now).toBe(hidden)
  showWindow(true)
  await nextTick()
  expect([page.cooldown, page.snowCooldown]).toEqual([0, 0])
  page.applyStatus({ mode: 'bundled', snowlumaCooldownUntil: Date.now() + 250 })
  await vi.advanceTimersByTimeAsync(250)
  expect(page.snowCooldown).toBe(0)
  const expired = page.now
  await vi.advanceTimersByTimeAsync(60_000)
  expect(page.now).toBe(expired)
})

it('defers SnowLuma status reads while hidden and refreshes stale data immediately on return', async () => {
  vi.mocked(panelSnowluma).mockResolvedValue({ processes: 1, webuiPort: 5099, connected: true })
  showWindow(false)
  await mountPanel(SnowlumaLoginPage)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(panelSnowluma).not.toHaveBeenCalled()
  showWindow(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(panelSnowluma).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(panelSnowluma).toHaveBeenCalledTimes(2)
  showWindow(false)
  await vi.advanceTimersByTimeAsync(120_000)
  expect(panelSnowluma).toHaveBeenCalledTimes(2)
  showWindow(true)
  await vi.advanceTimersByTimeAsync(0)
  expect(panelSnowluma).toHaveBeenCalledTimes(3)
})
