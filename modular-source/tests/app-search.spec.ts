import { describe, expect, it } from 'vitest'
import { findModelMessages, searchNavigation } from '../src/api/appSearch'

describe('应用搜索', () => {
  it('finds a model reply past its introduction, preserving its id and the matching words', () => {
    const records = Array.from({ length: 10 }, (_, i) => ({
      id: 'm' + i, role: 'assistant', content: '晨光'.repeat(90) + '  Ocean  ',
    }))
    const hits = findModelMessages(records, '伙伴', 'OCEAN')
    expect(hits).toHaveLength(8)
    expect(hits[0].key).toBe('m9')
    expect(hits[0].detail).toContain('Ocean')
    expect(hits[0].detail.startsWith('…')).toBe(true)
    expect(findModelMessages(records, '伙伴', ' ')).toEqual([])
  })

  it('only links settings visible for the selected wallpaper and platform', () => {
    expect(searchNavigation([], '昼夜', true, true)).toEqual([])
    expect(searchNavigation([], '免打扰', false, false)).toEqual([])
    expect(searchNavigation([], '免打扰', false, true)[0]?.key).toBe('appearance-fullscreen-quiet')
    expect(searchNavigation([], '透明', true, true)[0]?.key).toBe('glass-title')
  })
})
