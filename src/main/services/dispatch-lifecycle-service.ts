import { randomUUID } from 'node:crypto'
import type { BrowserWindow } from 'electron'
import { eq, and, or, lte, gte, isNull, desc, ne } from 'drizzle-orm'
import { z } from 'zod'
import { getDb, getSqlite } from '../db'
import { distributions, type Distribution } from '../db/schema'
import { SPECS } from '../platform/specs'
import { sessionManager } from '../platform/session-manager'
import { DispatchRuntime } from '../platform/dispatch-runtime'
import { safeLoadURL } from '../platform/safe-load'
import { checkLogin, resolveEditorUrl, publish, fillEditor, probePublish } from '../platform/executor'
import type { PlatformKey, PlatformSpec } from '../platform/types'
import { canonicalArticleUrl, isArticleUrl } from '../platform/article-url'
import { checkAccountReviewItems } from '../platform/review-check'
import { captureWechatQrSnapshot, triggerWechatPublishAndCaptureQr } from '../platform/wechat-editor'
import { publicContentUrl } from '../../shared/published-content-policy'
import { adapt, validateFor, warnFor } from './dispatch-validation'
import { accountService } from './account-service'
import { articleService } from './article-service'
import { publishedContentService, titlesMatchForPlatform } from './published-content-service'
import { logger } from '../utils/logger'
import { emit } from '../hub/events'
import { toHubDistribution } from '../hub/serialize'

function notifyDesktop(title: string, body: string): void {
  try {
    if (!process.versions.electron) return
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { Notification } = require('electron') as {
      Notification?: { isSupported?: () => boolean; new (opts: { title: string; body: string }): { show: () => void } }
    }
    if (Notification?.isSupported?.()) {
      new Notification({ title, body }).show()
    }
  } catch {
    /* ignore */
  }
}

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
  if (/^(上传封面|已点击封面入口|封面已就位|已确认封面设置|上传图集|图集)/.test(value)) return '设置图片/封面'
  if (/^(上传视频|视频已传输|视频已提交)/.test(value)) return '上传视频'
  if (/^(正在知乎搜索问题|知乎搜题完成|打开知乎问题页|已点击「写回答」|准备填写知乎回答)/.test(value)) return '搜题并填写回答'
  if (/^(检测到正文含|正在插入第|图文混排灌入完成)/.test(value)) return '图文混排插图'
  if (/^(标签已填写|内容已填充|内容已补回)/.test(value)) return '完成内容填写'
  if (value === '点击发布' || value === 'confirming' || value === '已点击确认发布') return '提交发布'
  if (value === 'results' || value === '等待发布结果') return '等待平台结果'
  return null
}

class DispatchService {
  private active?: Attempt
  private timer?: NodeJS.Timeout
  private backfillTimer?: NodeJS.Timeout
  private backfillStartupTimer?: NodeJS.Timeout
  private scanning = false
  private backfilling = false
  private handoffs = new Map<string, BrowserWindow>()
  private handoffWatchers = new Map<string, () => void>()
  private manualQrById = new Map<number, { dataUrl: string; hint: string | null; updatedAt: number }>()
  private qrListeners = new Set<(id: number, qr: { dataUrl: string | null; hint: string | null }) => void>()

  getManualQr(id: number): { dataUrl: string; hint: string | null; updatedAt: number } | null {
    return this.manualQrById.get(id) ?? null
  }

  onManualQrChange(listener: (id: number, qr: { dataUrl: string | null; hint: string | null }) => void): () => void {
    this.qrListeners.add(listener)
    return () => {
      this.qrListeners.delete(listener)
    }
  }

  private setManualQr(id: number, qr: { dataUrl: string; hint: string | null } | null): void {
    const prev = this.manualQrById.get(id)
    if (!qr) {
      if (!prev) return
      this.manualQrById.delete(id)
      for (const fn of this.qrListeners) {
        try { fn(id, { dataUrl: null, hint: null }) } catch { /* ignore */ }
      }
      return
    }
    if (prev && prev.dataUrl === qr.dataUrl && prev.hint === qr.hint) return
    this.manualQrById.set(id, { dataUrl: qr.dataUrl, hint: qr.hint, updatedAt: Date.now() })
    for (const fn of this.qrListeners) {
      try { fn(id, { dataUrl: qr.dataUrl, hint: qr.hint }) } catch { /* ignore */ }
    }
  }

  /**
   * 尝试通过当前活窗口 URL 或该账号自己的独立 Electron session 自动核实文章是否已发布。
   * 绝不打开用户自己的默认浏览器，也无需手动切换账号。
   */
  private async tryAutoVerifyPublished(d: Distribution, liveWin?: BrowserWindow | null): Promise<string | null> {
    if (liveWin && !liveWin.isDestroyed()) {
      try {
        const liveUrl = liveWin.webContents.getURL()
        const canonical = canonicalArticleUrl(d.platform, liveUrl) ?? liveUrl
        if (canonical && isArticleUrl(d.platform, canonical)) {
          return canonical
        }
      } catch {
        /* ignore */
      }
    }
    const article = articleService.get(d.articleId)
    if (!article?.title) return null
    await new Promise((r) => setTimeout(r, 2000))
    const found = await publishedContentService
      .findUrlByTitle(d.accountId, article.title, { afterMs: (d.startedAt ?? d.createdAt) - 10 * 60_000 })
      .catch(() => null)
    if (found && isArticleUrl(d.platform, found)) return found
    return found ?? null
  }

  /**
   * 对处于「待核对（needs_review）」或待确认状态的任务执行一键自动核实：
   * 使用该账号自己的独立会话静默查平台已发布列表；若查到则自动标为 success 并回填链接。
   */
  async verifyNeedsReview(id: number): Promise<{
    outcome: 'published' | 'not_found'
    url: string | null
    message: string
    distribution: Distribution
  }> {
    idSchema.parse(id)
    const d = this.required(id)
    const liveWin = d.attemptId ? this.handoffs.get(d.attemptId) : undefined
    const foundUrl = await this.tryAutoVerifyPublished(d, liveWin)
    if (foundUrl) {
      const now = Date.now()
      const updated = getSqlite().transaction(() => {
        const row = getDb()
          .update(distributions)
          .set({
            status: 'success',
            resultSource: 'automatic',
            confirmedAt: now,
            publishedAt: now,
            finishedAt: now,
            url: foundUrl,
            error: null,
            errorCode: null,
            phase: '自动核实已发布',
            ownerPid: null,
          })
          .where(eq(distributions.id, id))
          .returning()
          .get()
        if (row) articleService.markPublished(d.articleId)
        return row
      })()
      if (d.attemptId) this.closeHandoff(d.attemptId)
      this.setManualQr(id, null)
      this.push(id)
      return {
        outcome: 'published',
        url: foundUrl,
        message: '自动核实成功：已在平台已发布列表查到该文章并自动回填公开链接。',
        distribution: updated ?? this.required(id),
      }
    }

    const updated = getDb()
      .update(distributions)
      .set({
        phase: '自动核实未查到发布记录',
      })
      .where(eq(distributions.id, id))
      .returning()
      .get()
    this.push(id)
    return {
      outcome: 'not_found',
      url: null,
      message: '已自动核实该账号的平台发文列表，暂未查到这篇文章（可能未发出去或仍在平台审核中），可稍后再核实或安全重试。',
      distribution: updated ?? this.required(id),
    }
  }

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
  /** 云端审核巡检得出结论后，同步更新对应的本地分发记录并推事件。 */
  resolveReviewByRemoteTask(
    remoteTaskId: string,
    verdict: { kind: 'approved'; url: string; publishedAt?: number | null } | { kind: 'rejected'; reason: string },
  ): void {
    const row = getDb().select().from(distributions).where(eq(distributions.remoteTaskId, remoteTaskId)).orderBy(desc(distributions.id)).get()
    if (!row) return
    if (verdict.kind === 'approved') {
      const done = getSqlite().transaction(() => {
        const updated = getDb()
          .update(distributions)
          .set({
            status: 'success',
            url: verdict.url,
            publishedAt: verdict.publishedAt ?? Date.now(),
            phase: '审核通过，已获取公开链接',
            error: null,
            errorCode: null,
          })
          .where(eq(distributions.id, row.id))
          .returning()
          .get()
        if (updated) articleService.markPublished(row.articleId)
        return updated
      })()
      if (done) this.push(row.id)
      return
    }
    const failed = getDb()
      .update(distributions)
      .set({
        status: 'failed',
        url: null,
        error: verdict.reason,
        errorCode: 'review_rejected',
        phase: '平台审核未通过',
        finishedAt: Date.now(),
      })
      .where(eq(distributions.id, row.id))
      .returning()
      .get()
    if (failed) this.push(row.id)
  }

  /**
   * 审核期的平台，链接要等审核通过才存在；如果审核被平台驳回，需要立即改为失败并提醒用户。
   *
   * 短期快速巡检（45 秒 / 2 分钟 / 5 分钟 / 15 分钟 / 45 分钟），同时配合持久化巡检
   * `backfillMissingUrls()`，即使客户端中途重启，72 小时内处于审核中或缺链接的任务都会持续追踪。
   */
  private scheduleLinkRetry(id: number, accountId: number, title: string, afterMs?: number, attempt = 0): void {
    const DELAYS = [45_000, 2 * 60_000, 5 * 60_000, 15 * 60_000, 45 * 60_000]
    if (attempt >= DELAYS.length) return
    const timer = setTimeout(() => {
      void (async () => {
        try {
          const row = this.get(id)
          // 期间可能已被人工处理、已审核通过拿到链接、已标记驳回失败，或被重试覆盖
          if (!row || !['pending_review', 'success'].includes(row.status) || row.url) return
          if (this.active) {
            this.scheduleLinkRetry(id, accountId, title, afterMs, attempt + 1)
            return
          }
          const account = accountService.get(accountId)
          if (!account || account.status === 'offline' || account.status === 'expired') {
            this.scheduleLinkRetry(id, accountId, title, afterMs, attempt + 1)
            return
          }
          const verdicts = await checkAccountReviewItems(account, [{ key: String(id), title }]).catch(() => [])
          const v = verdicts[0]
          if (!v || v.verdict === 'pending') {
            this.scheduleLinkRetry(id, accountId, title, afterMs, attempt + 1)
            return
          }
          if (v.verdict === 'rejected') {
            const updated = getDb()
              .update(distributions)
              .set({
                status: 'failed',
                url: null,
                error: v.reason,
                errorCode: 'review_rejected',
                phase: '平台审核未通过',
                finishedAt: Date.now(),
              })
              .where(and(eq(distributions.id, id), or(eq(distributions.status, 'pending_review'), and(eq(distributions.status, 'success'), isNull(distributions.url)))))
              .returning()
              .get()
            if (updated) {
              logger.warn('dispatch', `#${id} 平台审核未通过：${v.reason}`)
              notifyDesktop('文章审核未通过', `《${title}》${v.reason}`)
              this.push(id)
            }
            return
          }
          const updated = getSqlite().transaction(() => {
            const done = getDb()
              .update(distributions)
              .set({
                status: 'success',
                url: v.url,
                publishedAt: v.publishedAt ?? Date.now(),
                phase: '审核通过，已获取公开链接',
                error: null,
                errorCode: null,
              })
              .where(and(eq(distributions.id, id), or(eq(distributions.status, 'pending_review'), and(eq(distributions.status, 'success'), isNull(distributions.url)))))
              .returning()
              .get()
            if (done) articleService.markPublished(row.articleId)
            return done
          })()
          if (updated) {
            logger.info('dispatch', `#${id} 审核通过，获取公开文章链接 ${v.url}`)
            this.push(id)
          }
        } catch (e) {
          logger.warn('dispatch', `#${id} 审核状态巡检失败`, e instanceof Error ? e.message : String(e))
          this.scheduleLinkRetry(id, accountId, title, afterMs, attempt + 1)
        }
      })()
    }, DELAYS[attempt])
    // 定时器不该把客户端留在后台不退：进程要退出时就别拦着。
    timer.unref?.()
  }

  /**
   * 持久化审核与补链巡检：扫描数据库里近期「平台审核中」或已提交但仍缺链接的任务，
   * 按账号批量校验审核状态——审核通过后回填真实公开链接，审核未通过则转失败并弹窗提醒。
   */
  async backfillMissingUrls(maxAgeMs = 72 * 60 * 60_000): Promise<number> {
    if (this.backfilling || this.active) return 0
    this.backfilling = true
    let resolved = 0
    try {
      const cutoff = Date.now() - maxAgeMs
      const pendingRows = getDb()
        .select()
        .from(distributions)
        .where(and(
          or(
            eq(distributions.status, 'pending_review'),
            and(eq(distributions.status, 'success'), isNull(distributions.url)),
          ),
          or(gte(distributions.publishedAt, cutoff), gte(distributions.finishedAt, cutoff), gte(distributions.createdAt, cutoff)),
        ))
        .orderBy(desc(distributions.createdAt))
        .all()
      if (!pendingRows.length) return 0

      const byAccount = new Map<number, Distribution[]>()
      for (const row of pendingRows) {
        const group = byAccount.get(row.accountId) ?? []
        group.push(row)
        byAccount.set(row.accountId, group)
      }

      for (const [accountId, rows] of byAccount) {
        if (this.active) break
        const account = accountService.get(accountId)
        if (!account || account.status === 'offline' || account.status === 'expired') continue

        const targets: Array<{ row: Distribution; title: string }> = []
        for (const row of rows) {
          const article = articleService.get(row.articleId)
          if (article) targets.push({ row, title: article.title })
        }
        if (!targets.length) continue

        let verdicts
        try {
          verdicts = await checkAccountReviewItems(
            account,
            targets.map((t) => ({ key: String(t.row.id), title: t.title })),
          )
        } catch (e) {
          logger.warn('dispatch', `审核巡检同步失败 account=${accountId} (${account.platform})：${e instanceof Error ? e.message : String(e)}`)
          continue
        }

        const verdictById = new Map(verdicts.map((v) => [v.key, v]))
        for (const { row, title } of targets) {
          const v = verdictById.get(String(row.id))
          if (!v || v.verdict === 'pending') continue
          if (v.verdict === 'rejected') {
            const updated = getDb()
              .update(distributions)
              .set({
                status: 'failed',
                url: null,
                error: v.reason,
                errorCode: 'review_rejected',
                phase: '平台审核未通过',
                finishedAt: Date.now(),
              })
              .where(and(eq(distributions.id, row.id), or(eq(distributions.status, 'pending_review'), and(eq(distributions.status, 'success'), isNull(distributions.url)))))
              .returning()
              .get()
            if (updated) {
              resolved += 1
              logger.warn('dispatch', `#${row.id} 巡检确认平台审核未通过：${v.reason}`)
              notifyDesktop('文章审核未通过', `《${title}》${v.reason}`)
              this.push(row.id)
            }
            continue
          }
          const updated = getSqlite().transaction(() => {
            const done = getDb()
              .update(distributions)
              .set({
                status: 'success',
                url: v.url,
                publishedAt: v.publishedAt ?? Date.now(),
                phase: '审核通过，已获取公开链接',
                error: null,
                errorCode: null,
              })
              .where(and(eq(distributions.id, row.id), or(eq(distributions.status, 'pending_review'), and(eq(distributions.status, 'success'), isNull(distributions.url)))))
              .returning()
              .get()
            if (done) articleService.markPublished(row.articleId)
            return done
          })()
          if (updated) {
            resolved += 1
            logger.info('dispatch', `#${row.id} 巡检确认审核通过，补回文章链接 ${v.url}`)
            this.push(row.id)
          }
        }
      }
      return resolved
    } finally {
      this.backfilling = false
    }
  }

  private stopHandoffWatcher(token: string): void {
    const stop = this.handoffWatchers.get(token)
    if (stop) {
      this.handoffWatchers.delete(token)
      try { stop() } catch { /* ignore */ }
    }
  }

  /**
   * 半自动平台（如微信公众号）交接给人工扫码发表后的后台自动侦测器。
   *
   * 全程只读、绝不替用户点击发布：每 3 秒检测窗口是否出现明确发表成功信号或跳转发表记录页；
   * 一旦确认发表完成，自动把任务标记为 success、尝试抓取微信文章链接（审核中则入持久化补链）、
   * 推 SSE 给网页端，并延迟关闭窗口——免去用户扫完码还要手工切回点 4 步确认。
   */
  private watchSemiAutoCompletion(
    id: number,
    token: string,
    win: BrowserWindow,
    accountId: number,
    articleId: number,
    articleTitle: string,
    startedAt: number,
    spec: PlatformSpec,
  ): void {
    this.stopHandoffWatcher(token)
    if (spec.key !== 'gongzhonghao') return
    let stopped = false
    let checking = false
    let ticks = 0
    const deadline = Date.now() + 30 * 60_000

    const stop = () => {
      if (stopped) return
      stopped = true
      clearInterval(interval)
      if (this.handoffWatchers.get(token) === stop) this.handoffWatchers.delete(token)
    }

    const finalize = async (foundUrl: string | null) => {
      if (stopped) return
      stop()
      const now = Date.now()
      const done = getSqlite().transaction(() => {
        const updated = getDb()
          .update(distributions)
          .set({
            status: 'success',
            resultSource: 'manual_confirmed',
            confirmedAt: now,
            finishedAt: now,
            publishedAt: now,
            url: foundUrl,
            ownerPid: null,
            instruction: null,
            error: null,
            errorCode: null,
            phase: foundUrl ? '扫码发表完成' : '扫码发表完成（链接待同步）',
          })
          .where(and(eq(distributions.id, id), eq(distributions.attemptId, token), eq(distributions.status, 'awaiting_manual')))
          .returning()
          .get()
        if (updated) articleService.markPublished(articleId)
        return updated
      })()
      if (!done) return
      this.setManualQr(id, null)
      logger.info('dispatch', `#${id} 侦测到${spec.name}扫码发表完成 url=${foundUrl ?? '待同步'}`)
      if (!foundUrl) this.scheduleLinkRetry(id, accountId, articleTitle, startedAt)
      this.push(id)
      this.nudgeQueue()
      const closeTimer = setTimeout(() => {
        try {
          if (this.handoffs.get(token) === win) this.closeHandoff(token)
        } catch {
          /* 用户可能已经手动关闭窗口 */
        }
      }, 2000)
      closeTimer.unref?.()
    }

    const poll = async () => {
      if (stopped || checking) return
      if (Date.now() > deadline || win.isDestroyed()) {
        stop()
        return
      }
      const row = this.get(id)
      if (!row || row.status !== 'awaiting_manual' || row.attemptId !== token) {
        stop()
        return
      }
      checking = true
      ticks += 1
      try {
        const url = win.webContents.getURL()
        if (!url || /bizlogin|\/cgi-bin\/login/.test(url)) return

        // 1. 直接停在了文章公开页
        const directUrl = publicContentUrl(url.replace(/^http:/i, 'https:'), spec.key)
        if (directUrl) {
          await finalize(directUrl)
          return
        }

        // 1.5 实时抓取/刷新管理员确认二维码并同步给主站（二维码过期时自动点刷新重抓）
        const qr = await captureWechatQrSnapshot(win, { autoRefresh: true }).catch(() => null)
        if (qr?.found && qr.dataUrl) {
          this.setManualQr(id, { dataUrl: qr.dataUrl, hint: qr.hint })
        }

        const leftEditor = !/appmsg_edit|action=edit/.test(url)
        const onPublishList = /mp\.weixin\.qq\.com\/cgi-bin\/appmsgpublish/.test(url)

        // 2. 在页面 DOM 上只读侦测明确的发表/群发成功状态（排除仅保存草稿）
        let pageConfirmed = onPublishList
        const wc = win.webContents as unknown as { executeJavaScript?: (code: string) => Promise<unknown> }
        if (!pageConfirmed && typeof wc.executeJavaScript === 'function') {
          const signal = await wc
            .executeJavaScript(`(() => {
              const text = (document.body && document.body.innerText) || '';
              if (/发表成功|群发成功|已成功发表|已群发|发表已完成|已发送给/.test(text)) {
                // 确认不是留在「已保存为草稿」提示里
                if (!/已保存为草稿/.test(text) || /发表成功|群发成功|已成功发表/.test(text)) return 'success_text';
              }
              return '';
            })()`)
            .catch(() => '')
          if (signal === 'success_text') pageConfirmed = true
        }

        if (pageConfirmed) {
          await new Promise((r) => setTimeout(r, 1500))
          const foundUrl = await publishedContentService
            .findUrlByTitle(accountId, articleTitle, { afterMs: startedAt })
            .catch(() => null)
          await finalize(foundUrl)
          return
        }

        // 3. 页面离开了编辑页（如跳回首页）但没捕到提示文案：每 15 秒用发表列表核验一次，查到同标题新记录才自动完结
        if (leftEditor && ticks % 5 === 0) {
          const foundUrl = await publishedContentService
            .findUrlByTitle(accountId, articleTitle, { afterMs: startedAt })
            .catch(() => null)
          if (foundUrl) await finalize(foundUrl)
        }
      } catch {
        /* 窗口导航中或临时执行失败，下一轮继续 */
      } finally {
        checking = false
      }
    }

    const interval = setInterval(() => { void poll() }, 3000)
    interval.unref?.()
    this.handoffWatchers.set(token, stop)
    if (typeof (win as unknown as { on?: (event: string, cb: () => void) => void }).on === 'function') {
      win.on('closed', stop)
    }
  }

  private closeHandoff(token: string): void {
    this.stopHandoffWatcher(token)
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
      const rawWinUrl = win.webContents.getURL()
      const normalizedWinUrl = initial.platform === 'gongzhonghao'
        ? rawWinUrl.replace(/^http:\/\/mp\.weixin\.qq\.com\//i, 'https://mp.weixin.qq.com/')
        : rawWinUrl
      const url = publicContentUrl(normalizedWinUrl, initial.platform)
      if (url) return { kind: 'found', url, message: '人工窗口当前显示平台文章链接，请核对文章和发布状态后确认。' }
    }

    try {
      // Sync only reads the platform's first content-list page. It never submits a publication.
      const result = await publishedContentService.sync(initial.accountId)
      const latest = this.required(id)
      if (latest.attemptId !== token || latest.status !== initial.status) throw new DispatchError('任务状态已变化，请刷新')
      const candidates = result.items.filter(item =>
        item.lastSeenAt === result.lastSyncedAt &&
        titlesMatchForPlatform(item.title, article.title, initial.platform) &&
        (!item.publishedAt || !initial.startedAt || item.publishedAt >= initial.startedAt - 5 * 60_000) &&
        !/草稿|删除|失败|拒绝|驳回|未发布/.test(item.platformStatus) &&
        !!item.url && !!publicContentUrl(item.url.replace(/^http:/i, 'https:'), initial.platform),
      )
      if (candidates.length > 1) return { kind: 'ambiguous', message: '平台列表中有多篇同标题内容，请打开平台核对后填写链接。' }
      if (!candidates.length) return { kind: 'not_found', message: '平台最新内容列表中未找到可确认的同标题链接。内容可能仍在审核或尚未出现在第一页，请在平台核对。' }
      const item = candidates[0]
      return {
        kind: 'found',
        url: publicContentUrl(item.url!.replace(/^http:/i, 'https:'), initial.platform)!,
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
    const normalizedManualUrl = data.url && d.platform === 'gongzhonghao'
      ? data.url.trim().replace(/^http:\/\/mp\.weixin\.qq\.com\//i, 'https://mp.weixin.qq.com/')
      : data.url
    const url = normalizedManualUrl ? publicContentUrl(normalizedManualUrl, d.platform) : null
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
      if (article) this.scheduleLinkRetry(id, d.accountId, article.title, d.startedAt ?? d.createdAt)
    }
    this.push(id)
    this.nudgeQueue()
    return confirmed
  }

  /**
   * 由云端主站状态反向收敛本机分发记录（实现网页端 ↔ 文桥客户端双向同步）。
   *
   * 典型场景：
   *  - 网页端把「待核对」标成已失败 → 本机同步收敛为 failed，立刻释放本地队列锁；
   *  - 网页端手动回填公开链接 → 本机同步收敛为 success 并写入 url，停止继续审核轮询；
   *  - 网页端对旧任务点了「重试」（云端回到 queued）→ 本机旧的未终态行收敛为 failed，放行新轮次执行。
   */
  reconcileFromCloud(
    id: number,
    input: { status: 'success' | 'failed' | 'canceled'; url?: string | null; error?: string | null; phase?: string },
  ): Distribution | undefined {
    const d = this.get(id)
    if (!d) return undefined
    const nextUrl = input.url?.trim() || d.url || null
    const alreadyMatched =
      d.status === input.status &&
      (input.status !== 'success' || !input.url || d.url === nextUrl)
    if (alreadyMatched) return d
    if (d.attemptId) {
      this.closeHandoff(d.attemptId)
    }
    const now = Date.now()
    const updated = getSqlite().transaction(() => {
      const done = getDb()
        .update(distributions)
        .set({
          status: input.status,
          resultSource: input.status === 'success' ? 'manual_confirmed' : d.resultSource,
          confirmedAt: d.confirmedAt ?? now,
          finishedAt: d.finishedAt ?? now,
          ownerPid: null,
          instruction: null,
          phase: input.phase ?? '主站已同步',
          publishedAt: input.status === 'success' ? (d.publishedAt ?? now) : d.publishedAt,
          url: input.status === 'success' ? nextUrl : d.url,
          error: input.status === 'success' ? null : (input.error ?? d.error ?? '已在主站更新状态'),
          errorCode: null,
        })
        .where(eq(distributions.id, id))
        .returning()
        .get()
      if (done && input.status === 'success') articleService.markPublished(d.articleId)
      return done
    })()
    if (updated) {
      this.push(id)
      this.nudgeQueue()
    }
    return updated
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
      const semiAuto = mode === 'auto' && Boolean(spec.semiAutoPublish)
      if (mode==='auto') {
        const errors=validateFor(article,account.platform as PlatformKey)
          .filter(msg => !(semiAuto && msg.includes('封面')))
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
      const payload=adapt(article,account.platform as PlatformKey)
      if (!payload.author && account.nickname) payload.author = account.nickname
      let initialWechatQr: { qrDataUrl: string | null; hint: string | null; blockedReason: string | null } = {
        qrDataUrl: null,
        hint: null,
        blockedReason: null,
      }
      const result=await runtime.run(async()=>{
        runtime.phase('打开创作页')
        const editor=await resolveEditorUrl(win,spec,m=>runtime.phase(m),payload.format)
        runtime.assertActive();await safeLoadURL(win, editor, {
          onRedirectAbort: (landed) => logger.info('dispatch', `#${id} 创作页重定向中断初始导航，已落定至 ${landed}`),
        })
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
        const opts={operation:runtime,onLog:(message:string)=>{runtime.phase(message);logger.info('dispatch',`#${id} ${message}`)}}
        if(mode==='auto' && !semiAuto)return publish(win,spec,payload,opts)
        if(mode==='probe') {
          probe=await probePublish(win,spec,payload,{...opts,...options});return {}
        }
        await fillEditor(win,spec,payload,{...opts,softCover:true})
        if (semiAuto && spec.key === 'gongzhonghao') {
          runtime.phase('正在唤起管理员扫码确认')
          initialWechatQr = await triggerWechatPublishAndCaptureQr(win, opts.onLog).catch(() => ({
            qrDataUrl: null,
            hint: null,
            blockedReason: null,
          }))
        }
        return {}
      })
      runtime.assertActive()
      if(mode!=='auto' || semiAuto) {
        const isScanHandoff = Boolean(spec.semiAutoPublish) && mode !== 'probe'
        const hasQr = Boolean(initialWechatQr.qrDataUrl)
        const manualInstruction = isScanHandoff
          ? hasQr
            ? '标题、作者、排版正文、摘要与封面已自动填好，请直接扫描主站页面展示的管理员二维码确认发表；扫码后将自动识别完成并回填链接。'
            : initialWechatQr.blockedReason
              ? `内容已自动填好，但微信发表前提示「${initialWechatQr.blockedReason}」，请在弹出的窗口中核对后点击「发表」扫码完成。`
              : '标题、作者、排版正文、摘要与封面已自动填好，请在弹出的窗口中确认并点击「发表」扫码完成；发表后将自动识别并回填链接。'
          : '请在原窗口完成操作，再明确确认发布结果；本任务不会自动执行。'
        const changed=this.owned(a,{
          status:runtime.submitted?'needs_review':'awaiting_manual',
          handedOffAt:Date.now(),
          phase: isScanHandoff ? (hasQr ? '待管理员扫码确认' : '待扫码发表') : '等待人工确认',
          instruction: manualInstruction,
          ownerPid:process.pid,
        })
        if(changed){
          this.handoffs.set(a.token,raw)
          runtime.dispose()
          handoff=true
          if (hasQr && initialWechatQr.qrDataUrl) {
            this.setManualQr(id, { dataUrl: initialWechatQr.qrDataUrl, hint: initialWechatQr.hint })
          }
          if (isScanHandoff && typeof (raw as unknown as { setTitle?: (t: string) => void }).setTitle === 'function') {
            try { raw.setTitle(`${spec.name} · ${hasQr ? '已弹出管理员扫码确认，可在主站或本窗口直接扫码' : '内容已填好，请确认后点击「发表」扫码完成'}`) } catch { /* ignore */ }
          }
          sessionManager.revealAttemptWindow(a.token,raw)
          if (isScanHandoff) {
            this.watchSemiAutoCompletion(id, a.token, raw, d.accountId, d.articleId, article.title, d.startedAt ?? Date.now(), spec)
          }
        }
        this.push(id)
        return {distribution:changed??this.required(id),probe}
      }
      /**
       * 存下来的必须是已生效的公开文章地址，不能是引导页或审核中的 404 链接。
       *
       * 若执行器已明确判定 `pendingReview`（如 CSDN 提示「正在审核中」且公开页 404），
       * 或未能取得有效文章地址，则把本地记录落为 `pending_review`（平台审核中），
       * 不提前标为成功；等后台巡检确认审核通过并校验公开链接生效后再转 `success`，
       * 若平台审核未通过则转 `failed` 并提醒用户。
       */
      const pendingReview = Boolean(result.pendingReview)
      let publishedUrl = pendingReview ? null : (result.url ?? null)
      if (!pendingReview && (!publishedUrl || !isArticleUrl(d.platform, publishedUrl))) {
        const found = await publishedContentService
          .findUrlByTitle(d.accountId, article.title, { afterMs: d.startedAt ?? Date.now() })
          .catch(() => null)
        publishedUrl = found ?? null
      }
      if (pendingReview || !publishedUrl) {
        const waiting = this.owned(a, {
          status: 'pending_review',
          resultSource: 'automatic',
          publishedAt: null,
          finishedAt: Date.now(),
          url: null,
          error: null,
          errorCode: null,
          phase: '平台审核中',
          instruction: result.reviewNote ?? '已提交至平台，等待审核通过后自动获取公开链接',
          ownerPid: null,
        })
        this.scheduleLinkRetry(id, d.accountId, article.title, d.startedAt ?? Date.now())
        this.push(id)
        return { distribution: waiting ?? this.required(id), probe }
      }
      const done=getSqlite().transaction(()=>{
        const row=this.owned(a,{status:'success',resultSource:'automatic',publishedAt:Date.now(),finishedAt:Date.now(),
          url:publishedUrl,error:null,errorCode:null,phase:'发布完成',ownerPid:null})
        if(row)articleService.markPublished(d.articleId)
        return row
      })()
      this.push(id)
      return {distribution:done??this.required(id),probe}
    } catch(error) {
      const current=this.required(id)
      const sent=current.submissionDisposition==='possibly_sent'
      // 可能已经提交到平台时，窗口不能销毁：先尝试自动核实是否其实已经发出去了（避免超时误报打扰用户）
      if(sent) a.runtime?.dispose()
      else if(a.runtime) this.stopWindow(a,'执行结束或失败')

      if (sent) {
        const autoVerifiedUrl = await this.tryAutoVerifyPublished(current, a.win).catch(() => null)
        if (autoVerifiedUrl) {
          logger.info('dispatch', `#${id} 提交后遇异常但自动核实已发布 url=${autoVerifiedUrl}`)
          const done = getSqlite().transaction(() => {
            const row = this.owned(a, {
              status: 'success',
              resultSource: 'automatic',
              publishedAt: Date.now(),
              finishedAt: Date.now(),
              url: autoVerifiedUrl,
              error: null,
              errorCode: null,
              phase: '自动核实已发布',
              ownerPid: null,
            })
            if (row) articleService.markPublished(current.articleId)
            return row
          })()
          this.push(id)
          return { distribution: done ?? this.required(id), probe }
        }
      }

      const message=error instanceof Error?error.message:String(error)
      const code=typeof(error as {code?:unknown})?.code==='string' ? (error as {code:string}).code : 'execution_failed'
      const changed=this.owned(a,{status:sent?'needs_review':'failed',error:sent?`${message}；平台可能已收到投稿，可点击「自动核实」确认或人工处理`:message,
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
    // 启动 45 秒后先补一次重启前遗留的审核期文章链接，之后每 10 分钟巡检一次
    this.backfillStartupTimer=setTimeout(()=>{
      void this.backfillMissingUrls().catch(e => logger.warn('dispatch', '启动补链巡检失败', e instanceof Error ? e.message : String(e)))
    },45_000)
    this.backfillStartupTimer.unref?.()
    this.backfillTimer=setInterval(()=>{
      void this.backfillMissingUrls().catch(e => logger.warn('dispatch', '定时补链巡检失败', e instanceof Error ? e.message : String(e)))
    },10 * 60_000)
    this.backfillTimer.unref?.()
  }
  stopScheduler():void {
    if(this.timer)clearInterval(this.timer);this.timer=undefined
    if(this.backfillStartupTimer)clearTimeout(this.backfillStartupTimer);this.backfillStartupTimer=undefined
    if(this.backfillTimer)clearInterval(this.backfillTimer);this.backfillTimer=undefined
  }
}
export const dispatchService=new DispatchService()
