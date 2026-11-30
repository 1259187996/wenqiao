import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { eq, and, or, lte, isNull, desc, ne } from 'drizzle-orm'
import { z } from 'zod'
import { getDb, getSqlite } from '../db'
import { distributions, type Distribution } from '../db/schema'
import { SPECS } from '../platform/specs'
import { sessionManager } from '../platform/session-manager'
import { DispatchRuntime } from '../platform/dispatch-runtime'
import { checkLogin, resolveEditorUrl, publish, fillEditor, probePublish } from '../platform/executor'
import type { PlatformKey } from '../platform/types'
import { isArticleUrl } from '../platform/article-url'
import { publicContentUrl } from '../../shared/published-content-policy'
import { adapt, validateFor, warnFor } from './dispatch-validation'
import { accountService } from './account-service'
import { articleService } from './article-service'
import { publishedContentService } from './published-content-service'
import { logger } from '../utils/logger'
import { emit } from '../hub/events'
import { toHubDistribution } from '../hub/serialize'

export class DispatchError extends Error {
  constructor(message: string, readonly statusCode = 409) { super(message); this.name = 'DispatchError' }
}
const idSchema = z.number().int().positive().max(Number.MAX_SAFE_INTEGER)
const retrySchema = z.object({ duplicateRiskAcknowledged: z.boolean().optional() }).strict()
/**
 * 人工确认的结果。
 *
 * 网页和本机弹窗都只问「发没发出去」，链接和时间都是顺手补的：链接能自动认领就自动补上，
 * 时间默认取当前时刻。以前把「我已在平台核对」做成必勾、把发布时间做成必填，等于逼着人
 * 抄一遍他自己刚看到的页面，没有增加任何判断力。
 */
const confirmationSchema = z.object({
  attemptId: z.string().min(1).max(100),
  confirmed: z.boolean().optional(),
  outcome: z.enum(['success', 'failed', 'canceled']), url: z.string().max(4096).optional(),
  publishedAt: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  error: z.string().max(2000).optional(),
}).strict()
export type ManualConfirmation = z.infer<typeof confirmationSchema>
type Mode = 'auto' | 'manual_prepare' | 'probe'
type Attempt = { id: number; token: string; runtime?: DispatchRuntime; win?: BrowserWindow }
type ProbeOptions = { clickPublish?: boolean; waitMs?: number; clicks?: number }
const TOTAL_MS = 180_000
/** 「待人工核对」最多保留多久。超过就按「可能已发出」降级，把队列放开。 */
const STALE_REVIEW_MS = 12 * 60 * 60_000

/** Map verbose executor diagnostics to safe, user-facing progress labels. */
function progressLabel(value: string): string | null {
  if (value === '打开创作页' || /^(打开发布入口页|从入口链接取得编辑器地址|未取到入口链接|取 token|已取得 token)/.test(value)) return '打开创作页'
  if (value === '校验登录') return '校验登录'
  if (value === 'filling' || value === '等待编辑器加载') return '等待编辑器加载'
  if (value === '填写标题' || value.startsWith('标题回填=')) return '填写标题'
  if (value === '填写正文' || value.startsWith('正文回填长度=')) return '填写正文'
  if (/^(上传封面|已点击封面入口|封面已就位|已确认封面设置)/.test(value)) return '设置封面'
  if (/^(上传视频|视频已传输|视频已提交)/.test(value)) return '上传视频'
  if (/^(标签已填写|内容已填充|内容已补回)/.test(value)) return '完成内容填写'
  if (value === '点击发布' || value === 'confirming' || value === '已点击确认发布') return '提交发布'
  if (value === 'results' || value === '等待发布结果') return '等待平台结果'
  return null
}

class DispatchService {
  private active?: Attempt
  private timer?: NodeJS.Timeout
  private scanning = false
  private handoffs = new Map<string, BrowserWindow>()

  isBusy(): boolean { return !!this.active }
  get(id: number): Distribution | undefined {
    idSchema.parse(id)
    return getDb().select().from(distributions).where(eq(distributions.id, id)).get()
  }
  private required(id: number): Distribution {
    const row = this.get(id)
    if (!row) throw new DispatchError('任务不存在', 404)
    return row
  }
  list(filter?: { articleId?: number; status?: string }): Distribution[] {
    const conditions = []
    if (filter?.articleId) conditions.push(eq(distributions.articleId, filter.articleId))
    if (filter?.status) conditions.push(eq(distributions.status, filter.status))
    return getDb().select().from(distributions).where(and(...conditions)).orderBy(desc(distributions.createdAt)).all()
  }
  create(articleId: number, accountIds: number[], scheduledAt?: number, remoteTaskId?: string,
    options: { allowDuplicateRisk?: boolean; remoteAttemptId?: string } = {}): Distribution[] {
    idSchema.parse(articleId)
    z.array(idSchema).parse(accountIds)
    if (scheduledAt !== undefined) z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).parse(scheduledAt)
    if (!articleService.get(articleId)) throw new DispatchError('文章不存在', 404)
    // 账号不存在时直接报错，不能静默跳过：网页那边账号可能已经被删掉或换了 id，
    // 而"成功返回空数组"会让它以为任务排上了，直到用户发现列表里什么都没有。
    const missing = [...new Set(accountIds)].filter(accountId => !accountService.get(accountId))
    if (missing.length) throw new DispatchError(`账号不存在或已被删除：#${missing.join('、#')}`, 404)
    /**
     * 同一篇**文章**发到同一个账号，如果还有「可能已发出但没核对」的任务，不许再建新的。
     *
     * 这是 2026-11-21 真事故的硬保护：头条号发布成功后**页面不跳转也不弹提示**，
     * 本地判定只能报「疑似只保存为草稿」（needs_review + possibly_sent）。
     * 当时把这种结果当成「没发出去」，新建任务重发，结果同一篇文章在平台上
     * 出现了 3 份。
     *
     * `retry()` 一直有这道检查，但「新建一条任务」绕过了它——而这正是网页端
     * 反复点发布、以及测试脚本反复调 POST /api/distributions 时走的路。
     *
     * 判定按 (articleId, accountId) 而不是只按账号：同一个号发**别的**文章是正常操作，
     * 只有「同一篇还要再发一遍」才可能产生重复。
     */
    const unconfirmed = [...new Set(accountIds)].flatMap(accountId =>
      getDb().select().from(distributions).where(and(
        eq(distributions.articleId, articleId),
        eq(distributions.accountId, accountId),
        or(eq(distributions.status, 'needs_review'),
          and(eq(distributions.status, 'failed'), eq(distributions.submissionDisposition, 'possibly_sent'))),
      )).all())
    if (unconfirmed.length && !options.allowDuplicateRisk) {
      const ids = unconfirmed.map(row => `#${row.id}`).join('、')
      throw new DispatchError(
        `同一篇文章在这个账号上还有未核对的任务 ${ids}：请先到平台确认结果并标记成功或失败，` +
          `再重新发布，否则会产生重复文章`,
        409,
      )
    }
    return [...new Set(accountIds)].flatMap(accountId => {
      const a = accountService.get(accountId)
      if (!a) return []
      return [getDb().insert(distributions).values({ articleId, accountId, platform: a.platform,
        accountNickname: a.nickname, accountNote: a.note, mode: 'auto', status: 'pending',
        scheduledAt: scheduledAt ?? null, remoteTaskId: remoteTaskId ?? null,
        remoteAttemptId: options.remoteAttemptId ?? null,
        createdAt: Date.now(), retryCount: 0 }).returning().get()]
    })
  }
  private owned(attempt: Attempt, patch: Partial<Distribution>): Distribution | undefined {
    return getDb().update(distributions).set(patch).where(and(eq(distributions.id, attempt.id),
      eq(distributions.attemptId, attempt.token), eq(distributions.status, 'running'))).returning().get()
  }
  /**
   * 把一条分发的最新状态推给网页。
   *
   * 只推**已落库的真实状态**：网页靠这条事件刷新进度，不能凭本地变量猜。
   * 没有订阅者时 `emit` 直接返回，独立服务模式不受影响。
   */
  private push(id: number): void {
    const row = getDb().select().from(distributions).where(eq(distributions.id, id)).get()
    if (row) emit({ type: 'dispatch.changed', data: { reason: 'status', distribution: toHubDistribution(row) } })
  }
  private claim(id: number, mode: Mode): { attempt: Attempt; row: Distribution } {
    if (this.active) throw new DispatchError('已有分发任务在执行中，请稍候')
    return getSqlite().transaction(() => {
      const d = this.required(id)
      const allowed = mode === 'auto' ? ['pending'] : ['pending', 'failed', 'canceled']
      if (!allowed.includes(d.status)) throw new DispatchError(`任务状态为 ${d.status}，不可执行或填充`)
      if (d.submissionDisposition === 'possibly_sent') throw new DispatchError('请先核对平台结果，通过重试明确确认重复发布风险后再填写或执行')
      if (mode === 'auto' && d.mode !== 'auto') throw new DispatchError('旧版任务需先人工核对，不能直接自动执行')
      /**
       * 挡住这条任务的，只能是「同一篇文章在这个账号上还没收尾的那一次」。
       *
       * 原来这条查询只按 `accountId` 挡：同一个号发**别的**文章也会被拦，而且拦住的
       * 理由是另一篇文章的 needs_review。2026-11-26 的事故就是这样——#91 在小红书
       * 等着人工核对，#92 是另一篇文章，被挡了整整一轮，网页上只看到「发布中」不动，
       * 日志里才有那句「任务 #91 正在执行或等待人工核对」。
       *
       * 两处收窄：
       * - 按 (articleId, accountId)：和 `create()` 的重复保护同一个口径，同一个号发
       *   别的文章是正常操作，不该互相排队。
       * - 重启恢复出来的 needs_review（errorCode = 'interrupted'）不再挡人：它的窗口
       *   已经随着上次进程消失，人工窗口点不开、也确认不了，留着只会把队列焊死。
       *   这一类仍然要靠人核对，只是不再占着发布队列。
       */
      const blocking = getDb().select().from(distributions).where(and(
        ne(distributions.id, id),
        eq(distributions.articleId, d.articleId),
        eq(distributions.accountId, d.accountId),
        or(
          eq(distributions.status, 'running'),
          and(
            or(eq(distributions.status, 'awaiting_manual'), eq(distributions.status, 'needs_review')),
            or(isNull(distributions.errorCode), ne(distributions.errorCode, 'interrupted')),
          ),
        ),
      )).get()
      if (blocking) throw new DispatchError(`任务 #${blocking.id} 正在执行或等待人工核对，请先处理`)
      const a = accountService.get(d.accountId)
      const token = randomUUID(), now = Date.now()
      const row = getDb().update(distributions).set({ status: 'running', attemptId: token, mode,
        phase: '准备执行', startedAt: now, deadlineAt: now + TOTAL_MS, finishedAt: null,
        submissionDisposition: 'not_sent', resultSource: null, confirmedAt: null, handedOffAt: null,
        instruction: null, error: null, errorCode: null, url: null, publishedAt: null, ownerPid: process.pid,
        accountNickname: a?.nickname ?? d.accountNickname, accountNote: a?.note ?? d.accountNote,
      }).where(and(eq(distributions.id, id), eq(distributions.status, d.status))).returning().get()
      if (!row) throw new DispatchError('任务已被其他操作领取')
      const attempt: Attempt = { id, token }
      this.active = attempt
      // 事务外推送：网页要立刻看到「执行中」，而不是等 60 秒轮询
      queueMicrotask(() => this.push(id))
      return { attempt, row }
    }).immediate()
  }
  private stopWindow(attempt: Attempt, reason: string): void {
    attempt.runtime?.stop(reason)
    if (attempt.win && !attempt.win.isDestroyed()) throw new DispatchError('窗口仍在停止，请勿重试')
    if (attempt.win) sessionManager.closeAttemptWindow(attempt.token, attempt.win)
  }
  cancel(id: number): Distribution {
    const d = this.required(id)
    if (d.status === 'canceled') return d
    if (d.status === 'needs_review') {
      this.assertManualOwner(d)
      if (d.attemptId) this.closeHandoff(d.attemptId)
      const stopped = getDb().update(distributions).set({ ownerPid: null, instruction: null,
        finishedAt: d.finishedAt ?? Date.now(), phase: '已停止，待核对', errorCode: 'operation_canceled',
        error: '本地窗口已停止；平台结果仍待核对，不能据此认定未发布',
      }).where(and(eq(distributions.id, id), eq(distributions.status, 'needs_review'),
        d.attemptId ? eq(distributions.attemptId, d.attemptId) : isNull(distributions.attemptId))).returning().get() ?? this.required(id)
      this.push(id)
      // needs_review 分支同样要放锁：任务已经交给人工核对了，
      // 内存里没有「正在跑的一轮」，留着 active 会把后续所有发布挡住。
      if (this.active && this.active.id === id) this.active = undefined
      this.nudgeQueue()
      return stopped
    }
    if (d.status === 'running') {
      const a = this.active
      if (!a || a.id !== id || a.token !== d.attemptId) {
        /**
         * 库里写着 running、但本进程已经没有对应的执行（客户端被强杀过、
         * 或上一轮异常退出没来得及回写）。这种残留会一直占着「同账号有任务在跑」
         * 的位置，把后续发布全挡住，而用户点取消也取消不掉。
         *
         * 只要 ownerPid 就是本进程，就可以安全判定「它已经不在了」——同一个进程
         * 只可能持有一轮执行，而 `this.active` 指向的不是它。
         */
        if (d.ownerPid === process.pid) {
          const cleared = getDb().update(distributions).set({
            status: d.submissionDisposition === 'possibly_sent' ? 'needs_review' : 'canceled',
            finishedAt: Date.now(), ownerPid: null, errorCode: 'operation_canceled',
            phase: '已停止（残留清理）',
            error: d.submissionDisposition === 'possibly_sent'
              ? '上一轮执行中断；平台可能已收到投稿，请核对后确认结果'
              : '上一轮执行已中断',
          }).where(and(eq(distributions.id, id), eq(distributions.status, 'running'))).returning().get()
          this.push(id)
          this.nudgeQueue()
          return cleared ?? this.required(id)
        }
        throw new DispatchError('执行由其他进程持有，需先停止原客户端并核对结果')
      }
      this.stopWindow(a, '用户停止执行')
      const result = this.owned(a, { status: d.submissionDisposition === 'possibly_sent' ? 'needs_review' : 'canceled',
        finishedAt: Date.now(), ownerPid: null, errorCode: 'operation_canceled', phase: '已停止',
        error: d.submissionDisposition === 'possibly_sent' ? '本地操作已停止，平台可能已收到投稿；请核对后确认结果，勿直接重发' : '用户已停止执行' })
      if (this.active === a) this.active = undefined
      this.push(id)
      this.nudgeQueue()
      return result ?? this.required(id)
    }
    if (d.status !== 'pending' && d.status !== 'awaiting_manual') throw new DispatchError(`任务状态为 ${d.status}，不可取消`)
    // A handed-off page can have been manually submitted: cancellation does not assert it was unpublished.
    this.assertManualOwner(d)
    if (d.attemptId) this.closeHandoff(d.attemptId)
    const result = getDb().update(distributions).set({ status: d.status === 'awaiting_manual' ? 'needs_review' : 'canceled',
      finishedAt: Date.now(), errorCode: 'operation_canceled',
      error: d.status === 'awaiting_manual' ? '已结束人工窗口，请核对是否已在平台发布' : null,
    }).where(and(eq(distributions.id,id),eq(distributions.status,d.status))).returning().get()
    this.push(id)
    this.nudgeQueue()
    return result ?? this.required(id)
  }
  retry(id: number, input: { duplicateRiskAcknowledged?: boolean } = {}): Distribution {
    const options = retrySchema.parse(input), d = this.required(id)
    if (this.active?.id === id) throw new DispatchError('旧执行尚未停止')
    if (!['failed','canceled','needs_review'].includes(d.status)) throw new DispatchError(`任务状态为 ${d.status}，不可重试`)
    if ((d.status === 'needs_review' || d.submissionDisposition === 'possibly_sent') && !options.duplicateRiskAcknowledged)
      throw new DispatchError('请先核对平台结果，并明确确认重复发布风险')
    this.assertManualOwner(d)
    if (d.attemptId) this.closeHandoff(d.attemptId)
    const changed = getDb().update(distributions).set({ status:'pending', mode:'auto', phase:null, attemptId:null,
      submissionDisposition:'not_sent', error:null, errorCode:null, publishedAt:null, url:null,
      resultSource:null, confirmedAt:null, handedOffAt:null, instruction:null, ownerPid:null,
    }).where(and(eq(distributions.id,id),eq(distributions.status,d.status))).returning().get()
    if (!changed) throw new DispatchError('任务状态已变化，请刷新')
    this.push(id)
    this.nudgeQueue()
    return changed
  }
  /**
   * 刚放掉一把锁，立刻看看有没有任务在等它。
   *
   * 人工确认、取消、重试都会让「挡路的那一条」消失，但以前只有下一次 60 秒扫描才会
   * 发现——用户点了「已发布」之后，排在后面的任务要再等将近一分钟才开始，网页上看起来
   * 就是「确认完了还是不动」。这里补一次立即扫描。
   *
   * 放到下一个 tick：调用方（尤其是 cancel/retry）还在自己的流程里，扫描会和它们抢
   * 同一行；`runDue` 内部有 `this.active` 与 claim 的双重保护，晚一拍不会有并发问题。
   */
  private nudgeQueue(): void {
    const timer = setTimeout(() => {
      void this.runDue().catch((e: unknown) => {
        logger.warn('dispatch', '解锁后补扫失败', e instanceof Error ? e.message : String(e))
      })
    }, 0)
    timer.unref?.()
  }
  private assertManualOwner(d: Distribution): void {    if (!d.ownerPid || d.ownerPid === process.pid) return
    try { process.kill(d.ownerPid, 0) } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ESRCH') return
      throw new DispatchError('无法确认原客户端是否已停止，请在原客户端处理人工任务')
    }
    throw new DispatchError('人工窗口由其他客户端持有，请在原客户端确认或关闭')
  }
  /**
   * 审核期的平台，链接要等一会儿才存在，所以过一会儿再来认领一次。
   *
   * 头条号、抖音、百家号发完之后不立刻给出公开地址：百家号要等审核通过才有 `/s?id=`，
   * 头条和抖音也一样。以前只在发布成功那一瞬间认领一次，认不到就永久留空——网页上
   * 永远显示「链接待平台生成」，客户只能自己打开浏览器登录、复制地址、回来手填。
   *
   * 这里按 5 分钟 / 30 分钟 / 2 小时 / 1 天 递降重试，拿到就写回并推事件给网页；
   * 4 次都没拿到（极少数要更久）就停手，不再无限占着定时器。
   */
  private scheduleLinkRetry(id: number, accountId: number, title: string, attempt = 0): void {
    const DELAYS = [5 * 60_000, 30 * 60_000, 2 * 60 * 60_000, 24 * 60 * 60_000]
    if (attempt >= DELAYS.length) return
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const row = this.get(id)
          // 期间可能被人工回填了链接、或被重试覆盖成新的一轮，那就不用再找了。
          if (!row || row.status !== 'success' || row.url) return
          const found = await publishedContentService.findUrlByTitle(accountId, title).catch(() => null)
          if (!found) {
            this.scheduleLinkRetry(id, accountId, title, attempt + 1)
            return
          }
          const updated = getDb().update(distributions)
            .set({ url: found, phase: '已补回文章链接' })
            .where(and(eq(distributions.id, id), eq(distributions.status, 'success'), isNull(distributions.url)))
            .returning().get()
          if (updated) {
            logger.info('dispatch', `#${id} 审核通过，补回文章链接 ${found}`)
            this.push(id)
          }
        } catch (e) {
          logger.warn('dispatch', `#${id} 补链接失败`, e instanceof Error ? e.message : String(e))
          this.scheduleLinkRetry(id, accountId, title, attempt + 1)
        }
      })()
    }, DELAYS[attempt])
    // 定时器不该把客户端留在后台不退：进程要退出时就别拦着。
    timer.unref?.()
  }
  private closeHandoff(token: string): void {
    const win = this.handoffs.get(token)
    if (win) {
      sessionManager.closeAttemptWindow(token, win)
      if (!win.isDestroyed()) throw new DispatchError('人工窗口尚未关闭，请勿重新执行')
      this.handoffs.delete(token)
    }
  }
  reopenManual(id: number, attemptId: string): Distribution {
    const d = this.required(id)
    if (!['awaiting_manual','needs_review'].includes(d.status) || d.attemptId !== attemptId) throw new DispatchError('人工确认版本冲突，请刷新')
    const win = this.handoffs.get(attemptId)
    if (!win || !sessionManager.revealAttemptWindow(attemptId, win)) throw new DispatchError('原人工窗口已关闭或客户端已重启，请在平台核对结果；不会自动重新填充')
    return d
  }
  async verifyManual(id: number, attemptId: string): Promise<{ kind: 'found' | 'not_found' | 'ambiguous' | 'unavailable'; message: string; url?: string; publishedAt?: number }> {
    const token = z.string().min(1).max(100).parse(attemptId)
    const initial = this.required(id)
    if (!['awaiting_manual', 'needs_review'].includes(initial.status) || initial.attemptId !== token) {
      throw new DispatchError('人工确认版本冲突，请刷新')
    }
    this.assertManualOwner(initial)
    const article = articleService.get(initial.articleId)
    if (!article) throw new DispatchError('文章不存在', 404)

    // An article URL in the handoff window is a candidate, not proof that this task was published.
    const win = this.handoffs.get(token)
    if (win && !win.isDestroyed()) {
      const url = publicContentUrl(win.webContents.getURL(), initial.platform)
      if (url) return { kind: 'found', url, message: '人工窗口当前显示平台文章链接，请核对文章和发布状态后确认。' }
    }

    try {
      // Sync only reads the platform's first content-list page. It never submits a publication.
      const result = await publishedContentService.sync(initial.accountId)
      const latest = this.required(id)
      if (latest.attemptId !== token || latest.status !== initial.status) throw new DispatchError('任务状态已变化，请刷新')
      const candidates = result.items.filter(item =>
        item.lastSeenAt === result.lastSyncedAt &&
        item.title.trim() === article.title.trim() &&
        (!item.publishedAt || !initial.startedAt || item.publishedAt >= initial.startedAt - 5 * 60_000) &&
        !/草稿|删除|失败|拒绝|驳回|未发布/.test(item.platformStatus) &&
        !!item.url && !!publicContentUrl(item.url, initial.platform),
      )
      if (candidates.length > 1) return { kind: 'ambiguous', message: '平台列表中有多篇同标题内容，请打开平台核对后填写链接。' }
      if (!candidates.length) return { kind: 'not_found', message: '平台最新内容列表中未找到可确认的同标题链接。内容可能仍在审核或尚未出现在第一页，请在平台核对。' }
      const item = candidates[0]
      return {
        kind: 'found',
        url: publicContentUrl(item.url!, initial.platform)!,
        ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
        message: `平台列表找到同标题内容，平台状态：${item.platformStatus}。请核对是否为本次任务后确认。`,
      }
    } catch (error) {
      if (error instanceof DispatchError) throw error
      return { kind: 'unavailable', message: '暂时无法读取平台内容列表，请在人工窗口核对并复制文章链接。' }
    }
  }

  confirmManual(id: number, input: ManualConfirmation): Distribution {
    const parsed = confirmationSchema.safeParse(input)
    if (!parsed.success) throw new DispatchError('请选择发布结果、确认有效的任务版本后再保存',400)
    const data = parsed.data, d = this.required(id)
    if (!['awaiting_manual','needs_review'].includes(d.status)) throw new DispatchError(`任务状态为 ${d.status}，不可重复确认`)
    if (d.attemptId !== data.attemptId) throw new DispatchError('人工确认版本令牌冲突，请刷新')
    const url = data.url ? publicContentUrl(data.url,d.platform) : null
    if (data.url && !url) throw new DispatchError('请填写该平台的真实 HTTPS 文章链接',400)
    if (data.publishedAt && data.publishedAt > Date.now()+60_000) throw new DispatchError('发布时间不能在未来',400)
    this.assertManualOwner(d)
    this.closeHandoff(data.attemptId)
    const confirmed = getSqlite().transaction(() => {
      const done = getDb().update(distributions).set({ status:data.outcome, resultSource:'manual_confirmed',
        confirmedAt:Date.now(), finishedAt:Date.now(), ownerPid:null, instruction:null, phase:'人工已确认',
        publishedAt:data.outcome==='success' ? data.publishedAt ?? Date.now() : null,
        url:data.outcome==='success' ? url : null, error:data.outcome==='success' ? null : data.error ?? '人工确认未完成发布',
        errorCode:null,
      }).where(and(eq(distributions.id,id),eq(distributions.attemptId,data.attemptId),eq(distributions.status,d.status))).returning().get()
      if (!done) throw new DispatchError('任务状态冲突，请刷新')
      if (data.outcome==='success') articleService.markPublished(d.articleId)
      return done
    })()
    // 人工确认成功但没填链接：多半还在审核期，和自动发布一样排一次自动补链接。
    if (data.outcome === 'success' && !url) {
      const article = articleService.get(d.articleId)
      if (article) this.scheduleLinkRetry(id, d.accountId, article.title)
    }
    this.push(id)
    this.nudgeQueue()
    return confirmed
  }
  async runOne(id:number):Promise<Distribution | undefined> { return (await this.execute(id,'auto')).distribution }
  async fillOne(id:number):Promise<Distribution | undefined> { return (await this.execute(id,'manual_prepare')).distribution }
  async probeOne(id:number,options:ProbeOptions={}) {
    const parsed = z.object({ clickPublish: z.boolean().default(false),
      waitMs: z.number().int().min(0).max(30_000).default(2500),
      clicks: z.number().int().min(1).max(3).default(1),
    }).strict().parse(options)
    return (await this.execute(id,'probe',parsed)).probe!
  }
  private async execute(id:number,mode:Mode,options:ProbeOptions={}) {
    const {attempt:a,row:d}=this.claim(id,mode)
    let handoff=false
    let probe: Awaited<ReturnType<typeof probePublish>> | undefined
    try {
      const article=articleService.get(d.articleId), account=accountService.get(d.accountId)
      if (!article||!account) throw new DispatchError('文章或账号不存在')
      const spec=SPECS[account.platform as PlatformKey]
      if (!spec) throw new DispatchError('未支持的平台')
      if (mode==='auto') {
        const errors=validateFor(article,account.platform as PlatformKey)
        if(errors.length)throw new DispatchError(`内容不满足${spec.name}发布要求：${errors.join('；')}`)
      }
      for(const warning of warnFor(article,account.platform as PlatformKey))logger.warn('dispatch',warning)
      const raw=sessionManager.createAttemptWindow(account,a.token);a.win=raw
      let lastPhase = '准备执行'
      const runtime=new DispatchRuntime(raw,{
        timeoutMs:TOTAL_MS,
        onPhase:phase=>{
          const label = progressLabel(phase)
          if (!label || label === lastPhase) return
          if (!this.owned(a,{phase:label})) throw new DispatchError('执行已失效')
          lastPhase = label
          this.push(id)
        },
        onSubmission:()=>{
          if(!this.owned(a,{submissionDisposition:'possibly_sent',phase:'可能已提交，等待平台结果'}))throw new DispatchError('执行已失效')
          lastPhase = '可能已提交，等待平台结果'
          this.push(id)
        },
      });a.runtime=runtime
      const win=runtime.window
      const result=await runtime.run(async()=>{
        runtime.phase('打开创作页')
        const editor=await resolveEditorUrl(win,spec,m=>runtime.phase(m))
        runtime.assertActive();await win.loadURL(editor)
        /**
         * 记录加载后的实际 URL。
         *
         * 搜狐号（2026-11-21）偶发把 addarticle 重定向到 first/page（内容列表），
         * 之后所有步骤都因为「找不到标题框」失败，而日志只剩一行「等待编辑器加载」，
         * 完全看不出它根本没进编辑器。这一行把「要打开的地址」和「实际停在哪」并排
         * 记下来，一眼能分清是 selector 坏了还是页面被踢走了。
         */
        logger.info('dispatch', `#${id} 创作页已加载 目标=${editor} 实际=${win.webContents.getURL()}`)
        /**
         * 等 DOM 真正渲染出来再判定登录态。
         *
         * `loadURL` 在文档加载完就 resolve，但小红书这类 SPA 的账号信息块
         * （`.name-box`）是之后才渲染的。原来紧接着就 `checkLogin`，读到的是空
         * DOM，于是正常登录的账号被判成「账号登录已失效」，发布直接被拦下
         * （2026-11-21 实测，`checkStatus` 那边有轮询所以看不出问题）。
         *
         * 判据只认「页面已经有内容」：有账号信息块、有**平台自己的编辑器控件**，
         * 或正文超过 200 字。拿不到 webContents（测试里的 mock 窗口）就直接跳过。
         *
         * ⚠️ 必须把「标题输入框」也算进来（2026-11-21，搜狐号）。
         *    原来只认 `.name-box` 之类的小红书选择器和 200 字正文阈值，搜狐号
         *    编辑器页两者都不满足——于是这里空转满 6 秒，期间页面被平台重定向到
         *    `first/page`（内容列表），紧接着的「等标题框」必然失败。
         *    日志上只留一行「等待编辑器加载」，而实际加载后 URL 明明是对的。
         */
        const wc = win.webContents as unknown as { executeJavaScript?: (code: string) => Promise<unknown> }
        if (typeof wc.executeJavaScript === 'function') {
          /**
           * 就绪判据：账号信息块 / 正文够长 / **平台编辑器已经渲染**。
           *
           * 最后一条是关键（2026-11-21 搜狐号）：原来只认小红书那套 `.name-box`
           * 和 200 字正文阈值，搜狐号编辑器页两者都不满足，于是这里空转满 6 秒，
           * 期间页面被平台重定向到 first/page，紧接着「等标题框」必然失败。
           * 直接问「编辑器控件出现了没有」比猜通用特征可靠得多。
           */
          const readyScript = `(() => {
            if (document.querySelector('.name-box, .description-text, .creator-info')) return true;
            if (document.body && document.body.innerText.length > 200) return true;
            const sels = ${JSON.stringify([...spec.selectors.title, ...spec.selectors.content])};
            for (const s of sels) {
              if (!s || s.startsWith('text:')) continue;
              try { if (document.querySelector(s)) return true; } catch (e) {}
            }
            return false;
          })()`
          let readyAt = -1
          let sawError = ''
          for (let i = 0; i < 12; i++) {
            const ready = await wc.executeJavaScript(readyScript).catch((e: unknown) => {
              sawError = e instanceof Error ? e.message : String(e)
              return true
            })
            if (ready) { readyAt = i; break }
            await new Promise((r) => setTimeout(r, 500))
          }
          logger.info(
            'dispatch',
            `#${id} DOM 就绪=${readyAt >= 0 ? `第 ${readyAt + 1} 轮` : '超时(6s)'}` +
              ` URL=${win.webContents.getURL()}` +
              (sawError ? ` 注入异常=${sawError.slice(0, 80)}` : ''),
          )
        }
        runtime.phase('校验登录')
        const state=await checkLogin(win,spec)
        runtime.assertActive()
        if(!state.online)throw new DispatchError('账号登录已失效，请到账号页重新登录后再执行')
        const payload=adapt(article,account.platform as PlatformKey)
        const opts={operation:runtime,onLog:(message:string)=>{runtime.phase(message);logger.info('dispatch',`#${id} ${message}`)}}
        if(mode==='auto')return publish(win,spec,payload,opts)
        if(mode==='probe') {
          probe=await probePublish(win,spec,payload,{...opts,...options});return {}
        }
        await fillEditor(win,spec,payload,{...opts,softCover:true});return {}
      })
      runtime.assertActive()
      if(mode!=='auto') {
        const changed=this.owned(a,{status:runtime.submitted?'needs_review':'awaiting_manual',handedOffAt:Date.now(),
          phase:'等待人工确认',instruction:'请在原窗口完成操作，再明确确认发布结果；本任务不会自动执行。',ownerPid:process.pid})
        if(changed){this.handoffs.set(a.token,raw);runtime.dispose();handoff=true;sessionManager.revealAttemptWindow(a.token,raw)}
        this.push(id)
        return {distribution:changed??this.required(id),probe}
      }
      /**
       * 存下来的必须是文章地址，不能是发布成功那个引导页。
       *
       * 百家号发完停在 `/builder/rc/clue`，公开链接要等稿子进了已发布列表才存在。
       * 之前抓不到就直接把引导页存进 `url`，网页那边「查看」点开的是后台首页——
       * 用户看到的就是这个。这里再认领一次：拿到了就用，拿不到宁可留空，
       * 让网页按「已提交，链接待审核通过」显示，也不给一个假链接。
       */
      let publishedUrl = result.url ?? null
      if (publishedUrl && !isArticleUrl(d.platform, publishedUrl)) {
        const found = await publishedContentService
          .findUrlByTitle(d.accountId, article.title)
          .catch(() => null)
        publishedUrl = found ?? null
      }
      const done=getSqlite().transaction(()=>{
        const row=this.owned(a,{status:'success',resultSource:'automatic',publishedAt:Date.now(),finishedAt:Date.now(),
          url:publishedUrl,error:null,errorCode:null,phase:'发布完成',ownerPid:null})
        if(row)articleService.markPublished(d.articleId)
        return row
      })()
      // 审核期的平台（头条号、抖音、百家号）发完那一刻没有公开链接，几小时后才有。
      // 以前只在成功这一瞬间认领一次，之后再也不试，客户只能自己去浏览器里复制。
      if (!publishedUrl) this.scheduleLinkRetry(id, d.accountId, article.title)
      this.push(id)
      return {distribution:done??this.required(id),probe}
    } catch(error) {
      const current=this.required(id)
      const sent=current.submissionDisposition==='possibly_sent'
      // 可能已经提交到平台时，窗口不能销毁：页面上就是「到底发出去没有」的唯一现场，
      // 而「打开人工窗口」按钮只能拿回一个还活着的窗口（handoffs 里没有就必然报错）。
      // 之前无论成败都 stopWindow 销毁，等于让那个按钮在任何一次失败后都点不动。
      if(sent) a.runtime?.dispose()
      else if(a.runtime) this.stopWindow(a,'执行结束或失败')
      const message=error instanceof Error?error.message:String(error)
      const code=typeof(error as {code?:unknown})?.code==='string' ? (error as {code:string}).code : 'execution_failed'
      const changed=this.owned(a,{status:sent?'needs_review':'failed',error:sent?`${message}；平台可能已收到投稿，请核对结果后再处理`:message,
        errorCode:code,finishedAt:Date.now(),ownerPid:null,phase:'执行已停止',retryCount:current.retryCount+1})
      // 交接给人工时把窗口登记进 handoffs，finally 就不会关它；
      // 「打开人工窗口」正是从这里取窗口，取不到才报「已关闭或客户端已重启」。
      if(sent && changed && a.win && !a.win.isDestroyed()) {
        this.handoffs.set(a.token, a.win)
        handoff = true
      }
      this.push(id)
      return {distribution:changed??current,probe}
    } finally {
      if(!handoff) {
        a.runtime?.stop('本次执行已结束');a.runtime?.dispose()
        if(a.win)sessionManager.closeAttemptWindow(a.token,a.win)
      }
      /**
       * 本轮执行结束了就一定要放锁。
       *
       * 原来只在「窗口已销毁或已交接」时才清 `active`，于是留下一个很难自己恢复的死锁：
       * 一次执行走到 needs_review（窗口还开着等人工核对），active 仍在，
       * 后续任何发布都报「已有分发任务在执行中」——查数据库却看不到 running 的任务，
       * 用户只能重启客户端。锁的语义是「本进程正在跑一轮」，不覆盖「等人工核对」，
       * 那一类由 status/ownerPid 表达，不需要内存锁。
       */
      if(this.active===a) this.active=undefined
    }
  }
  /** Only the desktop single-instance owner invokes this at startup, never generic DB open/standalone. */
  recoverInterrupted(options: { legacyOwnerExcluded?: boolean } = {}):number {
    if(this.active)throw new DispatchError('本进程仍有任务在执行，不能恢复')
    let count=0
    getSqlite().transaction(()=>{
      const rows = this.list()
      if (!options.legacyOwnerExcluded && rows.some(d => !d.ownerPid && (d.status === 'running' || (d.status === 'pending' && !d.mode))))
        throw new DispatchError('缺少旧客户端退出证据，不能恢复旧任务或启动发布队列；请先核对原客户端')
      for(const d of rows) {
        const legacyPending=d.status==='pending'&&!d.mode
        if(d.status!=='running'&&!legacyPending)continue
        if(d.ownerPid) {
          try{process.kill(d.ownerPid,0);continue}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')continue}
        }
        const changed=getDb().update(distributions).set({status:'needs_review',attemptId:d.attemptId??randomUUID(),
          phase:d.phase??'旧任务需核对',finishedAt:Date.now(),ownerPid:null,errorCode:'interrupted',
          error:legacyPending?'旧版待执行任务可能已人工填充，请确认结果后再操作，不自动重新发布':'上次客户端中断，平台提交结果未确认，请核对后处理',
        }).where(and(eq(distributions.id,d.id),eq(distributions.status,d.status))).run().changes
        count+=changed
      }
    }).immediate()
    return count
  }
  /**
   * 放掉太旧的「待人工核对」。
   *
   * `needs_review` 是给人工留的出口，但它没有超时：一条凌晨两点卡住的任务，可以一直把
   * 同一个账号上**同一篇文章**的后续发布挡到第二天，而网页上看起来只是「发布中」。
   * 12 小时之后如果还没人处理，就降级成 `failed + possibly_sent`——它仍然是「可能已经发
   * 出去了，重发有风险」，但至少不再占着队列，而且网页上会给出明确的失败原因和重试入口。
   *
   * 只降级 `errorCode !== 'interrupted'` 的？不——恢复出来的那一类本来就是最典型的
   * 「没人会去点」，同样该过期。它已经不再挡 claim（见上面那条注释），这里只是把状态
   * 归到一个能被人处理的格子里。
   */
  private expireStaleReviews(now = Date.now()): number {
    const cutoff = now - STALE_REVIEW_MS
    const stale = getDb().select().from(distributions).where(and(
      eq(distributions.status, 'needs_review'),
      or(isNull(distributions.finishedAt), lte(distributions.finishedAt, cutoff)),
    )).all()
    let count = 0
    for (const d of stale) {
      const changed = getDb().update(distributions).set({
        status: 'failed',
        submissionDisposition: 'possibly_sent',
        finishedAt: now,
        ownerPid: null,
        errorCode: 'review_expired',
        phase: '超时未核对',
        error: '这条任务等待人工核对超过 12 小时，已按「可能已发出」处理。请先到平台确认，再决定是否重试；不要直接重发。',
      }).where(and(eq(distributions.id, d.id), eq(distributions.status, 'needs_review'))).run().changes
      if (changed > 0) {
        count += 1
        logger.warn('dispatch', `#${d.id} 待核对超时，降级为可能已发出`)
        this.push(d.id)
      }
    }
    return count
  }
  async runDue():Promise<number> {
    if(this.scanning||this.active)return 0
    this.scanning=true;let executed=0
    try {
      this.expireStaleReviews()
      const now=Date.now()
      const due=getDb().select().from(distributions).where(and(eq(distributions.status,'pending'),eq(distributions.mode,'auto'),
        or(isNull(distributions.scheduledAt),lte(distributions.scheduledAt,now)))).all()
      for(const d of due){
        if(this.active)break
        try{const result=await this.runOne(d.id);if(result)executed++}
        catch(e:unknown){
          /**
           * claim 冲突是正常的（别人先领走了），但不能一声不吭。
           *
           * 以前这里是空的 catch，于是「这条任务排了一晚上一次都没跑」在日志里完全
           * 看不出来——只能靠人猜。现在至少留一行，正常冲突用 debug 免得刷屏，其它
           * 异常用 warn。
           */
          const message=e instanceof Error?e.message:String(e)
          if(message.includes('正在执行或等待人工核对')||message.includes('任务已被其他操作领取'))
            logger.debug('dispatch',`#${d.id} 本轮跳过`,message)
          else logger.warn('dispatch',`#${d.id} 自动执行失败`,message)
        }
      }
      return executed
    } finally {this.scanning=false}
  }
  startScheduler(intervalMs=60_000):void {
    if(this.timer)return
    this.timer=setInterval(()=>{void this.runDue().catch(()=>{})},intervalMs)
  }
  stopScheduler():void {if(this.timer)clearInterval(this.timer);this.timer=undefined}
}
export const dispatchService=new DispatchService()
