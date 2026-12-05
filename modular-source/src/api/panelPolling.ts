import { onBeforeUnmount, onMounted, shallowRef } from 'vue'

export function useDocumentVisible() {
  const visible = shallowRef(false)
  function sync() { visible.value = !document.hidden }
  onMounted(() => {
    sync()
    document.addEventListener('visibilitychange', sync)
  })
  onBeforeUnmount(() => document.removeEventListener('visibilitychange', sync))
  return visible
}

/** A retained page owns one timer. Hidden/deactivated panels never poll. */
export function createPanelPolling({ read, interval = 3000, now = Date.now,
  setTimer = (f: () => void, ms: number) => setTimeout(f, ms), clearTimer = (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
}: { read: () => Promise<unknown>; interval?: number; now?: () => number
  setTimer?: (f: () => void, ms: number) => ReturnType<typeof setTimeout>
  clearTimer?: (id: ReturnType<typeof setTimeout>) => void }) {
  let active = false; let visible = true; let pending: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | undefined; let last = -Infinity; let queued = false
  function stopTimer() { if (timer !== undefined) clearTimer(timer); timer = undefined }
  function schedule() {
    stopTimer()
    if (active && visible) timer = setTimer(() => { timer = undefined; void refresh() }, Math.max(0, interval-(now()-last)))
  }
  function refresh(force = false): Promise<void> {
    if (pending) { queued ||= force; return pending }
    if (!active || !visible) return Promise.resolve()
    if (!force && now()-last < interval) { schedule(); return Promise.resolve() }
    stopTimer()
    pending = Promise.resolve().then(read).then(() => {}, () => {}).finally(() => {
      last = now(); pending = null
      if (queued && active && visible) { queued = false; void refresh(true) } else { queued = false; schedule() }
    })
    return pending
  }
  return { refresh,
    activate() { if (active) return; active = true; void refresh() },
    deactivate() { active = false; stopTimer() },
    visibility(value: boolean) { visible = value; if (value) void refresh(); else stopTimer() },
  }
}
