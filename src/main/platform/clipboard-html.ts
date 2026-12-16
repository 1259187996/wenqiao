import fs from 'node:fs'
import { clipboard, ClipboardItem, nativeImage } from 'electron'

/**
 * HTML → 纯文本兜底。块级标签边界换成**一个**换行。
 *
 * ⚠️ 旧实现是 `html.replace(/<[^>]+>/g, '\n')`：每个标签都换行，`<p>x</p>` 两侧各一个，
 *    段与段之间固定两个空行。知乎那篇「排版混乱」的文章（2026-11-26，
 *    https://zhuanlan.zhihu.com/p/2109302184508772954 ）就是这么来的：
 *    175 个 `<p>`、122 个 `<br>`、0 个标题/列表/表格，正文每段后面挂两个空段。
 */
export function htmlToPlainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|blockquote|tr|section)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

type AsyncClipboard = {
  write?: (items: unknown[]) => Promise<void>
  writeText?: (s: string) => Promise<void> | void
  writeImage?: (img: unknown) => Promise<void> | void
  readText?: () => Promise<string> | string
}

/**
 * 把内容写进系统剪贴板，并**确认真的写进去了**。
 *
 * ⚠️ Electron 45 起剪贴板换成了 W3C 风格的异步 API：同步版 `writeHTML()` /
 *    `readHTML()` **已不存在**，只剩 `write(ClipboardItem[])` 与
 *    `readText(): Promise<string>`。旧代码 `cb.writeHTML?.(html)` 在 45 上拿到的是
 *    `undefined`，可选链**静默跳过**——HTML 从未进过剪贴板，随后粘进去的其实是
 *    （同样没 await 的）纯文本，甚至可能是上一条残留内容。这是「知乎发布失败 /
 *    排版混乱」的真实原因。
 *
 * @returns 剪贴板里最终可读到的纯文本（用于校验），写失败返回 null
 */
export async function writeClipboardHtml(html: string, plain: string): Promise<string | null> {
  const cb = clipboard as unknown as AsyncClipboard
  const readBack = async (): Promise<string> => {
    try {
      const v = cb.readText?.()
      const text =
        v && typeof (v as Promise<string>).then === 'function'
          ? await (v as Promise<string>)
          : (v as string)
      return String(text ?? '')
    } catch {
      return ''
    }
  }
  /**
   * 回读校验不要求逐字节相等：Windows 剪贴板会把 CRLF 归一化、可能补/砍末尾换行。
   * 只要求「去掉所有空白后一致」——足以区分「写进去了」和「还是上一条残留」，
   * 又不会因为一个尾随换行把一次成功的粘贴判成失败。
   */
  const written = async (): Promise<boolean> => {
    const back = await readBack()
    if (!back) return false
    const squash = (s: string): string => s.replace(/\s+/g, '')
    return squash(back) === squash(plain)
  }

  // 首选：带 text/html 的 ClipboardItem（编辑器才能拿到段落/表格结构）
  if (typeof cb.write === 'function') {
    try {
      await cb.write([
        new ClipboardItem({
          'text/html': new Blob([html], { type: 'text/html' }),
          'text/plain': new Blob([plain], { type: 'text/plain' }),
        }),
      ])
      if (await written()) return plain
    } catch {
      /* 退回纯文本 */
    }
  }

  // 兜底：至少把纯文本写进去，并且**等到写完**再返回
  try {
    if (typeof cb.writeText === 'function') await cb.writeText(plain)
    return (await written()) ? plain : null
  } catch {
    return null
  }
}

/** 供快速自检：当前剪贴板纯文本（已 await） */
export async function readClipboardText(): Promise<string> {
  const cb = clipboard as unknown as AsyncClipboard
  try {
    const v = cb.readText?.()
    return String(v && typeof (v as Promise<string>).then === 'function' ? await (v as Promise<string>) : (v as string) ?? '')
  } catch {
    return ''
  }
}

/**
 * 将本地图片文件写入系统剪贴板（用于富文本编辑器图文混排插图粘贴）。
 *
 * 优先使用 Electron `nativeImage.createFromPath` + `clipboard.writeImage`；
 * 若运行在 W3C 异步剪贴板环境则退回 `ClipboardItem({ 'image/png': Blob })`。
 */
export async function writeClipboardImage(filePath: string): Promise<boolean> {
  const cb = clipboard as unknown as AsyncClipboard
  if (!filePath || !fs.existsSync(filePath)) return false

  try {
    if (typeof nativeImage?.createFromPath === 'function') {
      const img = nativeImage.createFromPath(filePath)
      if (img && !img.isEmpty()) {
        if (typeof cb.writeImage === 'function') {
          await cb.writeImage(img)
          return true
        }
        if (typeof cb.write === 'function' && typeof img.toPNG === 'function') {
          const png = img.toPNG()
          if (png.length > 0) {
            await cb.write([
              new ClipboardItem({
                'image/png': new Blob([new Uint8Array(png)], { type: 'image/png' }),
              }),
            ])
            return true
          }
        }
      }
    }
  } catch {
    /* 兜底直接读文件 */
  }

  try {
    if (typeof cb.write === 'function') {
      const buf = fs.readFileSync(filePath)
      if (buf.length > 0) {
        const mime = /\.png$/i.test(filePath) ? 'image/png' : 'image/png'
        await cb.write([
          new ClipboardItem({
            [mime]: new Blob([new Uint8Array(buf)], { type: mime }),
          }),
        ])
        return true
      }
    }
  } catch {
    return false
  }
  return false
}
