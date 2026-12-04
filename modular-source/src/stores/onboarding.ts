import { ref } from 'vue'
import { cetvia } from '@/cetvia'
import { useAuthStore } from '@/stores/auth'

export const setupComplete = ref(false)
let checked = false
let pending: Promise<void> | undefined

export async function ensureSetup() {
  if (checked || !cetvia?.onboardingStatus) return
  if (pending) return pending
  pending = (async () => {
    try { setupComplete.value = (await cetvia.onboardingStatus()).completed === true }
    catch { setupComplete.value = false }
    finally { checked = true; pending = undefined }
  })()
  return pending
}

export function markSetupComplete() {
  setupComplete.value = true
  checked = true
  // A bridge selected in the wizard must be verified from its newly saved
  // configuration before the first chat/panel route is rendered.
  const auth = useAuthStore()
  auth.initialized = false
  auth.autoSuppressed = false
}
