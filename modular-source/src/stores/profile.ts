import { computed, reactive, ref } from 'vue'
import { cetvia, type CetviaProfile, type CetviaProfileSave, type CetviaProfileSnapshot } from '@/cetvia'

const emptyProfile = (): CetviaProfile => ({ name: '', subtitle: '', birthday: '', avatar: '' })
export function normalizeProfile(value: unknown): CetviaProfile {
  const row = value && typeof value === 'object' ? value as Record<string, unknown> : {}
  return Object.fromEntries(Object.keys(emptyProfile()).map(key => [key, typeof row[key] === 'string' ? row[key].trim() : ''])) as unknown as CetviaProfile
}
export function validBirthday(value: string): boolean {
  if (!value) return true
  const match = /^(?:(\d{4})-)?(\d{2})-(\d{2})$/.exec(value)
  if (!match) return false
  const year = match[1] ? Number(match[1]) : 2000
  const month = Number(match[2]), day = Number(match[3])
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(2000, month - 1, day))
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return false
  return month !== 2 || day !== 29 || !match[1] || year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
}
export function birthdayLabel(value: string): string {
  if (!value || !validBirthday(value)) return ''
  const parts = value.split('-')
  return `${Number(parts.at(-2))} 月 ${Number(parts.at(-1))} 日`
}

const profile = ref<CetviaProfile>(emptyProfile())
const avatarUrl = ref<string | null>(null)
const revision = ref('')
const roleName = ref('')
const loaded = ref(false)
const busy = ref(false)
const error = ref('')
let pending: Promise<void> | undefined
let subscribed = false

export function applyProfile(snapshot: CetviaProfileSnapshot) {
  if (!snapshot?.ok) throw new Error(snapshot?.error || snapshot?.reason || '无法读取个性化设置。')
  profile.value = normalizeProfile(snapshot.profile)
  avatarUrl.value = typeof snapshot.avatarUrl === 'string' && snapshot.avatarUrl.startsWith('data:image/') ? snapshot.avatarUrl : null
  revision.value = snapshot.revision ?? ''
  roleName.value = typeof snapshot.roleName === 'string' ? snapshot.roleName : ''
  loaded.value = true
  error.value = ''
}

async function refresh(force = false): Promise<void> {
  if (pending) return pending
  if (loaded.value && !force) return
  if (!subscribed && cetvia?.onProfileChanged) {
    subscribed = true
    cetvia.onProfileChanged(snapshot => { try { applyProfile(snapshot) } catch { /* retain current profile */ } })
  }
  if (!cetvia?.profileRead) { loaded.value = true; return }
  pending = (async () => {
    try { applyProfile(await cetvia.profileRead()) }
    catch (e) { error.value = e instanceof Error ? e.message : '无法读取个性化设置。' }
    finally { pending = undefined }
  })()
  return pending
}
async function save(input: CetviaProfileSave): Promise<void> {
  if (!cetvia?.profileSave) throw new Error('请在 Cetvia 桌面应用中保存个性化设置。')
  if (busy.value) throw new Error('正在保存，请稍候。')
  busy.value = true
  try { applyProfile(await cetvia.profileSave(input)) }
  finally { busy.value = false }
}
const store = reactive({ profile, avatarUrl, revision, roleName, loaded, busy, error,
  displayName: computed(() => profile.value.name || '伙伴'),
  subtitle: computed(() => profile.value.subtitle),
  birthdayLabel: computed(() => birthdayLabel(profile.value.birthday)),
  daysTogether: computed(() => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(profile.value.birthday) || !validBirthday(profile.value.birthday)) return null
    const [year = 2000, month = 1, day = 1] = profile.value.birthday.split('-').map(Number)
    const born = new Date(0); born.setFullYear(year, month - 1, day); born.setHours(0, 0, 0, 0)
    return Math.max(1, Math.floor((Date.now() - born.getTime()) / 86400000) + 1)
  }), refresh, save,
})
export function useProfileStore() { return store }
