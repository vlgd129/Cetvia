import { describe, expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import StarmapPage from '../src/pages/starmap/StarmapPage.vue'
import MemoriesPage from '../src/pages/memories/MemoriesPage.vue'
import DiaryPage from '../src/pages/diary/DiaryPage.vue'
import LettersPage from '../src/pages/letters/LettersPage.vue'

/**
 * 首屏渲染安全网：onMounted 里的请求还没回来时先渲染一次。
 * 上一批参数页就因为模板里读了还没到的深层字段，整个应用白屏 —— 这里用 SSR 跑 setup + render，
 * 任何 `Cannot read properties of undefined` 都会直接让测试失败。
 */
const pages: Array<[string, unknown]> = [
  ['记忆星图', StarmapPage],
  ['我的记忆', MemoriesPage],
  ['日记', DiaryPage],
  ['信', LettersPage],
]

describe('四个只读页首屏渲染', () => {
  for (const [name, comp] of pages) {
    it(name + '：空数据下渲染不抛错', async () => {
      const html = await renderToString(createSSRApp(comp as never))
      expect(typeof html).toBe('string')
      expect(html.length).toBeGreaterThan(0)
    })
  }

  it('我的记忆：首屏是「读取中…」而未读任何条目字段', async () => {
    const html = await renderToString(createSSRApp(MemoriesPage))
    expect(html).toContain('读取中')
    expect(html).not.toContain('共 0 条')
  })

  it('日记：首屏是「读取中…」而不是空态', async () => {
    const html = await renderToString(createSSRApp(DiaryPage))
    expect(html).toContain('读取中')
  })

  it('信：首屏是「读取中…」而不是空态', async () => {
    const html = await renderToString(createSSRApp(LettersPage))
    expect(html).toContain('读取中')
  })
})
