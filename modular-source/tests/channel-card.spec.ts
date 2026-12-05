import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { afterEach, expect, it, vi } from 'vitest'
import ChannelConnectionCard from '../src/components/ChannelConnectionCard.vue'
import { mountPanel, unmountPanels } from './support/mountPanel'

const ipc = vi.hoisted(() => ({ openDsh: vi.fn(), channelConnection: vi.fn() }))
vi.mock('@/cetvia', () => ({ cetvia: ipc }))
afterEach(() => { unmountPanels(); vi.resetAllMocks() })

it('opens DSH independently while keeping the pending pairing details available', async () => {
  const html = await renderToString(createSSRApp(ChannelConnectionCard))
  expect(html).toContain('DSH通道')
  expect(html).toContain('打开 DSH')
  const page = await mountPanel(ChannelConnectionCard)
  const pairing = { needsApproval: true, fingerprint: 'device-fingerprint', checks: [] }
  ipc.channelConnection.mockResolvedValueOnce(pairing)
  await page.run('pair')

  let complete!: (value: { ok: boolean; message: string }) => void
  ipc.openDsh.mockImplementationOnce(() => new Promise(resolve => { complete = resolve }))
  const opening = page.openDsh()
  await page.openDsh()
  expect(ipc.openDsh).toHaveBeenCalledTimes(1)
  expect(page.openingDsh).toBe(true)
  complete({ ok: true, message: '已打开 DSH。' })
  await opening
  expect(page.openingDsh).toBe(false)
  expect(page.launchResult.message).toBe('已打开 DSH。')
  expect(page.result).toEqual(pairing)

  ipc.openDsh.mockResolvedValueOnce({ ok: false, message: '请安装 DSH。' })
  await page.openDsh()
  expect(page.launchResult).toEqual({ ok: false, message: '请安装 DSH。' })
  expect(ipc.channelConnection).toHaveBeenCalledTimes(1)
})
