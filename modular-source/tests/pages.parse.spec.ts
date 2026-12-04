import { describe, expect, it } from 'vitest'
import { MEM_LEVELS, emptyMemories, parseMemories } from '../src/pages/memories/types'
import { countLines, parseDiary } from '../src/pages/diary/types'
import { parseLetters } from '../src/pages/letters/types'

/** 这四个只读页最容易踩的坑：数据没到/形状不对时模板读到 undefined。这里验证解析器给出的默认形状。 */

describe('MEM_LEVELS', () => {
  it('8 个 tab，key 与中文名照旧版，第一个是「全部」', () => {
    expect(MEM_LEVELS).toHaveLength(8)
    expect(MEM_LEVELS[0]).toEqual(['all', '全部'])
    expect(MEM_LEVELS.map(([k]) => k)).toEqual([
      'all',
      'fact',
      'lesson',
      'topic',
      'project',
      'rules',
      'user',
      'soul',
    ])
  })
})

describe('parseMemories', () => {
  it('空/怪形状都回落到完整空结构，调用方可以直接渲染', () => {
    expect(parseMemories(null)).toEqual(emptyMemories())
    expect(parseMemories({})).toEqual({ items: [], counts: {} })
    expect(parseMemories({ items: 'x', counts: [] })).toEqual({ items: [], counts: {} })
  })

  it('items 逐条补默认值；updated_at 字符串转数字；counts 只留有限数字', () => {
    const d = parseMemories({
      items: [{ id: 7, level: 'fact', title: null, updated_at: '1700000000000' }, null],
      counts: { fact: 12, lesson: 'x', topic: null },
    })
    expect(d.items).toHaveLength(2)
    expect(d.items[0]).toMatchObject({
      id: '7',
      level: 'fact',
      title: '',
      content: '',
      keywords: '',
      project: '',
      importance: null,
      status: '',
      updatedAt: 1700000000000,
    })
    expect(d.items[1]).toMatchObject({ id: '', level: '', updatedAt: 0 })
    expect(d.counts).toEqual({ fact: 12, topic: 0 })
  })
})

describe('parseDiary / countLines', () => {
  it('空输入回落到空数组，行数按真实换行算', () => {
    expect(parseDiary(null)).toEqual([])
    expect(parseDiary({ items: null })).toEqual([])
    expect(countLines('')).toBe(0)
    expect(countLines('甲\n乙')).toBe(2)
    expect(countLines('甲\r\n乙')).toBe(2)
  })

  it('来源文件字段缺省时给出可渲染的默认值', () => {
    const [a] = parseDiary({ items: [{ text: '正文' }] })
    expect(a).toEqual({ who: '未知', exists: false, text: '正文', mtime: 0 })
  })
})

describe('parseLetters', () => {
  it('空输入回落到空数组；thread 缺字段也有完整形状', () => {
    expect(parseLetters(undefined)).toEqual([])
    expect(parseLetters({ threads: {} })).toEqual([])
    const [t] = parseLetters({ threads: [{ title: '想看自己的花费' }] })
    expect(t).toEqual({
      id: 'thread-0',
      title: '想看自己的花费',
      status: '',
      at: 0,
      letter: null,
      replies: [],
      fromQueue: false,
    })
  })

  it('letter / replies 按原字段解析；回信正文缺省为空串', () => {
    const [t] = parseLetters({
      threads: [
        {
          id: 'req:2026/11/1',
          title: '她来信 · 2026/11/1',
          status: '已回',
          at: 1700000000000,
          letter: { name: '信-待处理.md', text: '正文', mtime: 1 },
          replies: [{ name: '回信-关于花费.md' }],
          fromQueue: true,
        },
      ],
    })
    expect(t.letter).toEqual({ name: '信-待处理.md', text: '正文', mtime: 1 })
    expect(t.replies).toEqual([{ name: '回信-关于花费.md', text: '', mtime: 0 }])
    expect(t.fromQueue).toBe(true)
  })
})
