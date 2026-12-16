import { eq } from 'drizzle-orm'
import { getDb } from '../db'
import { accounts, settings } from '../db/schema'
import { accountService } from './account-service'
import { dispatchService } from './dispatch-service'
import { sessionManager } from '../platform/session-manager'
import { emit } from '../hub/events'
import { toHubAccount } from '../hub/serialize'
import { logger } from '../utils/logger'

/**
 * 登录态巡检。
 *
 * 平台登录态会过期（cookie 失效、异地登录、平台要求重新验证），
 * 而「过期」是静默的：不校验就不知道，直到真的排了计划才发现发不出去。
 * 所以按固定间隔在后台跑一遍 checkAll，状态有变化就立刻推给网页。
 */

const KEY_INTERVAL = 'accounts.check_interval_min'
const KEY_LAST_RUN = 'accounts.last_check_at'
const KEY_LAST_RESULT = 'accounts.last_check_summary'

/** 默认 10 分钟；0 表示关闭自动巡检 */
export const DEFAULT_INTERVAL_MIN = 10

function getSetting(key: string): string | null {
  const row = getDb().select().from(settings).where(eq(settings.key, key)).get()
  return row?.value ?? null
}

function setSetting(key: string, value: string): void {
  getDb()
    .insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run()
}

export interface LoginWatchState {
  enabled: boolean
  intervalMin: number
  lastRunAt: number | null
  lastSummary: string | null
}

export function getLoginWatchState(): LoginWatchState {
  const raw = Number(getSetting(KEY_INTERVAL) ?? DEFAULT_INTERVAL_MIN)
  const intervalMin = Number.isFinite(raw) && raw >= 0 ? raw : DEFAULT_INTERVAL_MIN
  const lastRun = getSetting(KEY_LAST_RUN)
  return {
    enabled: intervalMin > 0,
    intervalMin,
    lastRunAt: lastRun ? Number(lastRun) : null,
    lastSummary: getSetting(KEY_LAST_RESULT),
  }
}

let timer: NodeJS.Timeout | null = null
let running = false

/**
 * 校验全部账号，有变化就上报工作台。
 *
 * 有意串行执行：并发开多个后台窗口既吃内存，又容易触发平台风控。
 */
export async function checkAllAndSync(reason: string): Promise<{
  checked: number
  changed: number
  online: number
  intervalMin: number
}> {
  const intervalMin = getLoginWatchState().intervalMin
  if (running) {
    logger.info('account', `登录巡检跳过（上一轮还没结束）reason=${reason}`)
    return { checked: 0, changed: 0, online: 0, intervalMin }
  }
  if (dispatchService.isBusy()) {
    // 正在发布时不要抢窗口：同一账号的 worker 只有一个，抢了会把发布流程打断
    logger.info('account', `登录巡检跳过（有分发任务在执行）reason=${reason}`)
    return { checked: 0, changed: 0, online: 0, intervalMin }
  }

  const before = new Map(getDb().select().from(accounts).all().map((a) => [a.id, a.status]))
  const list = accountService.list()
  if (list.length === 0) {
    return { checked: 0, changed: 0, online: 0, intervalMin }
  }

  const CHECK_ONE_TIMEOUT_MS = 40_000
  running = true
  let changed = 0
  let online = 0
  const changedIds: number[] = []
  try {
    for (const acc of list) {
      let checkTimer: NodeJS.Timeout | undefined
      try {
        const result = await Promise.race([
          accountService.checkStatus(acc.id),
          new Promise<never>((_, reject) => {
            checkTimer = setTimeout(() => {
              reject(new Error(`单账号登录巡检超时（${CHECK_ONE_TIMEOUT_MS}ms）`))
            }, CHECK_ONE_TIMEOUT_MS)
            checkTimer.unref?.()
          }),
        ])
        if (result.ok) online += 1
        if (before.get(acc.id) !== result.status) {
          changed += 1
          changedIds.push(acc.id)
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        logger.warn('account', `登录巡检失败 account=${acc.id}`, msg)
        if (msg.includes('超时')) {
          // 回收可能卡死在导航里的后台窗口，避免阻塞后续轮次
          setTimeout(() => {
            try {
              sessionManager.releaseWorker(acc.id)
            } catch {
              /* ignore */
            }
          }, 50)
        }
      } finally {
        if (checkTimer) clearTimeout(checkTimer)
      }
    }
  } finally {
    running = false
  }

  const summary = `${list.length} 个账号，${online} 个在线，${changed} 个状态变化`
  setSetting(KEY_LAST_RUN, String(Date.now()))
  setSetting(KEY_LAST_RESULT, summary)
  logger.info('account', `登录巡检完成（${reason}）：${summary}`)

  /**
   * 一轮巡检结束就把后台窗口全部收掉。
   *
   * 巡检是这些隐藏窗口的唯一常驻来源。不收的话它们会一直活到进程退出：
   * 十几个账号实测 23 个进程 / 5.7 GB 常驻，关掉主窗口后照旧占着。
   * 落在 finally 之外是因为要等 `running` 归位；单独再兜一次错，
   * 回收失败绝不能把巡检结果一起吞掉。
   */
  try {
    const released = sessionManager.releaseIdleWorkers()
    if (released) logger.info('account', `登录巡检结束，回收 ${released} 个后台窗口`)
  } catch (e) {
    logger.warn('account', '回收后台窗口失败', e instanceof Error ? e.message : String(e))
  }

  // 状态有变化就立刻推：等网页下一次轮询，账号页会长时间停在旧状态
  for (const id of changedIds) {
    const acc = accountService.get(id)
    if (acc) emit({ type: 'accounts.changed', data: { reason: 'status', account: toHubAccount(acc) } })
  }

  return { checked: list.length, changed, online, intervalMin }
}

export function startLoginWatch(): void {
  stopLoginWatch()
  const { intervalMin } = getLoginWatchState()
  if (intervalMin <= 0) {
    logger.info('account', '自动登录巡检已关闭')
    return
  }
  timer = setInterval(
    () => {
      checkAllAndSync('定时').catch((e) =>
        logger.error('account', '登录巡检异常', e instanceof Error ? e.message : String(e)),
      )
    },
    intervalMin * 60 * 1000,
  )
  // 启动后先跑一轮：避免刚开机时账号页全是「未登录」
  setTimeout(() => {
    checkAllAndSync('启动').catch(() => {})
  }, 20_000)
  logger.info('account', `自动登录巡检已启动：每 ${intervalMin} 分钟`)
}

export function stopLoginWatch(): void {
  if (timer) clearInterval(timer)
  timer = null
}

/** 修改巡检间隔（0 = 关闭），立即生效 */
export function setCheckInterval(intervalMin: number): LoginWatchState {
  const safe = Number.isFinite(intervalMin) && intervalMin >= 0 ? Math.min(180, Math.round(intervalMin)) : DEFAULT_INTERVAL_MIN
  setSetting(KEY_INTERVAL, String(safe))
  startLoginWatch()
  return getLoginWatchState()
}
