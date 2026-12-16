/**
 * 把本地数据翻成网页能直接用的形状。
 *
 * 网页不认识 SQLite 的列名，也不该关心 `cover_path` 是不是绝对路径，
 * 所以这里做一次显式转换——**不**把数据库行原样丢出去，
 * 免得以后加内部字段时不小心泄露到浏览器。
 */
import { and, eq, isNull, ne, or } from 'drizzle-orm'
import { getDb } from '../db'
import { distributions, type Account, type Article, type Distribution } from '../db/schema'
import { SPECS } from '../platform/specs'
import { isArticleUrl } from '../platform/article-url'
import { toRemotePlatform } from '../platform/remote-keys'
import type { ContentCarrier, PlatformKey } from '../platform/types'
import { parseImagesJson } from '../services/article-service'
import { resolveCarrier } from '../services/dispatch-validation'
import { classifyDispatchFailure, type HubErrorCode } from './errors'

export type HubLoginState = 'ready' | 'login_expired' | 'offline' | 'unknown'

/**
 * 账号状态 → 登录态。
 *
 * 映射刻意保守：只有明确的 online 才算 ready，其余一律 unknown。
 * 让网页把「不确定」当成可用，比把「可用」当成不确定危险得多。
 */
export function loginStateOf(status: string): HubLoginState {
  if (status === 'online') return 'ready'
  if (status === 'expired') return 'login_expired'
  if (status === 'offline') return 'offline'
  return 'unknown'
}

export function displayNameOf(account: Account): string {
  const platformName = SPECS[account.platform as PlatformKey]?.name ?? account.platform
  const nickname = account.nickname?.trim()
  const note = account.note?.trim()
  // 昵称要逐平台抓取，拿不到就用备注，最后退回「平台 #id」——不编造昵称。
  return nickname || note || `${platformName} #${account.id}`
}

function splitTags(raw: string | null): string[] {
  if (!raw) return []
  return raw
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean)
}

export interface HubAccount {
  id: number
  ref: string
  platform: PlatformKey
  platformName: string
  /** 网页侧的对应平台 id；网页认不出这个平台时为空 */
  remotePlatformId: string | null
  displayName: string
  nickname: string | null
  avatarUrl: string | null
  status: string
  loginState: HubLoginState
  note: string | null
  tags: string[]
  lastCheckedAt: number | null
  /**
   * 网页那一侧的账号 id。为空说明这个本地账号不是从网页建的
   * （例如开发者手动加的），网页看到空值就知道它对不上自己的任何一行。
   */
  platformAccountId: string | null
  capabilities: {
    coverUpload: boolean
    summary: boolean
    titleMaxLength?: number
    contentMinLength?: number
    requiresVideo: boolean
    supportedFormats: ContentCarrier[]
  }
}

export function toHubAccount(account: Account): HubAccount {
  const spec = SPECS[account.platform as PlatformKey]
  return {
    id: account.id,
    ref: `acct_${account.id}`,
    platform: account.platform as PlatformKey,
    platformName: spec?.name ?? account.platform,
    remotePlatformId: toRemotePlatform(account.platform),
    displayName: displayNameOf(account),
    nickname: account.nickname,
    avatarUrl: account.avatarUrl,
    status: account.status,
    loginState: loginStateOf(account.status),
    note: account.note,
    tags: splitTags(account.tags),
    lastCheckedAt: account.lastCheckedAt,
    platformAccountId: account.platformAccountId ?? null,
    capabilities: {
      // 只报「已校准」的能力：没配 selector 就是不会传封面，
      // 报成 true 会让网页把必填封面的活派给一个办不到的目标。
      coverUpload: Boolean(spec?.selectors.cover?.length),
      summary: Boolean(spec?.selectors.summary?.length),
      titleMaxLength: spec?.rules.titleMax,
      contentMinLength: spec?.rules.contentMin,
      requiresVideo: Boolean(spec?.rules.requiresVideo),
      supportedFormats: spec?.supportedFormats ?? ['article'],
    },
  }
}

export interface HubArticle {
  id: number
  title: string
  content: string
  summary: string | null
  tags: string[]
  format: ContentCarrier
  hasCover: boolean
  /** 图集图片数量（`image_text` 用） */
  imageCount: number
  /** 有没有视频。同 hasCover：只报存在性，不暴露本机绝对路径。 */
  hasVideo: boolean
  targetUrl: string | null
  targetQuery: string | null
  status: string
  createdAt: number
  updatedAt: number
}

/**
 * 正文原样返回：网页的编辑器要拿它回填。
 *
 * `coverPath` 只暴露「有没有封面」，不暴露绝对路径——
 * 那是本机文件系统信息，网页不需要也不该知道。
 */
export function toHubArticle(article: Article): HubArticle {
  return {
    id: article.id,
    title: article.title,
    content: article.content,
    summary: article.summary,
    tags: splitTags(article.tags),
    format: resolveCarrier(article),
    hasCover: Boolean(article.coverPath),
    imageCount: parseImagesJson(article.imagesJson).length,
    hasVideo: Boolean(article.videoPath),
    targetUrl: article.targetUrl ?? null,
    targetQuery: article.targetQuery ?? null,
    status: article.status,
    createdAt: article.createdAt,
    updatedAt: article.updatedAt,
  }
}

export interface HubDistribution {
  id: number
  articleId: number
  accountId: number
  platform: PlatformKey
  platformName: string
  status: string
  phase: string | null
  mode: string | null
  url: string | null
  error: string | null
  errorCode: string | null
  instruction: string | null
  submissionDisposition: string
  resultSource: string | null
  scheduledAt: number | null
  startedAt: number | null
  finishedAt: number | null
  publishedAt: number | null
  createdAt: number
  retryCount: number
  /** 网页发起时我们记下的任务 id；本地发起的为空 */
  remoteTaskId: string | null
  /**
   * 网页那一轮的提交令牌（`publication_tasks.submitted_at`）。
   *
   * 网页对账时必须「任务 id + 这一轮」都对上才敢落库：同一条任务可以重试，只比任务 id
   * 会把上一轮的结论当成这一轮的。本地发起的、以及老版本网页建的任务没有这个值，
   * 网页那边按「不认识这一轮」处理，宁可多等也不误判。
   */
  remoteAttemptId: string | null
  /** 是否需要人工去核对平台结果（本地判定不确定时才为 true） */
  needsReview: boolean
  /**
   * `url` 是不是一篇文章的公开地址。
   *
   * 百家号新稿在审核期间没有 `/s?id=` 那种公开链接，发布完只会停在
   * `/builder/rc/clue`（引导页）。把它当文章链接存回去，客户点开看到的是自己的后台，
   * 会以为发错了地方；所以这里如实标出来，让网页决定「先记已发布、链接后补」。
   */
  urlIsArticle: boolean
  /**
   * 失败的语义分类，网页据此决定「叫用户重新登录」还是「报 bug」。
   * 只有失败/待核对的记录才有值。
   */
  errorKind: HubErrorCode | null
  /**
   * 网页能不能直接让用户点「重试」而不必先核对平台。
   * 只有确定没发出去的失败才为 true——重复发一篇比少发一篇更难解释。
   */
  safeToRetry: boolean
  /**
   * 这条任务被哪一条挡住了。
   *
   * 以前网页只知道「我的任务没开始」，说不出为什么。客户端那边真实的原因是
   * 「同一个账号上还有一条任务在跑或等着人工核对」，而这句话只出现在客户端的
   * 日志里——网页上就是一块不动的「发布中」。带上 id 和平台之后，网页能直接写
   * 「前面还有任务 #91 在小红书等着核对」，人一眼知道该去哪儿点。
   */
  blockedBy: HubBlocking | null
}

export interface HubBlocking {
  id: number
  platform: PlatformKey
  platformName: string
  status: string
}

/**
 * 找出挡住这条任务的那一行。
 *
 * 口径必须和 `DispatchService.claim()` 完全一致，否则网页会说「没人挡你」而客户端
 * 拒发。两处都收窄到「同一篇文章 + 同一个账号」：同一个号发别的文章是正常操作，
 * 重启恢复出来的 needs_review 也不该继续挡人（它已经没有窗口可以确认了）。
 */
export function blockingOf(row: Distribution): HubBlocking | null {
  const blocking = getDb().select().from(distributions).where(and(
    ne(distributions.id, row.id),
    eq(distributions.articleId, row.articleId),
    eq(distributions.accountId, row.accountId),
    or(
      eq(distributions.status, 'running'),
      and(
        or(eq(distributions.status, 'awaiting_manual'), eq(distributions.status, 'needs_review')),
        or(isNull(distributions.errorCode), ne(distributions.errorCode, 'interrupted')),
      ),
    ),
  )).get()
  if (!blocking) return null
  return {
    id: blocking.id,
    platform: blocking.platform as PlatformKey,
    platformName: SPECS[blocking.platform as PlatformKey]?.name ?? blocking.platform,
    status: blocking.status,
  }
}

export function toHubDistribution(row: Distribution): HubDistribution {
  const failed = row.status === 'failed' || row.status === 'needs_review'
  const classified = failed ? classifyDispatchFailure(row) : null
  return {
    id: row.id,
    articleId: row.articleId,
    accountId: row.accountId,
    platform: row.platform as PlatformKey,
    platformName: SPECS[row.platform as PlatformKey]?.name ?? row.platform,
    status: row.status,
    phase: row.phase,
    mode: row.mode,
    url: row.url,
    error: row.error,
    errorCode: row.errorCode,
    instruction: row.instruction,
    submissionDisposition: row.submissionDisposition,
    resultSource: row.resultSource,
    scheduledAt: row.scheduledAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    publishedAt: row.publishedAt,
    createdAt: row.createdAt,
    retryCount: row.retryCount,
    remoteTaskId: row.remoteTaskId ?? null,
    remoteAttemptId: row.remoteAttemptId ?? null,
    needsReview: row.status === 'needs_review',
    urlIsArticle: isArticleUrl(row.platform, row.url),
    errorKind: classified?.errorCode ?? null,
    safeToRetry: Boolean(classified && classified.status === 'failed'),
    // 只有「还没开始」的行才可能被挡：跑起来的、以及已经结束的都不需要这句话。
    // 顺带把这条查询限制在 pending 上——快照一次要序列化两百行，不能每行都查库。
    blockedBy: row.status === 'pending' ? blockingOf(row) : null,
  }
}

export function toHubPlatform(key: PlatformKey) {
  const spec = SPECS[key]
  return {
    key,
    name: spec.name,
    /** 网页那一侧叫这个名字；认不出说明网页不支持它，不该出现在网页的选择里。 */
    remotePlatformId: toRemotePlatform(key),
    editorUrl: spec.editorUrl,
    supportedFormats: spec.supportedFormats,
    defaultFormat: spec.defaultFormat,
    rules: spec.rules,
  }
}
