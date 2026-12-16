/**
 * 图文混排（块级正文 + 内嵌图片）解析与本地化。
 *
 * 为什么不能只靠剪贴板 HTML 里的 `<img src="https://...">`：
 * 1. 微信公众号、知乎、头条号、百家号、搜狐号、CSDN 对外部图片链接普遍存在防盗链拦截、
 *    私有签名过期或直接清洗 `<img>` 的行为，粘贴外链经常整批裂图。
 * 2. 把含图 Markdown 拆成有序的 `[文字块, 图片块, 文字块, ...]`，文字块继续走
 *    `markdownToHtml` + 剪贴板 HTML 粘贴，图片块直接用本地文件走 `clipboard.writeImage` + `paste`
 *    （或编辑器插图控件兜底），触发各平台自己的图片上传链路，落到平台自己的图床。
 */
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { downloadToTemp } from '../hub/media'

export type ContentBlock =
  | { type: 'markdown'; content: string }
  | { type: 'image'; src: string; alt: string }

const IMAGE_REGEX = /!\[([^\]]*)\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g

/** 判断 Markdown 正文是否包含正文内嵌图片（跳过代码块内的示例代码）。 */
export function hasInlineImages(markdown: string): boolean {
  return parseMarkdownBlocks(markdown).some((b) => b.type === 'image')
}

/** 提取正文里所有内嵌图片的原始引用地址（按出现顺序去重）。 */
export function extractMarkdownImages(markdown: string): Array<{ src: string; alt: string }> {
  const seen = new Set<string>()
  const out: Array<{ src: string; alt: string }> = []
  for (const block of parseMarkdownBlocks(markdown)) {
    if (block.type !== 'image' || seen.has(block.src)) continue
    seen.add(block.src)
    out.push({ src: block.src, alt: block.alt })
  }
  return out
}

/**
 * 将 Markdown 拆分为有序的文字块与图片块列表。
 *
 * - 代码块（```...```）内部的图片语法视为代码文本，不拆分。
 * - 支持独占一行的 `![alt](src)` 以及段落中夹杂的图片语法。
 * - 相邻文字行合并为同一个 `markdown` 块，避免不必要的多次剪贴板粘贴。
 */
export function parseMarkdownBlocks(markdown: string): ContentBlock[] {
  if (!markdown) return []
  const lines = markdown.replace(/\r\n/g, '\n').split('\n')
  const blocks: ContentBlock[] = []
  let textBuf: string[] = []
  let inCode = false

  const flushText = () => {
    const joined = textBuf.join('\n').trim()
    textBuf = []
    if (joined) blocks.push({ type: 'markdown', content: joined })
  }

  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inCode = !inCode
      textBuf.push(line)
      continue
    }
    if (inCode) {
      textBuf.push(line)
      continue
    }

    IMAGE_REGEX.lastIndex = 0
    const matches = [...line.matchAll(IMAGE_REGEX)]
    if (matches.length === 0) {
      textBuf.push(line)
      continue
    }

    let cursor = 0
    for (const m of matches) {
      const idx = m.index ?? 0
      const before = line.slice(cursor, idx).trim()
      if (before) textBuf.push(before)
      flushText()

      const alt = (m[1] ?? '').trim()
      const src = (m[2] ?? '').trim()
      if (src) {
        blocks.push({ type: 'image', src, alt })
      }
      cursor = idx + m[0].length
    }
    const after = line.slice(cursor).trim()
    if (after) textBuf.push(after)
  }

  flushText()
  return blocks
}

/**
 * 把 Markdown 图片引用解析为本机可读的图片绝对路径。
 *
 * 支持：
 *  1. 显式映射表 `inlineMap[src]`
 *  2. `file:///` 本地文件 URL
 *  3. 本地绝对路径（Windows 盘符路径或 POSIX 路径）
 *  4. 公网 `http(s)://` URL（即时下载到临时目录）
 */
export async function resolveImageSourceToLocalFile(
  src: string,
  inlineMap?: Record<string, string>,
): Promise<string | null> {
  const raw = (src || '').trim()
  if (!raw) return null

  const mapped = inlineMap?.[raw]
  if (mapped && fs.existsSync(mapped)) return mapped

  if (/^file:\/\//i.test(raw)) {
    try {
      const localPath = fileURLToPath(raw)
      if (fs.existsSync(localPath)) return localPath
    } catch {
      return null
    }
    return null
  }

  if (/^https?:\/\//i.test(raw)) {
    return downloadToTemp(raw, 'inline')
  }

  // 兼容直接填写的本地路径
  if (fs.existsSync(raw)) return raw
  return null
}
