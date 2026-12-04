import { describe, expect, it } from 'vitest'
import { escapeHtml, mdLite } from '../src/utils/markdown'

describe('mdLite', () => {
  it('标题层级照旧版：h1→h2，h2→h3，h3→h4', () => {
    expect(mdLite('# 大标题')).toBe('<h2>大标题</h2>')
    expect(mdLite('## 小标题')).toBe('<h3>小标题</h3>')
    expect(mdLite('### 更小')).toBe('<h4>更小</h4>')
  })

  it('连续列表行合并进一个 ul，空行结束列表', () => {
    expect(mdLite('- 一\n- 二\n\n段落')).toBe('<ul>\n<li>一</li>\n<li>二</li>\n</ul>\n<p>段落</p>')
  })

  it('引用与星号列表', () => {
    expect(mdLite('> 引用一句')).toBe('<blockquote>引用一句</blockquote>')
    expect(mdLite('* 星星')).toBe('<ul>\n<li>星星</li>\n</ul>')
  })

  it('所有正文都做 HTML 转义（先 & 再 < >）', () => {
    expect(mdLite('<script>alert(1)</script>')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')
    expect(mdLite('a & <b>')).toBe('<p>a &amp; &lt;b&gt;</p>')
    expect(escapeHtml('"')).toBe('"')
  })

  it('CRLF 与行尾空白不影响分段，空输入返回空串', () => {
    expect(mdLite('甲\r\n乙')).toBe('<p>甲</p>\n<p>乙</p>')
    expect(mdLite('  ')).toBe('')
    expect(mdLite(null)).toBe('')
    expect(mdLite(undefined)).toBe('')
  })
})
