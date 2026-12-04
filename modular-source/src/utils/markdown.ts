/**
 * 轻量 markdown → HTML（不引第三方库）。
 * 逻辑照抄旧面板 panel-page.js 的 mdLite()：行首 `# / ## / ###` 标题、`> ` 引用、
 * `- ` / `* ` 无序列表、空行分段、其余当段落；所有文字先做 HTML 转义。
 * 只给 v-html 用，输出里只有本文件自己生成的标签，不含用户提供的标签。
 */

/** HTML 转义（先 & 再 < >，与旧版顺序一致） */
export function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
}

/**
 * 轻量 markdown 渲染。
 * - `# 标题` → <h2>，`## ` → <h3>，`### ` → <h4>（与旧版层级映射一致）
 * - `> 引用` → <blockquote>
 * - `- ` / `* ` 连续行合并进一个 <ul>
 * - 其余非空行 → <p>；空行结束列表
 */
export function mdLite(text: unknown): string {
  const raw = String(text ?? '').replace(/\r/g, '')
  const out: string[] = []
  let inList = false
  const closeList = () => {
    if (inList) {
      out.push('</ul>')
      inList = false
    }
  }
  for (const line of raw.split('\n')) {
    const t = line.replace(/\s+$/, '')
    if (!t.trim()) {
      closeList()
      continue
    }
    if (t.startsWith('### ')) {
      closeList()
      out.push('<h4>' + escapeHtml(t.slice(4)) + '</h4>')
    } else if (t.startsWith('## ')) {
      closeList()
      out.push('<h3>' + escapeHtml(t.slice(3)) + '</h3>')
    } else if (t.startsWith('# ')) {
      closeList()
      out.push('<h2>' + escapeHtml(t.slice(2)) + '</h2>')
    } else if (t.startsWith('> ')) {
      closeList()
      out.push('<blockquote>' + escapeHtml(t.slice(2)) + '</blockquote>')
    } else if (t.startsWith('- ') || t.startsWith('* ')) {
      if (!inList) {
        out.push('<ul>')
        inList = true
      }
      out.push('<li>' + escapeHtml(t.slice(2)) + '</li>')
    } else {
      closeList()
      out.push('<p>' + escapeHtml(t) + '</p>')
    }
  }
  closeList()
  return out.join('\n')
}
