/**
 * 媒体搬运：网页给的是公网 URL，平台上传要的是本地文件。
 *
 * 这三段逻辑原本埋在已删除的 `integrations/geo-tasks.ts` 里，
 * 但它们是纯的、与协议无关，所以搬过来继续用。
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

/** 正文里第一张图（Markdown 图片语法或裸 URL），用作封面兜底候选 */
export function firstImageInMarkdown(markdown: string): string | null {
  const md = /!\[[^\]]*\]\((https?:\/\/[^\s)]+\.(?:png|jpe?g|webp|gif)(?:\?[^\s)]*)?)\)/i.exec(
    markdown || '',
  )
  if (md?.[1]) return md[1]
  const bare = /(https?:\/\/[^\s"'<>)]+\.(?:png|jpe?g|webp)(?:\?[^\s"'<>)]*)?)/i.exec(markdown || '')
  return bare?.[1] ?? null
}

/**
 * 把公网图片落到临时文件。
 *
 * 上限 10MB：平台侧封面本来就限制尺寸，更大的东西只可能是下错了。
 */
export async function downloadToTemp(url: string, prefix: string): Promise<string | null> {
  try {
    if (!/^https?:\/\//i.test(url)) return null
    const res = await fetch(url, { signal: AbortSignal.timeout(30_000) })
    if (!res.ok) return null
    const buffer = Buffer.from(await res.arrayBuffer())
    if (buffer.length === 0 || buffer.length > 10 * 1024 * 1024) return null
    const type = res.headers.get('content-type') ?? ''
    const ext = type.includes('png')
      ? '.png'
      : type.includes('webp')
        ? '.webp'
        : type.includes('gif')
          ? '.gif'
          : '.jpg'
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `muyu-${prefix}-`))
    const file = path.join(dir, `image${ext}`)
    fs.writeFileSync(file, buffer)
    return file
  } catch {
    return null
  }
}

/**
 * 把公网视频落到临时文件。
 *
 * 和图片那条通道分开的原因有两个：
 *   1. 上限不同。`downloadToTemp` 卡 10MB，视频远不止这个量级；
 *   2. 落盘方式不同。图片整块读进内存没问题，视频必须流式写盘，
 *      否则一个 300MB 的片子会把主进程内存顶到 OOM。
 *
 * 返回本地绝对路径；失败返回 null，由调用方决定是拦截还是继续。
 */
const VIDEO_DOWNLOAD_MAX_BYTES = 500 * 1024 * 1024

export async function downloadVideoToTemp(url: string): Promise<string | null> {
  try {
    if (!/^https?:\/\//i.test(url)) return null
    const res = await fetch(url, { signal: AbortSignal.timeout(5 * 60_000) })
    if (!res.ok || !res.body) return null

    const declared = Number(res.headers.get('content-length') ?? 0)
    if (declared > VIDEO_DOWNLOAD_MAX_BYTES) return null

    const type = (res.headers.get('content-type') ?? '').toLowerCase()
    const fromUrl = /\.(mp4|mov|m4v)(?:\?|$)/i.exec(url)?.[1]?.toLowerCase()
    const ext = fromUrl ? `.${fromUrl}` : type.includes('quicktime') ? '.mov' : '.mp4'

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-video-'))
    const file = path.join(dir, `video${ext}`)

    // 流式写盘：任何时候内存里只有一个分块
    const handle = await fs.promises.open(file, 'w')
    let written = 0
    try {
      const reader = res.body.getReader()
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        if (!value) continue
        written += value.byteLength
        if (written > VIDEO_DOWNLOAD_MAX_BYTES) {
          await handle.close()
          fs.rmSync(dir, { recursive: true, force: true })
          return null
        }
        await handle.write(value)
      }
    } finally {
      await handle.close()
    }
    if (written === 0) {
      fs.rmSync(dir, { recursive: true, force: true })
      return null
    }
    return file
  } catch {
    return null
  }
}

function escapeHtml(value: string): string {
  return value.replace(
    /[&<>"]/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch,
  )
}

/**
 * 用标题渲染一张 800x600 文字封面。
 *
 * 平台要求封面但网页没给图时用它兜底——否则整条任务会卡在「缺封面」，
 * 而用户其实只是想把文章发出去。日志里会明确标注这是生成的封面。
 */
export async function generateTitleCover(title: string, brandName: string): Promise<string | null> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { BrowserWindow } = require('electron') as typeof import('electron')
    if (typeof BrowserWindow !== 'function') return null
    const win = new BrowserWindow({
      show: false,
      width: 800,
      height: 600,
      webPreferences: { offscreen: true },
    })
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      html,body{margin:0;width:800px;height:600px;background:#1c2840;color:#fff;
      font-family:"Microsoft YaHei","PingFang SC",sans-serif;box-sizing:border-box}
      .wrap{padding:56px 64px;height:100%;display:flex;flex-direction:column;justify-content:space-between}
      .brand{font-size:22px;opacity:.75;letter-spacing:2px}
      h1{font-size:46px;line-height:1.35;margin:0;font-weight:700}
      .line{width:96px;height:6px;background:#3a6ed2;border-radius:3px}
    </style></head><body><div class="wrap">
      <div class="line"></div>
      <h1>${escapeHtml(title).slice(0, 60)}</h1>
      <div class="brand">${escapeHtml(brandName || '文桥')}</div>
    </div></body></html>`
    await win.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`)
    await new Promise((resolve) => setTimeout(resolve, 400))
    const image = await win.webContents.capturePage()
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-gcover-'))
    const file = path.join(dir, 'cover.png')
    fs.writeFileSync(file, image.toPNG())
    win.destroy()
    return file
  } catch {
    return null
  }
}

/**
 * 平台标签：优先用网页给的；平台必填但没给时用品牌名兜底。
 * CSDN 没有标签会直接拒绝发布，兜底比失败更可取——这是唯一会「造」内容的地方。
 * 品牌名也没有就留空：这里不认识任何具体行业，不该替用户编一个领域词。
 */
export function resolveTags(
  tags: string[] | undefined,
  brandName: string | undefined,
  tagRequired: boolean | undefined,
  tagMax: number | undefined,
): string[] {
  const provided = (tags ?? []).map((tag) => tag.trim()).filter(Boolean)
  const chosen =
    provided.length > 0 || !tagRequired
      ? provided
      : [brandName?.trim() ?? ''].filter(Boolean)
  const unique = [...new Set(chosen)]
  return tagMax && tagMax > 0 ? unique.slice(0, tagMax) : unique
}
