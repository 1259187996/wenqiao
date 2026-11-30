/**
 * 极简 Markdown → HTML。
 *
 * 用途：把正文塞进各平台的 contenteditable 富文本编辑器。
 * 只覆盖文章分发常用的语法，刻意不引入 marked 等依赖（够用且可控）。
 */
/**
 * 输出风格。
 *
 * - `rich`：完整块级结构（h1-h6 / ul / table），给能保留块级语义的编辑器用。
 * - `flat`：只输出**段落**，标题退化成加粗段首、列表退化成「· 」前缀、
 *   表格退化成「列名：值」的行。给「粘贴通道只认段落」的编辑器用（知乎的 Draft.js）。
 *
 * 为什么要单独一档（2026-11-26 用户反馈「知乎发布出来排版混乱」）：
 * 把带 `<h2>`/`<ul>`/`<table>` 的 HTML 粘进知乎，这些块级标签**全部被拍平成段落**，
 * 而且我们输出里标签之间那些字面 `\n` 也被当成换行 → 每段后面多出两个空段，
 * 表格更是被拆成一格一段竖排下来。发出去的文章读起来像一堆散行。
 */
export type MarkdownFlavor = 'rich' | 'flat'

export function markdownToHtml(md: string, flavor: MarkdownFlavor = 'rich'): string {
  if (!md) return ''
  const flat = flavor === 'flat'
  const esc = (s: string) =>
    s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

  const lines = md.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  let inCode = false
  let codeLang = ''
  let listType: 'ul' | 'ol' | null = null
  let olIndex = 0

  const closeList = () => {
    if (listType) {
      out.push(listType === 'ul' ? '</ul>' : '</ol>')
      listType = null
    }
    olIndex = 0
  }

  const inline = (s: string): string => {
    let t = esc(s)
    t = t.replace(/`([^`]+)`/g, '<code>$1</code>')
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    t = t.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>')
    t = t.replace(/!\[([^\]]*)\]\(([^)]+)\)/g, '<img src="$2" alt="$1" />')
    t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')
    return t
  }

  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i]
    const line = raw.trimEnd()

    // 表格（GFM）：表头行 + 分隔行 + 若干数据行。
    // 以前完全没有这一支，表格会被当成三段带竖线的普通段落——公众号那边
    // 看起来就是「排版全乱了」（2026-11-24 反馈）。
    if (!inCode && /\|/.test(line) && i + 1 < lines.length && /^\s*\|?[\s:-]+\|[\s:|-]*$/.test(lines[i + 1])) {
      const splitRow = (row: string): string[] =>
        row
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => c.trim())
      const header = splitRow(line)
      const rows: string[][] = []
      let j = i + 2
      while (j < lines.length && /\|/.test(lines[j]) && lines[j].trim()) {
        rows.push(splitRow(lines[j]))
        j += 1
      }
      closeList()
      if (flat) {
        // 平铺档：一行表格数据 = 一段。第一列当「标签」加粗打头，第二列直接跟上，
        // 再往后的列写成「列名：值」。这样读起来是「品牌：示例公司　去哪核验：官网页脚」，
        // 既有表格的意思，又不会被拍成一格一段竖排下来。
        for (const r of rows) {
          const label = inline(r[0] ?? '')
          const value = inline(r[1] ?? '')
          const others = header.slice(2).map((h, k) => {
            const v = inline(r[k + 2] ?? '')
            return h ? `<strong>${inline(h)}：</strong>${v}` : v
          })
          const head = label ? `<strong>${label}</strong>${value ? `：${value}` : ''}` : value
          out.push(`<p>${[head, ...others].filter(Boolean).join('　')}</p>`)
        }
      } else {
        out.push('<table>')
        out.push('<thead><tr>' + header.map((c) => `<th>${inline(c)}</th>`).join('') + '</tr></thead>')
        if (rows.length) {
          out.push('<tbody>')
          for (const r of rows) {
            // 列数按表头对齐，缺的补空单元格，多的丢掉——避免渲染出错位。
            const cells = header.map((_, k) => inline(r[k] ?? ''))
            out.push('<tr>' + cells.map((c) => `<td>${c}</td>`).join('') + '</tr>')
          }
          out.push('</tbody>')
        }
        out.push('</table>')
      }
      i = j - 1
      continue
    }

    // 代码块
    const fence = line.match(/^```(\w*)/)
    if (fence) {
      if (!inCode) {
        closeList()
        inCode = true
        codeLang = fence[1] || ''
        if (!flat) out.push(`<pre><code class="language-${codeLang}">`)
      } else {
        inCode = false
        if (!flat) out.push('</code></pre>')
      }
      continue
    }
    if (inCode) {
      // 平铺档没有 <pre>，一行代码一段，至少不会被拍成一整块乱码
      out.push(flat ? `<p>${esc(line)}</p>` : esc(raw) + '\n')
      continue
    }

    if (!line.trim()) {
      closeList()
      continue
    }

    const h = line.match(/^(#{1,6})\s+(.*)$/)
    if (h) {
      closeList()
      const level = h[1].length
      // 平铺档的标题只能用「加粗的段首」表达层级——块级标签会被平台拍掉
      if (flat) out.push(`<p><strong>${inline(h[2])}</strong></p>`)
      else out.push(`<h${level}>${inline(h[2])}</h${level}>`)
      continue
    }

    if (/^(-{3,}|\*{3,})$/.test(line.trim())) {
      closeList()
      // 平铺档直接丢掉分割线：它单独成段只会多出一个空行
      if (!flat) out.push('<hr />')
      continue
    }

    const quote = line.match(/^>\s?(.*)$/)
    if (quote) {
      closeList()
      if (flat) out.push(`<p>${inline(quote[1])}</p>`)
      else out.push(`<blockquote>${inline(quote[1])}</blockquote>`)
      continue
    }

    const ul = line.match(/^[-*+]\s+(.*)$/)
    if (ul) {
      if (flat) {
        closeList()
        out.push(`<p>· ${inline(ul[1])}</p>`)
        continue
      }
      if (listType !== 'ul') {
        closeList()
        listType = 'ul'
        out.push('<ul>')
      }
      out.push(`<li>${inline(ul[1])}</li>`)
      continue
    }

    const ol = line.match(/^\d+[.)]\s+(.*)$/)
    if (ol) {
      if (flat) {
        // 平铺档得自己数序号：closeList() 会把 olIndex 清零，不能每行都调它
        if (listType !== 'ol') {
          olIndex = 0
          listType = 'ol'
        }
        olIndex += 1
        out.push(`<p>${olIndex}. ${inline(ol[1])}</p>`)
        continue
      }
      if (listType !== 'ol') {
        closeList()
        listType = 'ol'
        out.push('<ol>')
      }
      out.push(`<li>${inline(ol[1])}</li>`)
      continue
    }

    closeList()
    out.push(`<p>${inline(line)}</p>`)
  }

  if (inCode && !flat) out.push('</code></pre>')
  closeList()
  // 平铺档不能留标签间的字面换行：粘贴时每一个 `\n` 都会被平台当成一次换段，
  // 这正是「每段后面多两个空行」的来源。
  return out.join(flat ? '' : '\n')
}

/**
 * 正文开头若把标题又写了一遍（`# 标题`），去掉这一行。
 *
 * 各平台都有独立的标题字段，正文里再来一遍，读者看到的第一行就是重复的；
 * 有客户反馈过文章发出去时开头重复了标题。
 * 只认完全相同的标题（忽略空白与标点），别把用户真正的首个小标题误删。
 */
export function stripDuplicatedTitle(content: string, title: string): string {
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const firstIndex = lines.findIndex((l) => l.trim().length > 0)
  if (firstIndex < 0) return content
  const heading = lines[firstIndex].match(/^#{1,6}\s+(.*)$/)
  if (!heading) return content
  const normalize = (s: string) => s.replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase()
  if (normalize(heading[1]) !== normalize(title)) return content
  return lines.slice(firstIndex + 1).join('\n')
}

/**
 * 公众号这类「会清洗样式」的编辑器用的排版主题。
 *
 * 这些数值不是随手写的：
 *   - 正文 16px / 行高 1.75 —— 公众号正文的常见舒适区，手机上一行约 18~20 字
 *   - 段间距 16px —— 太挤显得密不透风，太松像断了段落
 *   - 标题逐级递减，且都带上下间距，让层级在纯文本流里也看得出来
 *   - 颜色用中性深灰而不是纯黑，长文阅读更柔和
 *
 * 全部写成内联 style，因为清洗器**会丢 class、但保留 style**。
 */
const S = {
  p: 'margin:0 0 16px;font-size:16px;line-height:1.75;color:#3f3f3f;letter-spacing:.5px',
  h1: 'margin:32px 0 16px;font-size:22px;line-height:1.4;font-weight:700;color:#1a1a1a',
  h2: 'margin:28px 0 14px;font-size:19px;line-height:1.45;font-weight:700;color:#1a1a1a',
  h3: 'margin:24px 0 12px;font-size:17px;line-height:1.5;font-weight:600;color:#1a1a1a',
  ul: 'margin:0 0 16px;padding-left:24px;font-size:16px;line-height:1.75;color:#3f3f3f',
  li: 'margin:0 0 8px',
  quote:
    'margin:0 0 16px;padding:12px 16px;border-left:3px solid #d0d0d0;background:#f7f7f7;' +
    'font-size:15px;line-height:1.7;color:#666',
  code: 'padding:2px 5px;border-radius:3px;background:#f2f2f2;font-size:14px;font-family:Menlo,Consolas,monospace',
  pre:
    'margin:0 0 16px;padding:14px 16px;border-radius:6px;background:#f7f7f7;overflow-x:auto;' +
    'font-size:13px;line-height:1.6;font-family:Menlo,Consolas,monospace',
  table: 'margin:0 0 16px;border-collapse:collapse;width:100%;font-size:14px',
  th: 'padding:8px 10px;border:1px solid #e2e2e2;background:#f7f7f7;font-weight:600;text-align:left',
  td: 'padding:8px 10px;border:1px solid #e2e2e2',
  hr: 'margin:24px 0;border:0;border-top:1px solid #e2e2e2',
  img: 'max-width:100%;height:auto;display:block;margin:0 auto 16px',
  strong: 'font-weight:600;color:#1a1a1a',
}

/**
 * 给已经生成的 HTML 补上内联样式。
 *
 * 直接对标签字符串做替换，而不是先 parse 再序列化：这里的 HTML 全部由
 * {@link markdownToHtml} 产出，标签集合是封闭的（就下面这些），正则足够安全；
 * 引进程 HTML 解析库反而要为公众号那套怪癖付更多维护成本。
 */
export function applyInlineStyles(html: string): string {
  if (!html) return ''
  let out = html

  // 先处理需要内部结构变化的：代码块、行内代码要在通用标签替换前完成，
  // 否则 <code> 会被后面带着 pre 样式的规则误伤。
  out = out.replace(/<pre>/g, `<pre style="${S.pre}">`)
  out = out.replace(/<code( class="language-[^"]*")?>/g, (m, cls) =>
    cls ? `<code${cls} style="${S.code}">` : `<code style="${S.code}">`,
  )

  for (const level of [1, 2, 3, 4, 5, 6] as const) {
    const style = level === 1 ? S.h1 : level === 2 ? S.h2 : S.h3
    out = out.replace(new RegExp(`<h${level}>`, 'g'), `<h${level} style="${style}">`)
  }

  out = out.replace(/<p>/g, `<p style="${S.p}">`)
  out = out.replace(/<ul>/g, `<ul style="${S.ul}">`)
  out = out.replace(/<ol>/g, `<ol style="${S.ul}">`)
  out = out.replace(/<li>/g, `<li style="${S.li}">`)
  out = out.replace(/<blockquote>/g, `<blockquote style="${S.quote}">`)
  out = out.replace(/<table>/g, `<table style="${S.table}">`)
  out = out.replace(/<th>/g, `<th style="${S.th}">`)
  out = out.replace(/<td>/g, `<td style="${S.td}">`)
  out = out.replace(/<hr \/>/g, `<hr style="${S.hr}" />`)
  out = out.replace(/<img /g, `<img style="${S.img}" `)
  out = out.replace(/<strong>/g, `<strong style="${S.strong}">`)

  // 最外层包一个 section：公众号里这是最常见的容器，能带上整篇的字号与行高，
  // 也方便它自己的编辑器识别成「一段完整内容」而不是一堆散落的段落。
  return `<section style="font-size:16px;line-height:1.75;color:#3f3f3f">${out}</section>`
}
