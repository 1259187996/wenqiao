/**
 * 网页命令的分发中心。
 *
 * 网页只发「意图」，不碰本地实现：它不知道有没有窗口、要开几个、失败几次。
 * 每个命令都返回**结构化结果**，异常一律转成 `{ ok:false, code, message }`，
 * 不把 stack 丢给浏览器。
 */
import { eq } from 'drizzle-orm'
import { getDb } from '../db'
import { accounts, articles } from '../db/schema'
import { accountService } from '../services/account-service'
import { articleService, serializeImagesJson } from '../services/article-service'
import { dispatchService } from '../services/dispatch-service'
import { resolveCarrier, validateFor } from '../services/dispatch-validation'
import { checkAllAndSync, getLoginWatchState } from '../services/login-watch'
import { PLATFORM_KEYS, SPECS } from '../platform/specs'
import { searchZhihuQuestionsWithAccount } from '../platform/zhihu-answer'
import { topicKeywords } from '../platform/topic-keywords'
import { fromRemotePlatform } from '../platform/remote-keys'
import type { ContentCarrier, PlatformKey } from '../platform/types'
import { logger } from '../utils/logger'
import { emit } from './events'
import {
  downloadImagesToTemp,
  downloadToTemp,
  downloadVideoToTemp,
  generateTitleCover,
  localizeInlineImages,
} from './media'
import { displayNameOf, toHubAccount, toHubArticle, toHubDistribution, toHubPlatform } from './serialize'

export interface CommandResult {
  ok: boolean
  code?: string
  message?: string
  data?: unknown
}

type Payload = Record<string, unknown>

function fail(code: string, message: string): CommandResult {
  return { ok: false, code, message }
}

function asInt(value: unknown, field: string): number {
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isInteger(num) || num <= 0) throw new Error(`${field} 必须是正整数`)
  return num
}

function asString(value: unknown, field: string, { max = 20_000, optional = false } = {}): string | null {
  if (value === undefined || value === null || value === '') {
    if (optional) return null
    throw new Error(`缺少 ${field}`)
  }
  if (typeof value !== 'string') throw new Error(`${field} 必须是字符串`)
  if (value.length > max) throw new Error(`${field} 过长（上限 ${max} 字符）`)
  return value
}

/** 逗号/空格分隔的标签串里有几个真标签（空串、纯空白不算）。 */
function countTags(tags: string | null | undefined): number {
  return (tags ?? '')
    .split(/[,，\s]+/)
    .map((t) => t.trim())
    .filter(Boolean).length
}

function asPlatform(value: unknown): PlatformKey {
  if (typeof value !== 'string') throw new Error(`不支持的平台：${String(value)}`)
  // 网页发的是它自己那套 id（`wechat_mp`、`toutiao`），本机叫 `gongzhonghao`、
  // `toutiaohao`。两种都收：网页不该为了调一条命令去背本机的叫法。
  const local = fromRemotePlatform(value)
  const key = local ?? value
  if (!PLATFORM_KEYS.includes(key as PlatformKey)) {
    throw new Error(`不支持的平台：${value}`)
  }
  return key as PlatformKey
}

/** 网页这一侧能看到的完整快照。重连后网页靠它补齐断线期间的变化。 */
export function snapshot(): CommandResult {
  const articleRows = articleService.list()
  const accountRows = accountService.list()
  const distributionRows = dispatchService.list()
  return {
    ok: true,
    data: {
      accounts: accountRows.map(toHubAccount),
      articles: articleRows.map(toHubArticle),
      distributions: distributionRows.slice(0, 200).map(toHubDistribution),
      platforms: PLATFORM_KEYS.map(toHubPlatform),
      loginWatch: getLoginWatchState(),
      serverTime: Date.now(),
    },
  }
}

// ---------- 账号 ----------

function accountAdd(payload: Payload): CommandResult {
  const platform = asPlatform(payload.platform)
  const note = asString(payload.note, 'note', { optional: true, max: 200 })
  const tags = typeof payload.tags === 'string' ? payload.tags.slice(0, 500) : null
  const platformAccountId = asString(payload.platformAccountId, 'platformAccountId', {
    optional: true,
    max: 64,
  })

  /**
   * 已经有这一行就不再新建。
   *
   * 网页那一行的「去登录 / 重新登录」走的也是这条命令——它只知道 uuid，不知道本机
   * 账号 id。每次都新建的话，同一个百家号会在本机堆出好几个空壳，而真正拿着登录
   * 态的那一条反而被晾在一边。
   */
  const byPlatformId = platformAccountId
    ? accountService.list().find((a) => a.platformAccountId === platformAccountId)
    : undefined

  /**
   * 没带 uuid 时的第二道去重。
   *
   * 网页侧偶尔会把 `platformAccountId` 传成空（或旧版本客户端根本不收这个字段），
   * 那时按 uuid 找不到任何行，原来会老老实实新建一条——同一个公众号于是在本机
   * 出现两行、两套 partition，用户看到的就是「同一个账号能登录两遍」。
   *
   * 这里只复用「同平台 + 还没确认登录」的那条：已经在线的是另一个已登录身份，
   * 不该被顶掉；确实是第二个号时，它的状态仍是 offline，也不会被误并。
   */
  const reusableWithoutId =
    !platformAccountId
      ? accountService
          .list()
          .find((a) => a.platform === platform && a.status !== 'online')
      : undefined

  /**
   * ⚠️ 这里**不做**「按平台认领旧绑定」。
   *
   * 曾经尝试过：网页删行重建会下发新 uuid，本地那条拿着旧 uuid 的记录成了孤儿，
   * 于是按「同平台唯一一条旧绑定」自动重绑。实测发现它会把**另一个正在用的号
   * 抢走**——客户端手里只有 uuid，无法知道哪个 uuid 在服务端已经被删掉，
   * 所以任何自动认领都是在猜。
   *
   * 正确的处理是让人看得见：orphanAccounts 把「本地有、网页没有」的号暴露给
   * 网页，由用户在客户端里删掉，再重新添加一次。
   */
  const existing = byPlatformId ?? reusableWithoutId

  if (!platformAccountId && reusableWithoutId) {
    logger.warn('hub', `account.add 未带 platformAccountId，复用本机未登录的 ${reusableWithoutId.platform} 账号 ${reusableWithoutId.id}`)
  }

  const account = existing ?? accountService.create(platform, note, tags)

  if (existing) {
    // 平台是不可改的：它决定了用哪个 partition、哪份选择器。网页若把同一行改成
    // 另一个平台，那是新建一条，不是改这一条——这里只同步备注，其余照旧。
    if (existing.platform !== platform) {
      logger.warn('hub', `账号 ${existing.id} 的平台与网页不一致，保持本地 ${existing.platform}`, platform)
    }
    if (note !== undefined && existing.note !== note) {
      accountService.update(existing.id, { note })
    }
  }

  /**
   * 网页那边的账号 id 记在本地行上。
   *
   * 网页先建 `platform_accounts` 那一行再把 uuid 递下来，所以登录窗必须在
   * 拿到 uuid 之后才开——否则用户扫完码，这条本地记录还指不到网页的任何一行。
   */
  if (platformAccountId && existing?.platformAccountId !== platformAccountId) {
    /**
     * 换绑时把登录态打回 offline。
     *
     * 旧 uuid 对应的那次登录属于**网页上已经被删掉的那一行**；新行是空的，
     * 用户在网页上看到它的昵称、头像也该是空的。留着 online 会让人以为直接
     * 能发，实际点发布才失败。
     *
     * 昵称/头像一并清掉：它们是旧身份的，挂在新行上就是错的。
     */
    const rebinding = Boolean(existing && existing.platformAccountId)
    accountService.update(account.id, {
      platformAccountId,
      ...(rebinding ? { status: 'offline' as const, nickname: null, avatarUrl: null, lastCheckedAt: null } : {}),
    })
  }

  // 建号后立刻弹登录窗：网页点「添加账号」→ 用户扫码，是用户要的第一条链路
  try {
    accountService.openLogin(account.id)
  } catch (e) {
    logger.warn('hub', `打开登录窗失败 account=${account.id}`, e instanceof Error ? e.message : String(e))
  }
  const fresh = accountService.get(account.id) ?? account
  emit({ type: 'accounts.changed', data: { reason: existing ? 'status' : 'added', account: toHubAccount(fresh) } })
  return {
    ok: true,
    data: {
      account: toHubAccount(fresh),
      // 网页据此提示「去客户端完成扫码」
      awaitingLogin: true,
      existing: Boolean(existing),
      loginHint: `已在客户端打开${SPECS[platform].name}登录窗，完成扫码后状态会自动同步回网页`,
    },
  }
}

async function accountCheck(payload: Payload): Promise<CommandResult> {
  const id = asInt(payload.accountId, 'accountId')
  const before = accountService.get(id)
  if (!before) return fail('not_found', `账号 ${id} 不存在`)
  const result = await accountService.checkStatus(id)
  const after = result.account ?? accountService.get(id)
  if (after && after.status !== before.status) {
    emit({ type: 'accounts.changed', data: { reason: 'status', account: toHubAccount(after) } })
  }
  return {
    ok: result.ok,
    code: result.ok ? undefined : 'not_online',
    message: result.message,
    data: { status: result.status, account: after ? toHubAccount(after) : null, url: result.url },
  }
}

function accountOpenLogin(payload: Payload): CommandResult {
  const id = asInt(payload.accountId, 'accountId')
  const result = accountService.openLogin(id)
  if (!result.ok) return fail('open_failed', result.message ?? '打开登录窗失败')
  const account = accountService.get(id)
  return { ok: true, data: { account: account ? toHubAccount(account) : null } }
}

function accountRemove(payload: Payload): CommandResult {
  /**
   * 网页删账号时只知道它自己的 uuid，不知道本机 id。
   *
   * 两种入参都收：带 `platformAccountId` 就从本地行里反查。以前只收 `accountId`，
   * 网页无从得知那个数字，于是「在网站上删掉账号」在本机什么都不发生——登录巡检
   * 还会每十分钟为一个已经不存在的行去打接口。
   */
  const remoteId = asString(payload.platformAccountId, 'platformAccountId', { optional: true, max: 64 })
  const account = remoteId
    ? accountService.list().find((a) => a.platformAccountId === remoteId)
    : accountService.get(asInt(payload.accountId, 'accountId'))
  if (!account) {
    // 已经没了也算成功：网页重复点删除不该报错，本机本来就没有这一行。
    return { ok: true, data: { removed: false } }
  }
  accountService.remove(account.id)
  emit({ type: 'accounts.changed', data: { reason: 'removed', accountId: account.id } })
  return { ok: true, data: { accountId: account.id, removed: true } }
}

function accountsCheckAll(payload: Payload): Promise<CommandResult> {
  const reason = typeof payload.reason === 'string' ? payload.reason.slice(0, 40) : '网页请求'
  return checkAllAndSync(reason).then((result) => ({
    ok: true,
    data: { ...result, accounts: accountService.list().map(toHubAccount) },
  }))
}

// ---------- 文章 ----------

async function articleSave(payload: Payload): Promise<CommandResult> {
  const title = asString(payload.title, 'title', { max: 300 })!
  const content = typeof payload.content === 'string' ? payload.content : ''
  const summary = asString(payload.summary, 'summary', { optional: true, max: 2000 })
  const tags = asString(payload.tags, 'tags', { optional: true, max: 500 })
  const coverUrl = asString(payload.coverUrl, 'coverUrl', { optional: true, max: 2000 })

  const id = payload.articleId === undefined || payload.articleId === null ? null : asInt(payload.articleId, 'articleId')

  /**
   * 封面：网页给的永远是公网 URL，平台上传要的是本地文件。
   *
   * 下载失败不能连累保存——文章正文才是用户真正在写的东西，
   * 封面缺了最多是发布时被体检拦下，用户还能回来补。
   */
  let coverPath: string | undefined
  let coverError: string | undefined
  if (coverUrl) {
    const file = await downloadToTemp(coverUrl, 'cover')
    if (file) coverPath = file
    else coverError = '封面图下载失败，请改用本地图片或在客户端重选'
  }

  const body = { title, content, summary, tags, ...(coverPath ? { coverPath } : {}) }
  const article = id
    ? articleService.update(id, body)
    : articleService.create({ ...body, status: 'draft' })
  if (!article) return fail('not_found', `文章 ${id} 不存在`)
  emit({ type: 'articles.changed', data: { reason: id ? 'updated' : 'created', article: toHubArticle(article) } })
  return { ok: true, data: { article: toHubArticle(article), coverError } }
}

function articleRemove(payload: Payload): CommandResult {
  const id = asInt(payload.articleId, 'articleId')
  const ok = articleService.remove(id)
  if (!ok) return fail('not_found', `文章 ${id} 不存在`)
  emit({ type: 'articles.changed', data: { reason: 'removed', articleId: id } })
  return { ok: true, data: { articleId: id } }
}

// ---------- 发布 ----------

async function publishStart(payload: Payload): Promise<CommandResult> {
  const articleId = asInt(payload.articleId, 'articleId')
  const rawIds = payload.accountIds
  if (!Array.isArray(rawIds) || rawIds.length === 0) return fail('bad_request', '至少选择一个账号')
  const accountIds = rawIds.map((v, i) => asInt(v, `accountIds[${i}]`))
  const scheduledAt =
    payload.scheduledAt === undefined || payload.scheduledAt === null
      ? undefined
      : asInt(payload.scheduledAt, 'scheduledAt')

  if (!articleService.get(articleId)) return fail('not_found', `文章 ${articleId} 不存在`)

  const created = dispatchService.create(articleId, accountIds, scheduledAt)
  if (created.length === 0) return fail('bad_request', '没有可用的账号')
  emit({ type: 'dispatch.changed', data: { reason: 'created', distributions: created.map(toHubDistribution) } })

  // 到点执行交给本地调度器（runDue 每 60 秒扫一次），这里只在「立即发」时推进一条
  if (scheduledAt === undefined) {
    const first = created[0]
    void dispatchService
      .runOne(first.id)
      .then((row) => {
        if (row) emit({ type: 'dispatch.changed', data: { reason: 'finished', distribution: toHubDistribution(row) } })
      })
      .catch((e: unknown) => {
        logger.warn('hub', `立即执行首次发布失败 #${first.id}`, e instanceof Error ? e.message : String(e))
        emit({ type: 'dispatch.changed', data: { reason: 'failed', distribution: toHubDistribution(dispatchService.get(first.id)!) } })
      })
  }

  return { ok: true, data: { distributions: created.map(toHubDistribution) } }
}

/**
 * 停止一条发布。
 *
 * 网页那边只有自己那条任务的 id（`remoteTaskId`），不知道本机的自增 id，所以这里
 * 优先按 `taskId` 找——找同一条任务里最新的一轮分发，只接受还在途的那些状态。
 * 仍然保留按 `distributionId` 取消，本机界面和排查脚本用的是那个。
 */
function publishCancel(payload: Payload): CommandResult {
  const remoteTaskId =
    typeof payload.taskId === 'string' && payload.taskId.trim() ? payload.taskId.trim() : null
  let id: number
  if (remoteTaskId) {
    const row = dispatchService
      .list()
      .find(
        (d) =>
          d.remoteTaskId === remoteTaskId &&
          ['pending', 'running', 'awaiting_manual', 'needs_review'].includes(d.status),
      )
    if (!row) return fail('not_found', '这条任务在客户端里已经结束了，不需要再取消。')
    id = row.id
  } else {
    id = asInt(payload.distributionId, 'distributionId')
  }
  try {
    const row = dispatchService.cancel(id)
    emit({ type: 'dispatch.changed', data: { reason: 'canceled', distribution: toHubDistribution(row) } })
    return { ok: true, data: { distribution: toHubDistribution(row) } }
  } catch (e) {
    return fail('cancel_failed', e instanceof Error ? e.message : String(e))
  }
}

/**
 * 网页已经把内容写好、把任务建好了，客户端只负责「发出去」。
 *
 * 和 `publish.start` 的区别：那条命令的正文来自本机文章库，这条的正文由网页
 * 随命令带过来，本地文章按 `assetId` upsert 一份副本——客户端要拿它填编辑器、
 * 传封面、算字数，所以必须有本地副本，但不能每次发布都新建一篇。
 *
 * 目标是网页的 `platformAccountId`（uuid），不是本地账号 id：网页说「发到哪一行」，
 * 客户端自己去认哪个本地登录会话是那一行。
 */
async function publishDispatch(payload: Payload): Promise<CommandResult> {
  const remoteTaskId = asString(payload.taskId, 'taskId', { max: 64 })!
  /**
   * 网页那一轮的提交令牌。网页拿它区分「这一轮」和「上一次重试」，对不上就不认回执，
   * 所以这里必须原样存下来、原样带回，不能自己生成。
   */
  const remoteAttemptId = asString(payload.attemptId, 'attemptId', { optional: true, max: 100 })
  const assetId = asString(payload.assetId, 'assetId', { max: 64 })!
  const platformAccountId = asString(payload.platformAccountId, 'platformAccountId', { max: 64 })!
  const title = asString(payload.title, 'title', { max: 300 })!
  const content = typeof payload.content === 'string' ? payload.content : ''
  const summary = asString(payload.summary, 'summary', { optional: true, max: 2000 })
  const tags = asString(payload.tags, 'tags', { optional: true, max: 500 })
  const coverUrl = asString(payload.coverUrl, 'coverUrl', { optional: true, max: 2000 })
  /** 视频公网地址：下载成本地文件后再交给执行器，不把二进制塞进 JSON。 */
  const videoUrl = asString(payload.videoUrl, 'videoUrl', { optional: true, max: 2000 })
  const rawFormat = asString(payload.format, 'format', { optional: true, max: 32 })
  const targetUrl = asString(payload.targetUrl, 'targetUrl', { optional: true, max: 4000 })
  const targetQuery = asString(payload.targetQuery, 'targetQuery', { optional: true, max: 200 })
  const rawImageUrls = Array.isArray(payload.imageUrls)
    ? payload.imageUrls.filter((u): u is string => typeof u === 'string' && u.trim().length > 0)
    : []
  const rawInlineImages = Array.isArray(payload.inlineImages)
    ? (payload.inlineImages as Array<{ ref: string; url: string; alt?: string }>)
    : []
  const scheduledAt =
    payload.scheduledAt === undefined || payload.scheduledAt === null
      ? undefined
      : asInt(payload.scheduledAt, 'scheduledAt')

  const account = accountService.list().find((a) => a.platformAccountId === platformAccountId)
  if (!account) {
    return fail(
      'account_not_linked',
      '这个账号还没在客户端登录过。先点「添加账号」完成一次扫码，再重新发布。',
    )
  }

  const platformKey = account.platform as PlatformKey
  const spec = SPECS[platformKey]
  const carrier: ContentCarrier = resolveCarrier(
    {
      format: rawFormat,
      form: typeof payload.form === 'string' ? payload.form : null,
      videoPath: videoUrl ? 'pending' : null,
      imagePaths: rawImageUrls.length > 0 ? rawImageUrls : null,
    },
    platformKey,
  )

  let effectiveTags = tags
  if (spec.rules.tagRequired && countTags(tags) === 0) {
    const derived = topicKeywords({ title, tags })
    if (derived.length > 0) {
      effectiveTags = derived.join(',')
      logger.info('hub', `网页没带标签，按标题补成「${effectiveTags}」（${spec.name} 要求至少一个）`)
    }
  }

  // 下载图集图片（image_text）
  const imagePaths = await downloadImagesToTemp(rawImageUrls)

  // 本地化正文内嵌图片（图文混排）
  const localized = await localizeInlineImages(content, rawInlineImages)

  let coverPath: string | undefined
  if (coverUrl) {
    const file = await downloadToTemp(coverUrl, 'cover')
    if (file) coverPath = file
  }
  if (!coverPath && imagePaths.length > 0) {
    coverPath = imagePaths[0]
  }
  // 网页没给封面、或给了但下载失败时自己画一张：百家号这类平台把封面列为必填，
  // 缺了就整篇发不出去，而"没有封面"通常只是客户忘了传，不该让发布卡在这里。
  if (!coverPath && carrier !== 'video' && carrier !== 'answer') {
    coverPath = (await generateTitleCover(title, '文桥')) ?? undefined
  }

  /**
   * 视频不能像封面那样兜底。
   */
  let videoPath: string | undefined
  if (videoUrl) {
    const file = await downloadVideoToTemp(videoUrl)
    if (!file) {
      return fail(
        'video_download_failed',
        '视频下载失败，本次没有发布。请确认视频地址可以公开访问，或换成本地文件后重试。',
      )
    }
    videoPath = file
  }

  const imagesJson = serializeImagesJson(imagePaths)
  const body = {
    title,
    content: localized.content,
    summary,
    tags: effectiveTags,
    format: carrier,
    imagesJson,
    targetUrl,
    targetQuery,
    ...(coverPath ? { coverPath } : {}),
    ...(videoPath ? { videoPath } : {}),
  }

  const prepared = {
    title,
    content: localized.content,
    summary,
    tags: effectiveTags,
    format: carrier,
    coverPath,
    imagesJson,
    imagePaths,
    videoPath,
    targetUrl,
    targetQuery,
  }
  const problems = validateFor({ ...prepared, form: payload.form as string | undefined }, platformKey)
    .filter((msg) => !(spec.semiAutoPublish && msg.includes('封面')))
  if (problems.length > 0) {
    return fail('bad_request', `${spec.name}：${problems.join('；')}`)
  }

  const existing = articleService.getByRemoteId(assetId)
  const article = existing
    ? articleService.update(existing.id, body)
    : articleService.create({ ...body, status: 'draft', remoteArticleId: assetId })
  if (!article) return fail('not_found', `文章 ${assetId} 同步失败`)

  const created = dispatchService.create(article.id, [account.id], scheduledAt, remoteTaskId, {
    remoteAttemptId: remoteAttemptId ?? undefined,
  })
  if (created.length === 0) return fail('bad_request', '这条发布没建成')
  const distribution = created[0]
  emit({ type: 'dispatch.changed', data: { reason: 'created', distribution: toHubDistribution(distribution) } })

  /**
   * 立即发，但要立刻回话。
   *
   * 一次发布要开浏览器、填正文、传封面、等平台响应，一分钟是常态，最长三分钟。以前这里
   * `await runOne` 等整篇发完才回 HTTP，网页那边就成了一直转圈的按钮——用户看到的就是
   * 「点了发布没反应」。现在默认先回话，执行在后台跑，结果通过 `dispatch.changed` 推给
   * 网页、网页那边还有对账兜底。
   *
   * 兼容性：`waitForCompletion: true` 仍然同步等（脚本、MCP、排查用），默认 false。
   * 定时任务（`scheduledAt` 有值）本来就交给本地调度器，不在这里执行。
   */
  const waitForCompletion = payload.waitForCompletion === true
  let final = distribution
  if (scheduledAt === undefined) {
    if (waitForCompletion) {
      try {
        const row = await dispatchService.runOne(distribution.id)
        if (row) {
          final = row
          emit({ type: 'dispatch.changed', data: { reason: 'finished', distribution: toHubDistribution(row) } })
        }
      } catch (e: unknown) {
        logger.warn('hub', `网页发布执行失败 #${distribution.id}`, e instanceof Error ? e.message : String(e))
        final = dispatchService.get(distribution.id) ?? distribution
        emit({ type: 'dispatch.changed', data: { reason: 'failed', distribution: toHubDistribution(final) } })
      }
    } else {
      // 后台执行，不占这次的响应。失败也要落一条事件，否则网页只能等对账轮询才发现。
      void dispatchService
        .runOne(distribution.id)
        .then((row) => {
          if (row) emit({ type: 'dispatch.changed', data: { reason: 'finished', distribution: toHubDistribution(row) } })
        })
        .catch((e: unknown) => {
          const message = e instanceof Error ? e.message : String(e)
          logger.warn('hub', `网页发布执行失败 #${distribution.id}`, message)
          const row = dispatchService.get(distribution.id)
          if (!row) return
          /**
           * 被前面那条挡住时，真实状态是 `pending`——它根本没开始。
           *
           * 以前这里一律发 `failed`，网页收到一条「失败」，回头去快照里却找不到任何失败
           * 的行（还是 pending），于是界面永远停在「发布中」。现在按状态分流：还在排队就
           * 报 `queued` 并带上挡路的那一条，网页能直接写「前面还有任务 #91 在小红书等着
           * 核对」；真的跑过又失败了才报 `failed`。
           */
          const queued = row.status === 'pending'
          emit({
            type: 'dispatch.changed',
            data: { reason: queued ? 'queued' : 'failed', distribution: toHubDistribution(row) },
          })
        })
    }
  }

  return {
    ok: true,
    data: {
      article: toHubArticle(article),
      distribution: toHubDistribution(final),
      coverError: coverUrl && !coverPath ? '封面图下载失败，本次发布可能被平台拦下' : undefined,
    },
  }
}

/**
 * 网页上直接确认「这条到底发出去没有」。
 *
 * 以前这一步只能在客户端窗口里点：网页只看得到「待人工核对」，人得切到客户端、找到那条
 * 记录、点开人工窗口，再回来刷网页。真正的判断依据（平台上的那篇文章）就在浏览器里，
 * 让人在两处之间来回跳并不会让判断更准，只是更烦。
 *
 * 安全性靠 `attemptId`：网页必须回传它拿到的那一轮令牌，客户端只接受当前这一轮，过期
 * 或别轮的确认一律拒绝——否则一次迟到的确认会把上一轮的结果写到这一轮上。
 */
function publishConfirm(payload: Payload): CommandResult {
  const remoteTaskId = asString(payload.taskId, 'taskId', { max: 64 })!
  const attemptId = asString(payload.attemptId, 'attemptId', { max: 100 })!
  const raw = asString(payload.outcome, 'outcome', { max: 20 })!
  if (raw !== 'success' && raw !== 'failed' && raw !== 'canceled') {
    return fail('bad_request', '结果只能是 success / failed / canceled')
  }
  const url = asString(payload.url, 'url', { optional: true, max: 4096 })
  const row = dispatchService.list().find((d) => d.remoteTaskId === remoteTaskId)
  if (!row) return fail('not_found', '客户端里没有这条任务，可能已经清理过。')
  if (row.attemptId !== attemptId) {
    return fail('stale_attempt', '这条任务的轮次已经变了，请刷新页面后再确认。')
  }
  try {
    const confirmed = dispatchService.confirmManual(row.id, {
      attemptId,
      outcome: raw,
      ...(url ? { url } : {}),
      ...(raw === 'success' ? { publishedAt: Date.now() } : {}),
    })
    emit({ type: 'dispatch.changed', data: { reason: 'finished', distribution: toHubDistribution(confirmed) } })
    return { ok: true, data: { distribution: toHubDistribution(confirmed) } }
  } catch (e) {
    return fail('confirm_failed', e instanceof Error ? e.message : String(e))
  }
}

function publishRetry(payload: Payload): CommandResult {
  const id = asInt(payload.distributionId, 'distributionId')
  try {
    const row = dispatchService.retry(id, {
      duplicateRiskAcknowledged: payload.duplicateRiskAcknowledged === true,
    })
    emit({ type: 'dispatch.changed', data: { reason: 'retried', distribution: toHubDistribution(row) } })
    return { ok: true, data: { distribution: toHubDistribution(row) } }
  } catch (e) {
    return fail('retry_failed', e instanceof Error ? e.message : String(e))
  }
}

/**
 * 「催一下」：立刻扫一遍队列，而不是等下一轮 60 秒。
 *
 * 网页上排着的任务之所以让人以为卡死了，一半原因是解锁之后还要再等近一分钟。
 * 这个命令不改变任何判定，只是把「马上看看有没有该跑的」这个动作暴露给网页——
 * 用户点一下，真能跑的就立刻跑起来，跑不了的也会把挡路的那一条带回去。
 */
async function queueNudge(payload: Payload): Promise<CommandResult> {
  const taskId = asString(payload.taskId, 'taskId', { optional: true, max: 64 })
  const executed = await dispatchService.runDue()
  const rows = dispatchService.list()
  /**
   * 回话里带上「这条任务现在被谁挡着」。
   *
   * 网页拿不到就只会显示「已催，正在处理」，用户还是不知道卡在哪儿。按 taskId 找到本机
   * 那一行再查一次挡路的记录，网页就能直接写「前面还有任务 #91 在小红书等着核对」。
   */
  const mine = taskId ? rows.find((d) => d.remoteTaskId === taskId) : undefined
  return {
    ok: true,
    data: {
      executed,
      distribution: mine ? toHubDistribution(mine) : null,
    },
  }
}

async function zhihuSearchQuestions(payload: Payload): Promise<CommandResult> {
  const query = asString(payload.query, 'query', { max: 200 })!
  const limit =
    payload.limit === undefined || payload.limit === null ? 10 : Math.min(20, Math.max(1, asInt(payload.limit, 'limit')))
  const res = await searchZhihuQuestionsWithAccount(query, { limit })
  return { ok: true, data: res }
}

// ---------- 分发入口 ----------

const handlers: Record<
  string,
  (payload: Payload) => CommandResult | Promise<CommandResult>
> = {
  snapshot: () => snapshot(),
  'account.add': accountAdd,
  'account.check': accountCheck,
  'account.openLogin': accountOpenLogin,
  'account.remove': accountRemove,
  'accounts.checkAll': accountsCheckAll,
  'article.save': articleSave,
  'article.remove': articleRemove,
  'publish.start': publishStart,
  'publish.dispatch': publishDispatch,
  'publish.cancel': publishCancel,
  'publish.retry': publishRetry,
  'publish.confirm': publishConfirm,
  'dispatch.runDue': queueNudge,
  'zhihu.searchQuestions': zhihuSearchQuestions,
}

export const COMMAND_NAMES = Object.keys(handlers)

/**
 * 执行一条网页命令。
 *
 * 未知命令返回 `unknown_command` 而不是 500——网页侧升级后发了新命令，
 * 老客户端应该明确告诉它「我不认识」，而不是抛个栈。
 */
export async function runCommand(name: unknown, payload: unknown): Promise<CommandResult> {
  if (typeof name !== 'string') return fail('bad_request', '缺少命令名')
  const handler = handlers[name]
  if (!handler) return fail('unknown_command', `未知命令：${name.slice(0, 60)}`)
  const body = payload && typeof payload === 'object' ? (payload as Payload) : {}
  try {
    return await handler(body)
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e)
    logger.warn('hub', `命令 ${name} 执行失败`, message)
    return fail('command_failed', message)
  }
}

/** 账号变更后网页需要的最新单条记录；供 login-watch 等处复用 */
export function accountPush(accountId: number): void {
  const account = getDb().select().from(accounts).where(eq(accounts.id, accountId)).get()
  if (!account) return
  emit({ type: 'accounts.changed', data: { reason: 'status', account: toHubAccount(account) } })
}

/** 文章变更推送 */
export function articlePush(articleId: number): void {
  const article = getDb().select().from(articles).where(eq(articles.id, articleId)).get()
  if (!article) return
  emit({ type: 'articles.changed', data: { reason: 'updated', article: toHubArticle(article) } })
}

export { displayNameOf }
