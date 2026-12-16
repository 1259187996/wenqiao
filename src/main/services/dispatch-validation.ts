import { SPECS } from '../platform/specs'
import { prepareCover, prepareVideo } from '../platform/executor'
import {
  CONTENT_CARRIER_LABELS,
  type ArticlePayload,
  type ContentCarrier,
  type PlatformKey,
} from '../platform/types'
import { parseImagesJson } from './article-service'

export interface AdaptableArticle {
  title: string
  content: string
  summary?: string | null
  tags?: string | null
  coverPath?: string | null
  imagesJson?: string | null
  imagePaths?: string[] | null
  videoPath?: string | null
  format?: string | null
  targetUrl?: string | null
  targetQuery?: string | null
  form?: string | null
}

const VALID_CARRIERS = new Set<ContentCarrier>(['article', 'image_text', 'video', 'answer'])

/**
 * 推导一条内容在目标平台上的实际发布载体。
 *
 * 优先级：显式 `format` → 兼容旧版 `form` → 媒体字段（有视频→video，有多图→image_text）→ 平台默认载体。
 */
export function resolveCarrier(
  article: Pick<AdaptableArticle, 'format' | 'form' | 'videoPath' | 'imagesJson' | 'imagePaths'>,
  platform?: PlatformKey,
): ContentCarrier {
  const rawFormat = (article.format || '').trim()
  if (VALID_CARRIERS.has(rawFormat as ContentCarrier)) {
    return rawFormat as ContentCarrier
  }
  const rawForm = (article.form || '').trim()
  if (rawForm === 'article') return 'article'
  if (rawForm === 'video') return 'video'
  if (rawForm === 'image') return 'image_text'
  if ((article.videoPath || '').trim()) return 'video'
  const imgs = resolveImagePaths(article)
  if (imgs.length > 0) return 'image_text'
  if (platform && SPECS[platform]) return SPECS[platform].defaultFormat
  return 'article'
}

export function resolveImagePaths(
  article: Pick<AdaptableArticle, 'imagePaths' | 'imagesJson'>,
): string[] {
  if (Array.isArray(article.imagePaths) && article.imagePaths.length > 0) {
    return article.imagePaths.map((p) => p.trim()).filter(Boolean)
  }
  return parseImagesJson(article.imagesJson)
}

function carrierToLegacyForm(carrier: ContentCarrier): ArticlePayload['form'] {
  if (carrier === 'article') return 'article'
  if (carrier === 'video') return 'video'
  if (carrier === 'image_text') return 'image'
  return undefined
}

/** 按平台规则裁剪内容：「一次编辑，按平台派生」 */
export function adapt(
  article: AdaptableArticle,
  platform: PlatformKey,
): ArticlePayload {
  const carrier = resolveCarrier(article, platform)
  const r = SPECS[platform].rules
  let title = article.title.trim()
  if (title.length > r.titleMax) title = title.slice(0, r.titleMax)

  const tags = (article.tags || '')
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, r.tagMax)

  let summary = (article.summary || '').trim()
  if (summary.length > 120) summary = summary.slice(0, 120)

  const imagePaths = resolveImagePaths(article)

  return {
    title,
    content: article.content,
    summary: summary || undefined,
    tags,
    format: carrier,
    // 封面必须是本地绝对路径，执行器据此读文件注入平台的 file input
    coverPath: article.coverPath || (carrier === 'image_text' ? imagePaths[0] : undefined) || undefined,
    imagePaths: imagePaths.length > 0 ? imagePaths : undefined,
    // 视频同理；远程 URL 在进到这里之前已经下载成本地文件
    videoPath: article.videoPath || undefined,
    targetUrl: (article.targetUrl || '').trim() || undefined,
    targetQuery: (article.targetQuery || '').trim() || undefined,
    // 兼容旧执行分支
    form: (article.form as ArticlePayload['form']) || carrierToLegacyForm(carrier),
  }
}

/**
 * 发布前置校验：内容不满足平台规则或载体能力矩阵时**直接中止**，不要开浏览器。
 */
export function validateFor(
  article: AdaptableArticle,
  platform: PlatformKey,
): string[] {
  const spec = SPECS[platform]
  const title = (article.title || '').trim()
  const content = (article.content || '').trim()
  const carrier = resolveCarrier(article, platform)
  const r = SPECS[platform].rules
  const videoPath = (article.videoPath || '').trim()
  const coverPath = (article.coverPath || '').trim()
  const imagePaths = resolveImagePaths(article)
  const errs: string[] = []

  // 1. 视频载体 & 仅支持视频的平台校验（保持既有错误措辞兼容测试与用户预期）
  if (r.requiresVideo) {
    if (!videoPath) {
      errs.push(`${spec.name}只收视频，但文章未设置视频`)
    } else {
      const v = prepareVideo(videoPath)
      if (!v.ok) errs.push(`${spec.name}视频不可用：${v.error}`)
    }
  } else if (carrier === 'video' || videoPath) {
    if (!spec.supportedFormats.includes('video') || !spec.selectors.video?.length) {
      errs.push(`${spec.name}暂不支持视频发布，请去掉视频或换一个支持视频的平台`)
    } else if (!videoPath) {
      errs.push(`${spec.name}选择了「短视频」载体，但文章未设置视频文件`)
    } else {
      const v = prepareVideo(videoPath)
      if (!v.ok) errs.push(`视频不可用：${v.error}`)
    }
  }

  // 2. 平台 × 载体 能力矩阵硬校验
  if (carrier !== 'video' && !r.requiresVideo && !spec.supportedFormats.includes(carrier)) {
    const supportedNames = spec.supportedFormats.map((f) => CONTENT_CARRIER_LABELS[f]).join('、')
    errs.push(
      `${spec.name}暂不支持发布「${CONTENT_CARRIER_LABELS[carrier]}」载体（支持：${supportedNames}）`,
    )
  }

  // 3. 问答回答载体校验（知乎回答：无标题长度限制，但需要正文与问题来源/搜索词）
  if (carrier === 'answer') {
    if (!content) {
      errs.push(`${spec.name}回答正文不能为空`)
    }
    const targetUrl = (article.targetUrl || '').trim()
    const targetQuery = (article.targetQuery || '').trim()
    if (targetUrl) {
      if (platform === 'zhihu' && !/zhihu\.com\/question\/\d+/i.test(targetUrl)) {
        errs.push('知乎回答的目标问题链接格式不正确（需包含 zhihu.com/question/数字）')
      }
    } else if (!targetQuery && !title) {
      errs.push(`${spec.name}回答未填写问题链接时，需填写搜索关键词或标题用于自动搜索问题`)
    }
    return errs
  }

  // 4. 标题与正文规则校验
  if (title.length < r.titleMin) {
    errs.push(`标题 ${title.length} 字，${spec.name}要求至少 ${r.titleMin} 字`)
  }
  const isArticle = carrier === 'article'
  const minContent = (isArticle && r.articleContentMin) || r.contentMin
  if (minContent && content.length < minContent) {
    errs.push(`正文 ${content.length} 字，${spec.name}要求至少 ${minContent} 字`)
  }

  // 5. 必填标签校验（如 CSDN）
  const tagCount = (article.tags || '')
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean).length
  if (r.tagRequired && tagCount === 0) {
    errs.push(`${spec.name}要求至少一个文章标签，但任务未提供标签`)
  }

  // 6. 图集图文（image_text）图片组校验 vs 长文封面校验
  if (carrier === 'image_text' && !videoPath) {
    const gallery = imagePaths.length > 0 ? imagePaths : coverPath ? [coverPath] : []
    if (gallery.length === 0) {
      errs.push(`${spec.name}要求封面图或至少 1 张图集图片，但文章未设置图片`)
    } else {
      for (const imgPath of gallery.slice(0, 18)) {
        const c = prepareCover(imgPath)
        if (!c.ok) {
          errs.push(`${spec.name}图片不可用：${c.error}`)
          break
        }
      }
    }
  } else if (r.requireCover && !videoPath) {
    if (!coverPath) {
      errs.push(`${spec.name}要求封面图，但文章未设置封面`)
    } else {
      const c = prepareCover(coverPath)
      if (!c.ok) errs.push(`${spec.name}封面不可用：${c.error}`)
    }
  } else if (coverPath && carrier !== 'video') {
    const c = prepareCover(coverPath)
    if (!c.ok) errs.push(`封面不可用：${c.error}`)
  }

  return errs
}

/**
 * 软性体检：不满足也不中止，只提示。
 */
export function warnFor(
  article: { summary?: string | null; coverPath?: string | null; format?: string | null },
  platform: PlatformKey,
): string[] {
  const spec = SPECS[platform]
  const carrier = resolveCarrier(article, platform)
  const r = SPECS[platform].rules
  const out: string[] = []
  if (r.needSummary && !(article.summary || '').trim() && carrier !== 'image_text') {
    out.push(`${spec.name}建议填写摘要，未填时平台会自动截取正文开头`)
  }
  return out
}
