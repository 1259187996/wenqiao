import type { BrowserWindow } from 'electron'
import type { Account } from '../db/schema'
import { logger } from '../utils/logger'
import { attachLoginDiagnostics } from './login-diagnostics'
import { blockWechatLocalClientProbe } from './wechat-login-guard'
import { installUrlBar } from './url-bar'

/**
 * 惰性取 electron。服务层在纯 Node（MCP 独立模式 / 冒烟测试）下也要能加载，
 * 真正开窗口时才需要 electron 运行时。
 */
const NOT_IN_ELECTRON = '当前不在 Electron 环境中，无法打开浏览器窗口/执行发布。请先启动桌面客户端。'

function electronOrThrow(): typeof import('electron') {
  let mod: unknown
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    mod = require('electron')
  } catch {
    throw new Error(NOT_IN_ELECTRON)
  }
  // 纯 Node 里 require('electron') 返回的是可执行文件路径字符串，不是模块对象
  if (typeof mod !== 'object' || mod === null) throw new Error(NOT_IN_ELECTRON)
  const m = mod as Record<string, unknown>
  if (typeof m.BrowserWindow !== 'function') throw new Error(NOT_IN_ELECTRON)
  return mod as typeof import('electron')
}

const CHROME_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'

/**
 * 让地址栏跟着「窗口变得可见」这件事走。
 *
 * ⚠️ 2026-11-27：地址栏原本只在 `openLogin` / `revealWorker` / `revealAttemptWindow`
 *    这三处装。但自动化发布过程中 `realClick` 会先把隐藏窗口 `show()` 出来（不显示就点不中），
 *    于是用户在最需要看地址的那一类窗口上——发布时弹出来的平台页面——恰恰看不到地址栏。
 *    这里把安装挂到 `show` 事件上：任何窗口只要被显示出来，就一定带地址栏。
 */
function installUrlBarOnShow(win: BrowserWindow): void {
  win.on('show', () => installUrlBar(win))
}

/**
 * 多账号会话管理。
 *
 * 核心：每个账号一个独立的 session partition（persist:acct_<id>），
 * 这样 Cookie / localStorage 天然隔离，多个同平台账号可同时在线。
 */
class SessionManager {
  /** accountId → 后台隐藏窗口（用于自动化发布） */
  private workers = new Map<number, BrowserWindow>()
  /** accountId → 登录窗（展示给用户扫码） */
  private loginWins = new Map<number, BrowserWindow>()
  /** attemptId → dedicated page; account checks/login never navigate this window. */
  private attemptWins = new Map<string, { window: BrowserWindow; accountId: number }>()
  /**
   * accountId → 正在使用该后台窗口的操作数。
   *
   * 巡检每轮串行给每个账号开一个 1440×900 的隐藏窗口，这些窗口各自带一个渲染进程。
   * 一个十几号账号的客户端实测能涨到 23 个进程 / 5.7 GB 常驻内存，
   * 关掉主窗口后还继续占着（见 releaseIdleWorkers 的说明）。
   * 所以巡检结束后要回收；回收前必须确认没有别的操作正用着这个窗口，
   * 否则会把用户手动点的「校验登录态」打断在页面导航中间。
   */
  private workersInUse = new Map<number, number>()

  createAttemptWindow(account: Account, attemptId: string): BrowserWindow {
    const existing = this.attemptWins.get(attemptId)
    if (existing && !existing.window.isDestroyed()) throw new Error(`任务窗口已存在：${attemptId}`)
    const { BrowserWindow } = electronOrThrow()
    const win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 900,
      webPreferences: {
        partition: this.partitionOf(account.id),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })
    win.webContents.setUserAgent(CHROME_UA)
    this.guardWechatProbes(account, win)
    installUrlBarOnShow(win)
    this.attemptWins.set(attemptId, { window: win, accountId: account.id })
    win.on('closed', () => {
      if (this.attemptWins.get(attemptId)?.window === win) this.attemptWins.delete(attemptId)
    })
    return win
  }

  revealAttemptWindow(attemptId: string, expected?: BrowserWindow): boolean {
    const win = this.attemptWins.get(attemptId)?.window
    if (!win || (expected && win !== expected) || win.isDestroyed()) return false
    installUrlBar(win)
    if (!win.isVisible()) win.show()
    win.focus()
    return true
  }

  closeAttemptWindow(attemptId: string, expected: BrowserWindow): void {
    if (this.attemptWins.get(attemptId)?.window !== expected) return
    if (!expected.isDestroyed()) expected.destroy()
    if (this.attemptWins.get(attemptId)?.window === expected) this.attemptWins.delete(attemptId)
  }

  partitionOf(accountId: number): string {
    return `persist:acct_${accountId}`
  }

  /**
   * 公众号登录页会先探测本机是否装了微信客户端（连本机 13013–13015 / 14013–14015 端口），
   * 探测在本机代理环境下每次都要挂几秒，二维码因此被压到 40 秒后才出现。
   * 详见 platform/wechat-login-guard.ts。只对公众号账号的会话装这一层。
   */
  private guardWechatProbes(account: Account, win: BrowserWindow): void {
    if (account.platform !== 'gongzhonghao') return
    blockWechatLocalClientProbe(win.webContents.session, (message) =>
      logger.info('account', `account=${account.id} ${message}`),
    )
  }

  /** 取（或创建）该账号的后台窗口 */
  ensureWorker(account: Account): BrowserWindow {
    const exist = this.workers.get(account.id)
    if (exist && !exist.isDestroyed()) return exist

    const partition = this.partitionOf(account.id)
    const { BrowserWindow } = electronOrThrow()
    const win = new BrowserWindow({
      show: false,
      width: 1440,
      height: 900,
      webPreferences: {
        partition,
        // 自动化场景通常需要关闭沙箱限制；若平台允许可保持 true 更安全
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    })
    // 伪装成普通 Chrome，降低被判定为自动化的概率
    win.webContents.setUserAgent(CHROME_UA)
    this.guardWechatProbes(account, win)
    installUrlBarOnShow(win)
    this.workers.set(account.id, win)
    return win
  }

  /** 把后台窗口显示到前台，供人工确认或手动点发布 */
  revealWorker(account: Account): BrowserWindow {
    const win = this.ensureWorker(account)
    installUrlBar(win)
    if (!win.isDestroyed()) {
      if (!win.isVisible()) win.show()
      win.focus()
    }
    return win
  }

  /**
   * 借一个后台窗口，并把它标记为「正在使用」。
   *
   * 用完必须调 `releaseHolder`，否则窗口不会被回收。用 `withWorker` 更省心。
   */
  acquire(account: Account): BrowserWindow {
    const win = this.ensureWorker(account)
    this.workersInUse.set(account.id, (this.workersInUse.get(account.id) ?? 0) + 1)
    return win
  }

  /**
   * 归还借用的后台窗口，无人再用时销毁。
   *
   * `keep` 为真表示这段操作把窗口交给了人（例如「打开人工窗口」），
   * 那时不能回收，否则用户盯着的页面会当场消失。
   */
  releaseHolder(accountId: number, keep = false): void {
    const left = (this.workersInUse.get(accountId) ?? 1) - 1
    if (left > 0) {
      this.workersInUse.set(accountId, left)
      return
    }
    this.workersInUse.delete(accountId)
    if (!keep) this.releaseWorker(accountId)
  }

  /** 借用后台窗口跑一段自动化，结束后按需回收 */
  async withWorker<T>(account: Account, run: (win: BrowserWindow) => Promise<T>, opts: { keep?: boolean } = {}): Promise<T> {
    const win = this.acquire(account)
    try {
      return await run(win)
    } finally {
      this.releaseHolder(account.id, opts.keep)
    }
  }

  /** 销毁某账号的后台窗口（幂等；只删自己记录的那个） */
  releaseWorker(accountId: number): void {
    if ((this.workersInUse.get(accountId) ?? 0) > 0) return
    const win = this.workers.get(accountId)
    if (win && !win.isDestroyed() && win.isVisible()) return // 用户正看着它（人工发布），不能收
    this.workers.delete(accountId)
    if (win && !win.isDestroyed()) win.destroy()
  }

  /**
   * 回收所有空闲的后台窗口。
   *
   * 巡检是这些窗口的唯一常驻来源：跑完一轮就没人需要它们了。
   * 不回收的话它们会一直活到进程退出，而窗口本身是隐藏的，
   * 用户从界面上完全看不出是它占着内存 —— 只会觉得「电脑越来越卡、莫名其妙闪退」。
   */
  releaseIdleWorkers(): number {
    let released = 0
    for (const id of [...this.workers.keys()]) {
      if (this.attemptWins.size > 0) {
        // 有发布/人工窗口在跑：它可能正和同名账号共用 partition，保守起见先不动。
        const busy = [...this.attemptWins.values()].some((e) => e.accountId === id)
        if (busy) continue
      }
      if ((this.workersInUse.get(id) ?? 0) > 0) continue
      const win = this.workers.get(id)
      if (!win || win.isDestroyed()) {
        this.workers.delete(id)
        continue
      }
      if (win.isVisible()) continue // 用户正看着它（人工发布），不能收
      this.workers.delete(id)
      win.destroy()
      released += 1
    }
    return released
  }

  /** 打开登录窗，用户扫码后关闭 */
  openLogin(account: Account, loginUrl: string): BrowserWindow {
    const { app, BrowserWindow } = electronOrThrow()
    const bringToFront = (w: BrowserWindow) => {
      try {
        if (w.isMinimized()) w.restore()
        // Windows 前台锁会阻止后台 Electron 进程直接把新窗口置顶到浏览器上方；
        // 短暂开启 alwaysOnTop 再释放，可稳定把扫码登录窗弹到主站浏览器前面。
        if (process.platform === 'win32') {
          w.setAlwaysOnTop(true, 'pop-up-menu')
        }
        w.show()
        w.moveTop()
        w.focus()
        if (process.platform === 'darwin') {
          app.focus({ steal: true })
        }
        if (process.platform === 'win32') {
          const release = setTimeout(() => {
            try {
              if (!w.isDestroyed()) w.setAlwaysOnTop(false)
            } catch {
              /* ignore */
            }
          }, 800)
          release.unref?.()
        }
      } catch {
        /* ignore */
      }
    }
    const exist = this.loginWins.get(account.id)
    if (exist && !exist.isDestroyed()) {
      bringToFront(exist)
      return exist
    }
    const win = new BrowserWindow({
      show: true,
      width: 1100,
      height: 760,
      title: `绑定 ${account.platform}`,
      webPreferences: {
        partition: this.partitionOf(account.id),
        sandbox: false,
        contextIsolation: true,
        nodeIntegration: false,
      },
    })
    bringToFront(win)
    if (typeof win.once === 'function') win.once('ready-to-show', () => bringToFront(win))
    win.webContents.setUserAgent(CHROME_UA)
    this.guardWechatProbes(account, win)
    installUrlBar(win)
    /**
     * 登录窗的现场必须能在日志里复现：用户看到的是「一直转圈、二维码不出来、扫码没反应」，
     * 而之前的日志在 openLogin 之后是空白的，完全没法判断是网络、是页面脚本、还是被我们
     * 自己的注入搞坏了。诊断只读，不改页面行为。
     */
    const diagnostics = attachLoginDiagnostics(win, win.webContents.session, `account=${account.id} ${account.platform}`)
    // Navigation is asynchronous; the login monitor retries until the header is rendered.
    void win.loadURL(loginUrl).catch(() => {})
    win.on('closed', () => {
      diagnostics.detach()
      if (this.loginWins.get(account.id) === win) this.loginWins.delete(account.id)
    })
    this.loginWins.set(account.id, win)
    return win
  }

  /** 导出某账号的 Cookie（用于排查，不落库明文） */
  async cookieCount(accountId: number): Promise<number> {
    const { session } = electronOrThrow()
    const s = session.fromPartition(this.partitionOf(accountId))
    return (await s.cookies.get({})).length
  }

  /**
   * 强制把 Cookie 刷到磁盘。
   *
   * ⚠️ 登录成功后立即刷盘很关键：Electron 默认延迟写入，进程被强杀
   *    （任务管理器结束 / 崩溃）时内存里的登录态会丢，表现为
   *    「明明扫码登录过，重启后又变未登录」。
   *
   * ⚠️ 网易号（*.163.com）默认下发大量无过期时间的 session-only cookie（session=true），
   *    Chromium 的 flushStore 不会把 session cookie 落盘，导致客户端一重启登录态必掉。
   *    这里把 163.com 的 session cookie 转为 14 天持久化 cookie 再刷盘，避免重启掉线。
   */
  async flushCookies(accountId: number): Promise<void> {
    try {
      const { session } = electronOrThrow()
      const s = session.fromPartition(this.partitionOf(accountId))
      const all = await s.cookies.get({})
      const expireAt = Math.floor(Date.now() / 1000) + 14 * 86400
      for (const c of all) {
        if (!c.session || !c.domain || !/(^|\.)163\.com$/i.test(c.domain)) continue
        const host = c.domain.replace(/^\./, '')
        const url = `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`
        try {
          await s.cookies.set({
            url,
            name: c.name,
            value: c.value,
            ...(c.hostOnly ? {} : { domain: c.domain }),
            path: c.path || '/',
            secure: Boolean(c.secure),
            httpOnly: Boolean(c.httpOnly),
            sameSite: c.sameSite,
            expirationDate: expireAt,
          })
        } catch {
          /* 单条 cookie 写失败不影响其余 */
        }
      }
      await s.cookies.flushStore()
    } catch {
      /* 非 Electron 环境忽略 */
    }
  }

  /**
   * Close only the window whose profile was freshly captured, never a replacement.
   *
   * `close()` 会走页面的 beforeunload：平台常用它弹「确定离开？」确认框，
   * 或者干脆挂一个不返回的处理器，窗口就永远留在那里——用户看到的就是
   * 「扫完码了，登录窗没关」。所以给它一个短暂的机会体面关闭，超过就 destroy。
   */
  closeLogin(accountId: number, expected: BrowserWindow): void {
    if (this.loginWins.get(accountId) !== expected) return
    if (!expected.isDestroyed()) {
      expected.close()
      const timer = setTimeout(() => {
        if (!expected.isDestroyed()) expected.destroy()
      }, 1500)
      timer.unref?.()
    }
  }

  destroy(accountId: number) {
    const login = this.loginWins.get(accountId)
    if (login && !login.isDestroyed()) login.destroy()
    this.loginWins.delete(accountId)
    const w = this.workers.get(accountId)
    if (w && !w.isDestroyed()) w.destroy()
    this.workers.delete(accountId)
    for (const [attemptId, entry] of this.attemptWins) {
      if (entry.accountId === accountId) this.closeAttemptWindow(attemptId, entry.window)
    }
  }

  destroyAll() {
    for (const [attemptId, entry] of this.attemptWins) this.closeAttemptWindow(attemptId, entry.window)
    for (const id of new Set([...this.workers.keys(), ...this.loginWins.keys()])) this.destroy(id)
  }
}

export const sessionManager = new SessionManager()
