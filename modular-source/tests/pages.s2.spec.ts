import { describe, expect, it } from 'vitest'
import { createSSRApp } from 'vue'
import { renderToString } from 'vue/server-renderer'
import { createMemoryHistory, createRouter } from 'vue-router'
import MaintPage from '../src/pages/maint/MaintPage.vue'
import FuncsPage from '../src/pages/funcs/FuncsPage.vue'
import SnowlumaLoginPage from '../src/pages/login/SnowlumaLoginPage.vue'
import AshuPage from '../src/pages/ashu/AshuPage.vue'
import {
  emptyHealthPayload,
  hoursAgo,
  parseHealthPayload,
  parseLogTail,
} from '../src/pages/maint/types'
import {
  FEATURE_GROUPS,
  FEATURE_LABELS,
  collectFeatures,
  countEnabled,
  emptyFeatureModel,
  parseFeatures,
} from '../src/pages/funcs/types'

/**
 * S2 最后 4 页（维护 / 功能 / 登录管理 / 阿枢）的首屏渲染安全网。
 * 与 pages.render.spec.ts 同一个思路：onMounted 的请求还没回来时先 SSR 渲染一次，
 * 模板里任何 `Cannot read properties of undefined` 都会直接让测试失败（上一批参数页白屏的坑）。
 */
function makeRouter() {
  return createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/', component: { render: () => null } }],
  })
}

async function renderPage(comp: unknown): Promise<string> {
  const router = makeRouter()
  await router.push('/')
  await router.isReady()
  const app = createSSRApp(comp as never)
  app.use(router)
  return renderToString(app)
}

const pages: Array<[string, unknown]> = [
  ['维护', MaintPage],
  ['功能', FuncsPage],
  ['登录管理', SnowlumaLoginPage],
  ['阿枢', AshuPage],
]

describe('S2 四个页面首屏渲染', () => {
  for (const [name, comp] of pages) {
    it(name + '：空数据下渲染不抛错', async () => {
      const html = await renderPage(comp)
      expect(typeof html).toBe('string')
      expect(html.length).toBeGreaterThan(0)
    })
  }

  it('功能：首屏是「读取中…」（数据没到就先读模板深层字段会白屏）', async () => {
    const html = await renderPage(FuncsPage)
    expect(html).toContain('读取中')
  })

  it('维护：首屏是「读取中…」而未读健康/日志深层字段', async () => {
    const html = await renderPage(MaintPage)
    expect(html).toContain('读取中')
  })

  it('阿枢：没有令牌时不挂 iframe，只给提示', async () => {
    const html = await renderPage(AshuPage)
    expect(html).toContain('还没有访问令牌')
    expect(html).not.toContain('<iframe')
  })
})

describe('维护页解析器', () => {
  it('空/怪形状回落成完整空结构（模板可无条件读深层字段）', () => {
    expect(parseHealthPayload(null)).toEqual(emptyHealthPayload())
    expect(parseHealthPayload({ health: 'x', backups: 'y', starmap: [] })).toEqual(
      emptyHealthPayload(),
    )
  })

  it('健康记录逐字段解析，缺字段补 0', () => {
    const d = parseHealthPayload({
      health: {
        at: '2026-11-23T16:20:07.693Z',
        total: '1245',
        counts: { fact: 364, lesson: 622, topic: 'x' },
        ledger: 'BROKEN',
        persona: 3397,
        pending: 0,
      },
      logMB: 12.3,
      backups: [{ name: 'a', mb: 0.4, at: 1700000000000 }, null],
      starmap: { memories: 2101, messages: 182, entities: 48 },
    })
    expect(d.health).not.toBeNull()
    expect(d.health?.total).toBe(1245)
    expect(d.health?.counts.fact).toBe(364)
    expect(d.health?.counts.topic).toBe(0)
    expect(d.health?.ledger).toBe('BROKEN')
    expect(d.logMB).toBe(12.3)
    expect(d.backups).toHaveLength(1)
    expect(d.starmap).toEqual({ memories: 2101, messages: 182, entities: 48, episodes: 0 })
  })

  it('日志尾部：空内容按旧版显示「(空)」', () => {
    expect(parseLogTail({ tail: 'a\nb' })).toBe('a\nb')
    expect(parseLogTail({ tail: '' })).toBe('(空)')
    expect(parseLogTail(null)).toBe('(空)')
  })

  it('「N 小时前」按整小时四舍五入，时间缺失回 null', () => {
    const now = 1_700_000_000_000
    expect(hoursAgo(0, now)).toBeNull()
    expect(hoursAgo(now - 2 * 3_600_000, now)).toBe(2)
    expect(hoursAgo(now - 1.4 * 3_600_000, now)).toBe(1)
  })
})

describe('功能页开关常量与解析', () => {
  it('14 个开关；分组里每个 key 都有标签，且分组覆盖全部开关', () => {
    expect(Object.keys(FEATURE_LABELS)).toHaveLength(14)
    const grouped = FEATURE_GROUPS.flatMap(([, keys]) => keys)
    expect(new Set(grouped)).toEqual(new Set(Object.keys(FEATURE_LABELS)))
    for (const k of grouped) expect(FEATURE_LABELS[k]).toHaveLength(2)
  })

  it('解析：缺字段按「开」（旧版 !== false），未知 key 忽略', () => {
    const m = parseFeatures({ features: { sendMessage: false, 乱写: false } })
    expect(m.sendMessage).toBe(false)
    expect(m.sticker).toBe(true)
    expect('乱写' in m).toBe(false)
    expect(Object.keys(m)).toHaveLength(14)
  })

  it('空数据也能给出完整布尔模型，计数正确', () => {
    expect(countEnabled(emptyFeatureModel())).toEqual({ on: 0, total: 14 })
    expect(parseFeatures(null)).toEqual(
      Object.fromEntries(Object.keys(FEATURE_LABELS).map((k) => [k, true])),
    )
    expect(collectFeatures({ ...emptyFeatureModel(), pc: true })).toMatchObject({
      pc: true,
      voice: false,
    })
  })
})
