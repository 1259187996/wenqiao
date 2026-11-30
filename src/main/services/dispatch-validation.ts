import { SPECS } from '../platform/specs'
import { prepareCover, prepareVideo } from '../platform/executor'
import type { PlatformKey, ArticlePayload } from '../platform/types'

/** 按平台规则裁剪内容：「一次编辑，按平台派生」 */
export function adapt(
  article: {
    title: string
    content: string
    summary?: string | null
    tags?: string | null
    coverPath?: string | null
    videoPath?: string | null
    form?: string | null
  },
  platform: PlatformKey,
): ArticlePayload {
  const spec = SPECS[platform]
  const r = spec.rules
  let title = article.title.trim()
  if (title.length > r.titleMax) title = title.slice(0, r.titleMax)

  const tags = (article.tags || '')
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, r.tagMax)

  let summary = (article.summary || '').trim()
  if (summary.length > 120) summary = summary.slice(0, 120)

  return {
    title,
    content: article.content,
    summary: summary || undefined,
    tags,
    // 封面必须是本地绝对路径，执行器据此读文件注入平台的 file input
    coverPath: article.coverPath || undefined,
    // 视频同理；远程 URL 在进到这里之前已经下载成本地文件
    videoPath: article.videoPath || undefined,
    // 发布形态；空值让执行器按资产推导（有视频→视频，否则图文）
    form: (article.form as ArticlePayload['form']) || undefined,
  }
}

/**
 * 发布前置校验：内容不满足平台规则时**直接中止**，不要开浏览器。
 *
 * 平台对不合规内容的处理是「静默存草稿」——不报错、不发文章，
 * 于是表现为「执行成功/执行失败但说不清原因」。与其事后猜，不如发之前就拦住。
 *
 * 封面必填的平台（百家号 / 公众号）缺封面、封面文件不可用，同样在这里拦下：
 * 没有封面的发布一定会被平台打回，白开一次浏览器还留下一份草稿。
 */
export function validateFor(
  article: {
    title: string
    content: string
    coverPath?: string | null
    videoPath?: string | null
    tags?: string | null
    form?: string | null
  },
  platform: PlatformKey,
): string[] {
  const spec = SPECS[platform]
  const r = spec.rules
  const title = (article.title || '').trim()
  const content = (article.content || '').trim()
  const errs: string[] = []

  /**
   * 视频平台（抖音、视频号）没有视频就是发不出去。
   *
   * 以前 `requiresVideo` 只是个没人读的标记，于是「只收视频」的平台
   * 会照常开浏览器、填完正文，最后卡在发布按钮上——白跑一趟还留下草稿。
   * 现在在开浏览器之前就拦住。
   */
  const videoPath = (article.videoPath || '').trim()
  if (r.requiresVideo) {
    if (!videoPath) {
      errs.push(`${spec.name}只收视频，但文章未设置视频`)
    } else {
      const v = prepareVideo(videoPath)
      if (!v.ok) errs.push(`${spec.name}视频不可用：${v.error}`)
    }
  } else if (videoPath) {
    // 非视频必填的平台给了视频：只在平台确实支持视频时才放行
    if (!spec.selectors.video?.length) {
      errs.push(`${spec.name}暂不支持视频发布，请去掉视频或换一个支持视频的平台`)
    } else {
      const v = prepareVideo(videoPath)
      if (!v.ok) errs.push(`视频不可用：${v.error}`)
    }
  }

  if (title.length < r.titleMin) {
    errs.push(`标题 ${title.length} 字，${spec.name}要求至少 ${r.titleMin} 字`)
  }
  /**
   * 长文有独立的正文下限（抖音文章要求超过 100 字，图文/视频没有）。
   * 选哪个下限取决于这次要发的形态，而不是平台本身。
   */
  const isArticle = article.form === 'article'
  const minContent = (isArticle && r.articleContentMin) || r.contentMin
  if (minContent && content.length < minContent) {
    errs.push(`正文 ${content.length} 字，${spec.name}要求至少 ${minContent} 字`)
  }

  // 标签必填的平台（CSDN）不填会被平台拒绝，和缺封面一样在开浏览器前拦住
  const tagCount = (article.tags || "")
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean).length
  if (r.tagRequired && tagCount === 0) {
    errs.push(`${spec.name}要求至少一个文章标签，但任务未提供标签`)
  }

  const coverPath = (article.coverPath || '').trim()
  /**
   * 发视频时不要求图片封面。
   *
   * `requireCover` 是为图文设的：没有封面图平台会拒收。但发视频的平台上，
   * 封面是「从视频里截一帧」或「用默认首帧」，本来就不该额外提供图片——
   * 小红书实测会提示「默认截取第一帧作为封面」。硬要图片封面会让视频任务
   * 在预检阶段就被拦下，功能等于不可用。
   */
  if (r.requireCover && !videoPath) {
    if (!coverPath) {
      errs.push(`${spec.name}要求封面图，但文章未设置封面`)
    } else {
      const c = prepareCover(coverPath)
      if (!c.ok) errs.push(`${spec.name}封面不可用：${c.error}`)
    }
  } else if (coverPath) {
    // 非必填平台给了封面：这里只做可用性提示，不强拦（缺了也能发）
    const c = prepareCover(coverPath)
    if (!c.ok) errs.push(`封面不可用：${c.error}`)
  }

  return errs
}

/**
 * 软性体检：不满足也不中止，只提示。
 *
 * needSummary 的平台（公众号）其实是「选填，不填自动截取正文开头」，
 * 当作硬性失败会误杀正常发布，所以只作为警告回传给 UI / 日志。
 */
export function warnFor(
  article: { summary?: string | null; coverPath?: string | null },
  platform: PlatformKey,
): string[] {
  const spec = SPECS[platform]
  const out: string[] = []
  if (spec.rules.needSummary && !(article.summary || '').trim()) {
    out.push(`${spec.name}建议填写摘要，未填时平台会自动截取正文开头`)
  }
  return out
}

