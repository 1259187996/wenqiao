import type { BrowserWindow } from 'electron'
import { isDispatchRuntimeError } from './dispatch-runtime'

/**
 * 判断异常是否为 Chromium 导航中止（`ERR_ABORTED / -3`）。
 *
 * 百家号等站点在打开 `/builder/rc/edit` 后，前端风控或路由脚本会立刻触发客户端跳转/重载
 * （如跳到 `/builder/rc/edit?type=news`），导致最初那次 `loadURL()` 抛出 `ERR_ABORTED (-3)`。
 * 这并不是页面加载失败，而是正常的页面内重定向。
 */
export function isNavigationAbortedError(error: unknown): boolean {
  if (!error) return false
  if (typeof error === 'object') {
    const e = error as { code?: unknown; errno?: unknown; message?: unknown }
    if (e.code === 'ERR_ABORTED' || e.errno === -3) return true
    if (typeof e.message === 'string' && /\bERR_ABORTED\b|\(-3\)/.test(e.message)) return true
    return false
  }
  return typeof error === 'string' && /\bERR_ABORTED\b|\(-3\)/.test(error)
}

/**
 * 在真实 Electron 环境中让出当前微任务栈（脱离 Chromium `did-fail-load` C++ 回调栈）。
 *
 * ⚠️ 2026-12-14 实测根因：Electron 45 / Chromium 156 在 `loadURL` reject 的同一微任务里
 *    同步调用 `win.webContents.stop()` + `win.destroy()` 会直接触发 Chromium 底层崩溃
 *    （主进程以 `EXIT_CODE = -36861 / 0xFFFF7003` 静默闪退）。
 *    在向上抛错前先让出一个宏任务（60ms），调用方 catch/finally 里同步销毁窗口即可 100% 安全存活。
 */
async function yieldOffNavigationStack(): Promise<void> {
  if (!process.versions.electron) return
  await new Promise((resolve) => setTimeout(resolve, 60))
}

/**
 * 等待被页面自身重定向打断后的新一轮导航落定。
 */
async function waitRedirectSettled(win: BrowserWindow, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs
  const wc = win.webContents as unknown as {
    isLoading?: () => boolean
    isLoadingMainFrame?: () => boolean
    getURL?: () => string
    once?: (event: string, listener: () => void) => void
    removeListener?: (event: string, listener: () => void) => void
  }

  const isLoading = () => {
    try {
      if (typeof wc.isLoadingMainFrame === 'function') return wc.isLoadingMainFrame()
      if (typeof wc.isLoading === 'function') return wc.isLoading()
    } catch {
      /* ignore */
    }
    return false
  }

  const currentUrl = () => {
    try {
      return typeof wc.getURL === 'function' ? wc.getURL() : ''
    } catch {
      return ''
    }
  }

  // 如果已经加载完毕且停在非空白页，直接放行
  const initialUrl = currentUrl()
  if (!isLoading() && initialUrl && initialUrl !== 'about:blank') return

  await new Promise<void>((resolve) => {
    let settled = false
    let pollTimer: ReturnType<typeof setInterval> | undefined
    let hardTimer: ReturnType<typeof setTimeout> | undefined

    const finish = () => {
      if (settled) return
      settled = true
      if (pollTimer) clearInterval(pollTimer)
      if (hardTimer) clearTimeout(hardTimer)
      try {
        wc.removeListener?.('did-finish-load', onEvent)
        wc.removeListener?.('did-stop-loading', onEvent)
      } catch {
        /* ignore */
      }
      resolve()
    }

    const onEvent = () => {
      if (win.isDestroyed()) {
        finish()
        return
      }
      const u = currentUrl()
      if (u && u !== 'about:blank') finish()
    }

    try {
      wc.once?.('did-finish-load', onEvent)
      wc.once?.('did-stop-loading', onEvent)
    } catch {
      /* mock window without once */
    }

    pollTimer = setInterval(() => {
      if (win.isDestroyed() || Date.now() >= deadline) {
        finish()
        return
      }
      const u = currentUrl()
      if (!isLoading() && u && u !== 'about:blank') finish()
    }, 200)
    pollTimer.unref?.()

    hardTimer = setTimeout(finish, Math.max(500, timeoutMs))
    hardTimer.unref?.()
  })
}

/**
 * 安全的 `win.loadURL` 封装：
 *  1. 遇到页面自身重定向导致的 `ERR_ABORTED (-3)` 时，不误判为加载失败，等待重定向后的页面加载稳定；
 *  2. 遇到真实导航失败（网络断开、超时、域名解析失败等）时，先让出当前微任务栈再抛错，
 *     避免上层 catch/finally 同步销毁窗口触发 Electron 45 `-36861` 原生闪退。
 */
export async function safeLoadURL(
  win: BrowserWindow,
  url: string,
  opts: { settleTimeoutMs?: number; onRedirectAbort?: (currentUrl: string) => void } = {},
): Promise<void> {
  try {
    await win.loadURL(url)
  } catch (error) {
    if (isDispatchRuntimeError(error)) throw error
    await yieldOffNavigationStack()
    if (isNavigationAbortedError(error) && !win.isDestroyed()) {
      await waitRedirectSettled(win, opts.settleTimeoutMs ?? 12_000)
      if (!win.isDestroyed()) {
        let landed = ''
        try {
          landed = win.webContents.getURL()
        } catch {
          landed = ''
        }
        if (landed && landed !== 'about:blank') {
          opts.onRedirectAbort?.(landed)
          return
        }
      }
    }
    throw error
  }
}
