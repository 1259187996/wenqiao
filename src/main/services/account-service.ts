import { eq } from 'drizzle-orm'
import { getDb } from '../db'
import { accounts, type Account, type NewAccount } from '../db/schema'
import { SPECS } from '../platform/specs'
import { sessionManager } from '../platform/session-manager'
import { safeLoadURL } from '../platform/safe-load'
import { readAccountProfile, PROFILE_FALLBACK_URLS, type AccountProfile } from '../platform/profile'

const loginWaits = new Map<number, Promise<CheckResult>>()
const loginWindows = new Map<number, import('electron').BrowserWindow>()

/**
 * 把读到的资料收敛成可直接写库的补丁。
 *
 * `readAccountProfile` 允许只读到一半（比如昵称有了、头像还在懒加载），
 * 这里必须把空字符串滤掉——否则一次「头像没加载出来」会把之前存好的头像抹成空。
 */
function profilePatch(profile: AccountProfile | null): Partial<AccountProfile> {
  if (!profile) return {}
  const patch: Partial<AccountProfile> = {}
  if (profile.nickname) patch.nickname = profile.nickname
  if (profile.avatarUrl) patch.avatarUrl = profile.avatarUrl
  return patch
}
import {
  checkLogin,
  dumpScene,
  evalPage,
  pageSnippet,
  resolveEditorUrl,
  type SceneDump,
} from '../platform/executor'
import type { PlatformKey } from '../platform/types'
import { logger } from '../utils/logger'
import { emit } from '../hub/events'
import { toHubAccount } from '../hub/serialize'
import { accountCreate, accountPatch, type AccountPatch } from './account-validation'

export interface CheckResult {
  ok: boolean
  status: 'online' | 'offline'
  message?: string
  url?: string
  title?: string
  account?: Account
}

export const accountService = {
  list(): Account[] {
    return getDb().select().from(accounts).all()
  },

  get(id: number): Account | undefined {
    return getDb().select().from(accounts).where(eq(accounts.id, id)).get()
  },

  /** 新增账号：先落库（offline），再开登录窗扫码 */
  create(platform: PlatformKey, note?: string | null, tags?: string | null): Account {
    const input = accountCreate.parse({ platform, note, tags })
    const now = Date.now()
    const row: NewAccount = {
      platform,
      nickname: null,
      partition: '', // 插入后回填
      status: 'offline',
      lastCheckedAt: null,
      note: input.note ?? null,
      tags: input.tags ?? null,
      createdAt: now,
    }
    const acc = getDb().insert(accounts).values(row).returning().get()
    // partition 依赖自增 id
    const partition = sessionManager.partitionOf(acc.id)
    return getDb()
      .update(accounts)
      .set({ partition })
      .where(eq(accounts.id, acc.id))
      .returning()
      .get()
  },

  update(id: number, patch: AccountPatch): Account | undefined {
    const input = accountPatch.parse(patch)
    return getDb().update(accounts).set(input).where(eq(accounts.id, id)).returning().get()
  },

  remove(id: number): boolean {
    sessionManager.destroy(id)
    return getDb().delete(accounts).where(eq(accounts.id, id)).run().changes > 0
  },

  /** 打开该平台的登录页，让用户扫码 */
  openLogin(id: number): { ok: boolean; message?: string } {
    const acc = this.get(id)
    if (!acc) return { ok: false, message: '账号不存在' }
    const spec = SPECS[acc.platform as PlatformKey]
    if (!spec) return { ok: false, message: `未支持的平台：${acc.platform}` }
    try {
      sessionManager.openLogin(acc, spec.loginUrl)
      // Start immediately so create/login IPC and HTTP calls monitor without blocking their response.
      // 结果必须推给网页：网页点「添加账号」之后就停在「等待扫码」，
      // 只有这条推送能让它变成「已登录」。
      void this.waitForLogin(id)
        .then((result) => this.announceLogin(id, result))
        .catch((error) => logger.warn('account', `登录监测异常 account=${id}`, String(error)))
      logger.info('account', `打开登录窗 account=${id} platform=${acc.platform} url=${spec.loginUrl}`)
      return { ok: true }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      logger.error('account', `打开登录窗失败 account=${id}`, msg)
      return { ok: false, message: msg }
    }
  },

  /**
   * 扫码结束后把结果告诉网页。
   *
   * 放在这里而不是 `waitForLogin` 里，是因为等待的调用方有两类：网页发起的
   * （必须推送）和 IPC/HTTP 里顺手 `await` 的（返回值已经给了调用方）。推送
   * 只在账号真的存在时才发，防止「已删除」的账号又冒出一条事件。
   */
  announceLogin(id: number, result: CheckResult): void {
    const account = this.get(id)
    if (!account) return
    const payload = (): void => {
      const latest = this.get(id)
      if (!latest) return
      emit({ type: 'accounts.changed', data: { reason: 'login', account: toHubAccount(latest) } })
    }
    payload()
    /**
     * 补推一次。
     *
     * 网页那边把 SSE 事件存成单个 `lastEvent` state（`use-hub-connection.ts`），
     * 连续推送时后一条会覆盖前一条——心跳的 `ping` 就足以把这条登录结果挤掉，
     * 页面于是永远停在「未登录」。客户端无法改网页，但可以保证「至少有一条能落地」：
     * 隔一小会儿再发同一条，让它在下一轮渲染里被看到。
     *
     * 这是兜底，不是正确性依赖：网页修好事件队列后，这条重复推送只是幂等的一次覆盖。
     */
    const timer = setTimeout(payload, 1200)
    timer.unref?.()
    logger.info(
      'account',
      `登录结果已推送 account=${id} status=${result.status}`,
      result.message ?? '',
    )

    /**
     * 登录成功但资料没读到 → 稍后补一次巡检，把昵称/头像补齐后再推一次。
     *
     * 扫码登录常常停在平台首页（博客园停在 www.cnblogs.com），那里的头部跟后台
     * 不是同一套 DOM，读不到昵称头像。以前这条只推一次空资料，网页端就一直显示
     * 「昵称空白、头像空白」，而用户自己点一次「校验」就好了——差别只在有没有
     * 重新访问一次后台页。这里把那一步自动化。
     *
     * 延迟是为了避开登录刚结束、页面还在收尾的时刻；失败不影响登录态，只记日志。
     */
    if (result.status === 'online' && !account.nickname) {
      const retry = setTimeout(() => {
        void this.checkStatus(id)
          .then((checked) => {
            // 不回调 announceLogin：它会再排一次补取，昵称始终读不到时就成了循环。
            // 这里只把补齐后的状态推一次。
            if (checked.account?.nickname) payload()
          })
          .catch((e) => logger.warn('account', `登录后补齐资料失败 account=${id}`, String(e)))
      }, 4000)
      retry.unref?.()
    }
  },

  /** 校验登录态（后台窗口访问创作页判断） */
  async checkStatus(id: number): Promise<CheckResult> {
    const acc = this.get(id)
    if (!acc) return { ok: false, status: 'offline', message: '账号不存在' }
    const spec = SPECS[acc.platform as PlatformKey]
    if (!spec) return { ok: false, status: 'offline', message: `未支持的平台：${acc.platform}` }

    logger.info('account', `校验登录态 account=${id} platform=${acc.platform} 目标=${spec.editorUrl}`)

    let win
    try {
      win = sessionManager.ensureWorker(acc)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      logger.error('account', `创建后台窗口失败 account=${id}`, msg)
      return { ok: false, status: 'offline', message: msg }
    }

    try {
      // cookie 数量是判断「登录态丢了」还是「cookie 在但被平台拒绝」的关键分水岭
      const cookieCount = await sessionManager.cookieCount(id).catch(() => -1)

      // 每次校验都强制重新导航，避免复用上次的陈旧页面。
      // 公众号等平台要先访问首页取 token，否则编辑器页会因缺 token 显示「请重新登录」。
      const target = await resolveEditorUrl(win, spec, (m) =>
        logger.info('account', `account=${id} ${m}`),
      )
      logger.info('account', `加载创作页 account=${id}`, target)
      await safeLoadURL(win, target)

      let url = win.webContents.getURL()
      let title = win.webContents.getTitle()
      logger.info(
        'account',
        `页面就绪 account=${id} cookie数=${cookieCount} url=${url} title=${title}`,
      )

      let state = await checkLogin(win, spec)
      logger.info('account', `判定结果 account=${id} online=${state.online}`, state.reason)

      let profile = state.reason !== 'login-page' ? await readAccountProfile(win, spec) : null
      // loadURL resolves before React/Vue finishes rendering the account header.
      // Retry on this page only; never carry a profile across a redirect/logout.
      const profileDeadline = Date.now() + 3000
      while (!profile && state.reason !== 'login-page' && Date.now() < profileDeadline) {
        if (win.isDestroyed() || win.webContents.getURL() !== url) break
        await new Promise((resolve) => setTimeout(resolve, 400))
        if (win.isDestroyed() || win.webContents.getURL() !== url) break
        profile = await readAccountProfile(win, spec)
      }
      const fallbackUrl = PROFILE_FALLBACK_URLS[spec.key]
      if (!profile && state.online && fallbackUrl && !win.isDestroyed() && win.webContents.getURL() === url) {
        try {
          logger.info('account', `创作页无完整资料，读取账号首页 account=${id} platform=${acc.platform}`)
          await safeLoadURL(win, fallbackUrl)
          const fallbackPage = win.webContents.getURL()
          const deadline = Date.now() + 3000
          do {
            profile = await readAccountProfile(win, spec)
            if (profile || win.isDestroyed() || win.webContents.getURL() !== fallbackPage) break
            await new Promise((resolve) => setTimeout(resolve, 400))
          } while (Date.now() < deadline)
          url = win.webContents.getURL()
          title = win.webContents.getTitle()
          state = await checkLogin(win, spec)
          if (state.reason === 'login-page') profile = null
        } catch (e) {
          logger.warn('account', `账号资料读取失败 account=${id}`, e instanceof Error ? e.message : String(e))
        }
      }
      /**
       * 读到资料就认为已登录，除非命中登录页特征。
       *
       * 有些平台的创作页不命中 loggedIn 特征，却能在头部读到真实昵称（知乎的
       * settings/profile 就是这样），这条兜底是给它们用的。
       *
       * ⚠️ 曾经在这里按昵称识别「游客态」（以为「小红薯6B01EA86」是系统分配的
       *    游客名），那是错的：那是真实账号的昵称，它有完整的粉丝数/获赞数。
       *    按昵称判会把正常登录的账号判成未登录，扫码窗永不关闭。
       *    游客态改用平台自己的判据表达（见 specs 的 loggedIn）。
       */
      if (profile && state.reason !== 'login-page') {
        state.online = true
        logger.info('account', `账号资料已更新 account=${id} platform=${acc.platform}`)
      } else if (!profile && state.online) {
        logger.info('account', `已登录但未读取到完整账号资料 account=${id} platform=${acc.platform}`)
      }
      const updated = this.update(id, {
        ...profilePatch(profile),
        status: state.online ? 'online' : 'offline',
        lastCheckedAt: Date.now(),
      })

      // 未登录时抓一段页面文本，判断是被挡在登录页还是验证码页
      let hint = ''
      if (!state.online) {
        const snip = await pageSnippet(win)
        if (snip) hint = ` 页面内容：${snip}`
        // 按钮文案是判断「卡在哪一步」的关键：有扫码区=真没登录，有发布按钮=只是 selector 没配好
        await dumpScene(win, (m) => logger.warn('account', `未登录现场 account=${id}`, m), '未登录现场')
      }

      return {
        ok: state.online,
        status: state.online ? 'online' : 'offline',
        // 未登录时必须把「实际落到哪个页面」回传，否则只能看到 offline 无从下手
        message: state.online
          ? '已登录'
          : `未登录。当前页面：${url}${title ? `（${title}）` : ''}。${hint} 若停留在登录页，请点「重新登录」扫码。`,
        url,
        title,
        account: updated,
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      logger.error('account', `校验异常 account=${id}`, msg)
      const updated = this.update(id, { status: 'offline', lastCheckedAt: Date.now() })
      return { ok: false, status: 'offline', message: `校验失败：${msg}`, account: updated }
    } finally {
      /**
       * 校验用完就把后台窗口收掉。
       *
       * 这个窗口是隐藏的 1440×900 页面，每个都带一个独立渲染进程。巡检每轮给
       * 每个账号开一个且从不停留回收，十几个账号实测能干到 23 个进程 / 5.7 GB，
       * 关掉主窗口后依然常驻 —— 用户看到的是「电脑越来越卡」和「莫名其妙闪退」。
       * 回收是安全的：下次校验会重新 ensureWorker，partition 里的 Cookie 不受影响。
       */
      sessionManager.releaseWorker(id)
    }
  },

  /**
   * 现场抓取：打开指定页面（默认该平台的取 token 页 / 创作页），
   * 把 URL、标题、可见文本、按钮文案原样带回来。
   *
   * 排查「明明登录了却判未登录」「selector 配错了」时，这是最快的一手资料。
   */
  async inspect(id: number, url?: string, waitMs = 3000): Promise<SceneDump> {
    const acc = this.get(id)
    if (!acc) throw new Error('账号不存在')
    const spec = SPECS[acc.platform as PlatformKey]
    if (!spec) throw new Error(`未支持的平台：${acc.platform}`)

    const win = sessionManager.ensureWorker(acc)
    const target = url || spec.tokenUrl || spec.editorUrl
    logger.info('account', `现场抓取 account=${id} platform=${acc.platform} url=${target}`)
    try {
      await safeLoadURL(win, target)
      await new Promise((r) => setTimeout(r, waitMs))
      return await dumpScene(win, (m) => logger.info('account', `现场 account=${id} ${m}`), '现场', 600)
    } finally {
      sessionManager.releaseWorker(id)
    }
  },

  /** 在账号会话里执行 JS 查 DOM（诊断 selector 用） */
  async evalDom(id: number, code: string, url?: string, waitMs = 3000): Promise<unknown> {
    const acc = this.get(id)
    if (!acc) throw new Error('账号不存在')
    const spec = SPECS[acc.platform as PlatformKey]
    if (!spec) throw new Error(`未支持的平台：${acc.platform}`)

    const win = sessionManager.ensureWorker(acc)
    try {
      if (url) {
        await safeLoadURL(win, url)
        await new Promise((r) => setTimeout(r, waitMs))
      }
      logger.info('account', `DOM 查询 account=${id} code=${code.slice(0, 120)}`)
      return await evalPage(win, code)
    } finally {
      sessionManager.releaseWorker(id)
    }
  },

  /**
   * 打开登录窗并等待扫码完成（默认 3 分钟）。
   *
   * 为什么要等而不是让用户自己点校验：扫码后到 cookie 落盘之间有时间差，
   * 用户常常「刚扫完就点校验」，结果判成未登录——体验上像是登录没生效。
   * 这里轮询登录窗的 URL/登录特征，一命中就立刻刷盘并标记 online。
   */
  waitForLogin(id: number, timeoutMs = 180000): Promise<CheckResult> {
    const pending = loginWaits.get(id)
    const existingWin = loginWindows.get(id)
    /**
     * 只有「上一次等待还在跑，且它盯着的那个窗口还活着」才复用。
     *
     * 之前只看 `pending` 是否存在：一次登录失败（窗口被关或超时）后，
     * 用户再点「登录」，拿到的还是那条早已结束的 Promise，于是一个新窗口
     * 都不开——表现就是「点了没反应 / 窗口一直不出现」。
     * 窗口已销毁说明这一轮等待已经没有意义，必须重新开始。
     */
    if (pending && existingWin && !existingWin.isDestroyed()) return pending
    if (pending) loginWaits.delete(id)
    const task = this.monitorLogin(id, timeoutMs)
    loginWaits.set(id, task)
    void task.finally(() => {
      if (loginWaits.get(id) === task) {
        loginWaits.delete(id)
        loginWindows.delete(id)
      }
    }).catch(() => {})
    return task
  },

  async monitorLogin(id: number, timeoutMs: number): Promise<CheckResult> {
    const acc = this.get(id)
    if (!acc) return { ok: false, status: 'offline', message: '账号不存在' }
    const spec = SPECS[acc.platform as PlatformKey]
    if (!spec) return { ok: false, status: 'offline', message: `未支持的平台：${acc.platform}` }

    let win
    try {
      win = sessionManager.openLogin(acc, spec.loginUrl)
      loginWindows.set(id, win)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      logger.error('account', `打开登录窗失败 account=${id}`, msg)
      return { ok: false, status: 'offline', message: msg }
    }

    logger.info('account', `等待扫码登录 account=${id} platform=${acc.platform} 超时=${timeoutMs}ms`)
    const deadline = Date.now() + timeoutMs
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

    let online = false
    let profileFallbackTried = false
    /**
     * 已经判定登录成功、但昵称/头像还没读到（搜狐号、公众号的头像区异步渲染），
     * 从这里开始给资料读取一个独立的宽限期。
     *
     * 以前这种情况走的是 `continue` 空转：状态明明已经 online，却一直等满
     * 3 分钟扫码超时，最后被判成 offline 并推给网页——表现就是「扫码成功了，
     * 网页还是未登录」。宽限期用完就按「已登录、资料稍后补」收尾。
     */
    const PROFILE_GRACE_MS = 8000
    let onlineSince: number | null = null

    /** 登录已确认：落盘、关窗、收工。资料齐不齐都不影响登录态。 */
    const finishOnline = async (url: string, profile: AccountProfile | null, message: string): Promise<CheckResult> => {
      await sessionManager.flushCookies(id)
      const updated = this.update(id, { ...profilePatch(profile), status: 'online', lastCheckedAt: Date.now() })
      if (win.isDestroyed()) return { ok: true, status: 'online', message, url, account: updated }
      sessionManager.closeLogin(id, win)
      logger.info('account', `登录完成 account=${id} url=${url}`, profile ? '' : '（昵称/头像待下次巡检补齐）')
      return { ok: true, status: 'online', message, url, account: updated }
    }

    while (Date.now() < deadline) {
      await sleep(Math.min(500, Math.max(1, deadline - Date.now())))
      if (loginWindows.get(id) !== win) return { ok: false, status: 'offline', message: '登录窗口已替换' }
      if (!this.get(id)) return { ok: false, status: 'offline', message: '账号已删除' }
      if (win.isDestroyed()) {
        const updated = this.update(id, { status: online ? 'online' : 'offline', lastCheckedAt: Date.now() })
        return { ok: online, status: online ? 'online' : 'offline', message: online ? '已登录，资料未完整读取，登录窗已关闭' : '登录窗已关闭，未完成扫码', account: updated }
      }
      if ((win.webContents.isLoadingMainFrame?.() ?? win.webContents.isLoading?.())) continue
      const url = win.webContents.getURL()
      try {
        const state = await checkLogin(win, spec)
        // Login-page guards always win, including token-like query strings on logout pages.
        const profile = state.reason !== 'login-page' ? await readAccountProfile(win, spec) : null
        /**
         * 判定顺序：`checkLogin` 明确说在线 → 在线；读到了资料 → 也算在线。
         *
         * 保留 profile 兜底是因为有些平台的创作页确实不命中 loggedIn 特征，
         * 却能在头部读到真实昵称（知乎的 settings/profile 就是这样）。
         *
         * ⚠️ 别在这里按昵称猜「游客态」。曾经以为「小红薯6B01EA86」是系统分配的
         *    游客名，其实是真实账号的昵称（它有完整的粉丝数/获赞数）。按昵称判会把
         *    正常登录的账号判成未登录，扫码窗永远不关。游客态要由平台自己的
         *    `loggedIn` 判据表达，见 specs 注释。
         */
        online = state.online || !!profile || !!(spec.tokenUrl && /[?&]token=(\d+)/.test(url))
        if (!online) { onlineSince = null; continue }
        if (win.isDestroyed() || !this.get(id)) continue
        if (win.webContents.getURL() !== url || (win.webContents.isLoadingMainFrame?.() ?? win.webContents.isLoading?.())) continue
        // 一确认登录就先落盘并推送，别让「资料没读到」把登录态一起扣下来。
        const updated = this.update(id, { ...profilePatch(profile), status: 'online', lastCheckedAt: Date.now() })
        if (!profile || !updated) {
          const fallbackUrl = PROFILE_FALLBACK_URLS[spec.key]
          if (updated && fallbackUrl && !profileFallbackTried && Date.now() < deadline) {
            profileFallbackTried = true
            await safeLoadURL(win, fallbackUrl)
          }
          if (onlineSince === null) onlineSince = Date.now()
          if (Date.now() - onlineSince < PROFILE_GRACE_MS) continue
          // 宽限期到：登录态是确定的，资料留空，照常关窗收尾。
          return await finishOnline(url, profile, '登录成功，昵称/头像将在下次巡检时补齐')
        }
        return await finishOnline(url, profile, '登录成功')
      } catch {
        // Frame swaps during SPA navigation are expected; read again after the next load.
      }
    }

    if (!this.get(id)) return { ok: false, status: 'offline', message: '账号已删除' }
    if (online) {
      // 超时但已经确认过登录：同样关窗，不能把窗口留给用户自己关。
      const url = win.isDestroyed() ? '' : win.webContents.getURL()
      return await finishOnline(url, null, '登录成功，昵称/头像将在下次巡检时补齐')
    }
    if (win.isDestroyed()) return { ok: false, status: 'offline', message: '登录窗已关闭' }

    const scene = await dumpScene(
      win,
      (m) => logger.warn('account', `扫码超时现场 account=${id} ${m}`),
      '扫码超时',
    )
    this.update(id, { status: 'offline', lastCheckedAt: Date.now() })
    return {
      ok: false,
      status: 'offline',
      message: `等待扫码超时，当前停在 ${scene.url}。页面按钮：${scene.buttons.slice(0, 10).join('|') || '无'}`,
      url: scene.url,
    }
  },

  async checkAll(): Promise<CheckResult[]> {
    const out: CheckResult[] = []
    for (const acc of this.list()) {
      out.push(await this.checkStatus(acc.id))
    }
    return out
  },
}
