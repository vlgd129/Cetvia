import { describe,it,expect,vi } from 'vitest'
import { createDashboardPolling } from '../src/pages/dashboard/polling'
import { formatTokens,formatWallet,formatMoney } from '../src/pages/dashboard/types'
describe('dashboard polling',()=>{
  it('does not add requests for ten rapid re-entries and stops when hidden',async()=>{
    vi.useFakeTimers()
    const read=vi.fn(async()=>{})
    const poller=createDashboardPolling({read})
    poller.activate();await vi.advanceTimersByTimeAsync(1)
    for(let i=0;i<10;i++){poller.deactivate();poller.activate()}
    await vi.advanceTimersByTimeAsync(1);expect(read).toHaveBeenCalledTimes(1)
    poller.visibility(false);await vi.advanceTimersByTimeAsync(30000);expect(read).toHaveBeenCalledTimes(1)
    poller.visibility(true);await vi.advanceTimersByTimeAsync(1);expect(read).toHaveBeenCalledTimes(2)
    poller.deactivate();await vi.advanceTimersByTimeAsync(30000);expect(read).toHaveBeenCalledTimes(2)
    vi.useRealTimers()
  })
  it('never overlaps reads and queues one requested range refresh',async()=>{
    vi.useFakeTimers();let release:()=>void=()=>{}
    const gate=new Promise<void>(resolve=>{release=resolve})
    const read=vi.fn().mockReturnValueOnce(gate).mockResolvedValue(undefined)
    const poller=createDashboardPolling({read});poller.activate();await Promise.resolve()
    void poller.refresh(true);void poller.refresh(true)
    expect(read).toHaveBeenCalledTimes(1);release();await vi.advanceTimersByTimeAsync(1)
    expect(read).toHaveBeenCalledTimes(2);poller.deactivate();vi.useRealTimers()
  })
})
it('formats unknown separately from zero and does not round small positive balances to zero',()=>{
  expect(formatTokens(null)).toBe('—');expect(formatTokens(0)).toBe('0')
  expect(formatMoney(null,'CNY')).toBe('—');expect(formatWallet('0.00001','CNY')).toBe('<¥0.01')
  expect(formatWallet('0','CNY')).toContain('0.00')
})
