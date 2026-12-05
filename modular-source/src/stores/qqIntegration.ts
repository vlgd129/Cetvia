import { computed, ref } from 'vue'
import { cetvia } from '@/cetvia'
import { bridgeReads } from '@/api/panelCache'

export const managesQqIntegration = Boolean(cetvia?.integrationQqStatus && cetvia?.integrationQqSetEnabled)
const saved = ref<boolean>()
const connection = bridgeReads.view<{ qqIntegrationEnabled?: boolean }>('status:conn')
// Older standalone bridges predate the optional desktop integration.
export const qqEnabled = computed(() => managesQqIntegration
  ? saved.value === true : connection.value.data?.qqIntegrationEnabled !== false)
export const qqReady = computed(() => saved.value !== undefined)
export const qqBusy = ref(false)
export const qqError = ref('')
let pending: Promise<void> | undefined

export function isQqPage(path: string, localWorkspace = false) {
  // The local parameter editor configures the managed QQ bridge. On a
  // connected bridge the same route edits the companion's general parameters.
  return /^\/(?:qq|snowluma|accounts)\/?$/i.test(path) || (localWorkspace && /^\/params\/?$/i.test(path))
}

function update(request: () => Promise<{ enabled: boolean }>) {
  if (pending) return pending
  qqBusy.value = true
  qqError.value = ''
  pending = Promise.resolve().then(request).then(result => {
    if (typeof result?.enabled !== 'boolean') throw Error('返回的工具状态无效。')
    saved.value = result.enabled
  }).catch((error: unknown) => {
    qqError.value = error instanceof Error ? error.message : '无法读取或保存工具状态。'
  }).finally(() => {
    qqBusy.value = false
    pending = undefined
  })
  return pending
}

export function loadQqIntegration(force = false) {
  if (!managesQqIntegration || (!force && qqReady.value)) return
  return update(() => cetvia!.integrationQqStatus())
}

export function setQqIntegration(enabled: boolean) {
  if (!managesQqIntegration || !qqReady.value) return
  return update(() => cetvia!.integrationQqSetEnabled(enabled))
}
