import { describe, it, expect } from 'vitest'
import { applyProfile, birthdayLabel, normalizeProfile, useProfileStore, validBirthday } from '../src/stores/profile'

describe('personal profile compatibility and validation', () => {
  it('accepts missing legacy fields and consistently falls back to 伙伴', () => {
    expect(normalizeProfile(undefined)).toEqual({ name: '', subtitle: '', birthday: '', avatar: '' })
    expect(normalizeProfile({ name: 12, birthday: null })).toEqual({ name: '', subtitle: '', birthday: '', avatar: '' })
    applyProfile({ ok: true, profile: normalizeProfile({ name: '   ' }) })
    expect(useProfileStore().displayName).toBe('伙伴')
    expect(useProfileStore().birthdayLabel).toBe('')
    expect(useProfileStore().daysTogether).toBeNull()
  })
  it('validates both supported birthday formats without normalizing invalid dates', () => {
    for (const value of ['', '06-18', '02-29', '2024-02-29', '2026-06-18']) expect(validBirthday(value), value).toBe(true)
    for (const value of ['6-18', '2026-02-29', '2026-04-31', '13-01', '00-10', '0000-01-01', '2026-01-00', 'birthday']) expect(validBirthday(value), value).toBe(false)
    expect(birthdayLabel('2026-06-18')).toBe('6 月 18 日')
    expect(birthdayLabel('')).toBe('')
  })
  it('updates the shared name, birthday, and image immediately without remounting', () => {
    const store = useProfileStore()
    applyProfile({ ok: true, profile: { name: '澄', subtitle: '海风与星光', birthday: '06-18', avatar: 'local/brand/avatar.png' }, avatarUrl: 'data:image/png;base64,cG5n', revision: 'test-2' })
    expect(store.displayName).toBe('澄')
    expect(store.subtitle).toBe('海风与星光')
    expect(store.birthdayLabel).toBe('6 月 18 日')
    expect(store.avatarUrl).toBe('data:image/png;base64,cG5n')
    expect(store.daysTogether).toBeNull()
    applyProfile({ ok: true, profile: normalizeProfile({}), avatarUrl: 'https://remote.invalid/avatar.png' })
    expect(store.avatarUrl).toBeNull()
    expect(store.displayName).toBe('伙伴')
    expect(store.birthdayLabel).toBe('')
  })
})
