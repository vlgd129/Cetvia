import { computed } from 'vue'
import { defineStore } from 'pinia'
import { bridgeReads, syncBridgeReads } from '@/api/panelCache'
import { statusKey, statusReads } from '@/api/panelReads'
import { qqEnabled } from '@/stores/qqIntegration'

type SlotKey = keyof typeof statusReads
type StatusData = Record<string, any>
const slots = Object.keys(statusReads) as SlotKey[]

export const useStatusStore = defineStore('status', () => {
  const snapshots = Object.fromEntries(slots.map(name => [name, bridgeReads.view<StatusData>(statusKey(name))])) as Record<SlotKey, ReturnType<typeof bridgeReads.view<StatusData>>>
  const data = (slot: SlotKey) => computed(() => snapshots[slot].value.data ?? null)
  const conn = data('conn')
  const context = data('context')
  const activity = data('activity')
  const snowluma = data('snowluma')
  const starmap = data('starmap')
  const activeSlots = computed(() => slots.filter(name => name !== 'snowluma' || qqEnabled.value))
  const errors = computed(() => Object.fromEntries(activeSlots.value
    .filter(name => snapshots[name].value.error).map(name => [name, snapshots[name].value.error])))
  const loading = computed(() => activeSlots.value.some(name => snapshots[name].value.loading))
  const loaded = computed(() => activeSlots.value.some(name => snapshots[name].value.data !== undefined))
  const initiallyLoading = computed(() => !loaded.value && (loading.value || !Object.keys(errors.value).length))

  function refresh(force = false) {
    syncBridgeReads()
    return Promise.all(activeSlots.value.map(name => bridgeReads.load(statusKey(name), statusReads[name], force)))
  }

  function expire() {
    for (const name of slots) bridgeReads.invalidate(statusKey(name))
  }

  function updateMode(mode: string) {
    if (conn.value) bridgeReads.set(statusKey('conn'), { ...conn.value, mode })
    bridgeReads.invalidate(statusKey('context'))
  }

  return {
    conn, context, activity, snowluma, starmap, errors, loading, loaded, initiallyLoading,
    online: computed(() => !!conn.value),
    dshReady: computed(() => !!conn.value?.dshReady),
    mode: computed(() => conn.value?.mode || 'active'),
    silent: computed(() => conn.value?.mode === 'silent'),
    snowConnected: computed(() => !!snowluma.value?.connected),
    starmapStats: computed(() => starmap.value?.stats || {}),
    allOk: computed(() => activeSlots.value.every(name => !!snapshots[name].value.data)),
    refresh, updateMode, expire,
  }
})
