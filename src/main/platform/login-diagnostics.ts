import type { BrowserWindow, Session } from 'electron'
import { logger } from '../utils/logger'

/**
 * 登录窗现场诊断。
 *
 * 「公众号登录窗打开很慢 / 二维码一直转圈 / 扫码后没反应」这类问题在日志里完全是空白：
 * 打开窗只记一行 `打开登录窗 url=...`，之后页面上发生什么（哪个请求挂了、二维码 img 有没有
 * 加载完、页面自己有没有报错）一概看不见，只能靠用户复述。这里把这些现场补上。
 *
 * 全部输出用 `登录诊断` 这个 tag，只吸附在指定窗口上，不改变页面行为：
 * - 主框架加载阶段的时间点与失败原因（did-fail-load 的 errorCode）
 * - 该窗口发出的网络请求失败（含被中止，二维码轮询被 abort 时就是这里能看出来）
 * - 页面 console 的错误/警告
 * - 注入一段只读探针，每 2 秒汇报一次二维码 img 的状态（是否进 DOM、是否加载完、尺寸）
 *
 * 探针只在 `dom-ready` 后注入、60 秒后自行停止，不写 DOM、不点击、不改站点数据。
 */

const WATCH_MS = 60_000

const PROBE = `(() => {
  if (window.__wqQrWatch) return 'already'
  window.__wqQrWatch = true
  const t0 = Date.now()
  const seen = new Set()
  const report = (reason) => {
    const imgs = [...document.images]
      .filter((i) => /scanloginqrcode|qrcode|qrconnect/i.test(String(i.currentSrc || i.src || '')))
      .map((i) => {
        const r = i.getBoundingClientRect()
        return {
          src: String(i.currentSrc || i.src || '').slice(0, 120),
          complete: i.complete,
          nw: i.naturalWidth,
          nh: i.naturalHeight,
          // 关键：图加载完不等于用户看得见。出问题时这张图 naturalWidth 是 472，
          // 但外层容器仍是 0×0，用户看到的是转圈。所以必须一起记布局尺寸。
          w: Math.round(r.width),
          h: Math.round(r.height),
          vis: getComputedStyle(i).visibility,
          cls: String(i.className || '').slice(0, 60),
        }
      })
    const frames = [...document.querySelectorAll('iframe')].map((f) => String(f.src || '').slice(0, 120))
    const res = performance.getEntriesByType('resource')
      .filter((e) => /scanloginqrcode|qrconnect/i.test(e.name))
      .map((e) => ({
        name: e.name.slice(0, 120),
        dur: Math.round(e.duration),
        size: e.transferSize,
        status: e.responseStatus,
      }))
    const loading = document.querySelectorAll('[class*=loading],[class*=Loading]').length
    console.info('[wq-qr] ' + reason + ' ' + JSON.stringify({
      ms: Date.now() - t0,
      url: location.href,
      title: document.title,
      ready: document.readyState,
      imgs,
      frames,
      res,
      loadingNodes: loading,
    }))
  }
  const seenKey = (key) => { if (seen.has(key)) return false; seen.add(key); return true }
  addEventListener('error', (e) => {
    const target = e.target
    if (target && target.tagName === 'IMG') {
      console.info('[wq-qr] img-error ' + JSON.stringify({ src: String(target.currentSrc || target.src || '').slice(0, 120), ms: Date.now() - t0 }))
    }
  }, true)
  addEventListener('unhandledrejection', (e) => {
    console.info('[wq-qr] rejection ' + JSON.stringify({ reason: String(e.reason).slice(0, 200), ms: Date.now() - t0 }))
  })
  let n = 0
  const timer = setInterval(() => {
    n += 1
    report('tick' + n)
    const imgs = [...document.images].filter((i) => /scanloginqrcode|qrcode/i.test(String(i.currentSrc || i.src || '')))
    // 「二维码出来了」以用户真能看到为准（布局尺寸 > 100），不是 img.complete。
    const visible = imgs.some((i) => {
      const r = i.getBoundingClientRect()
      return i.complete && i.naturalWidth > 40 && r.width > 100 && r.height > 100
    })
    if (visible && seenKey('loaded')) report('qr-visible')
    if (Date.now() - t0 > ${WATCH_MS} || n > 30) clearInterval(timer)
  }, 2000)
  report('start')
  return 'watching'
})()`

export interface LoginDiagnostics {
  detach: () => void
}

export function attachLoginDiagnostics(
  win: BrowserWindow,
  ses: Session | undefined,
  label: string,
): LoginDiagnostics {
  const startedAt = Date.now()
  const at = () => `${Date.now() - startedAt}ms`
  const log = (msg: string) => logger.info('登录诊断', `${label} ${msg}`)
  const wc = win.webContents
  const wid = wc.id

  wc.on('did-start-loading', () => log(`开始加载 ${at()}`))
  wc.on('dom-ready', () => {
    log(`dom-ready ${at()}`)
    void wc
      .executeJavaScript(PROBE, true)
      .then((r) => log(`探针注入 ${String(r)} ${at()}`))
      .catch((e) => log(`探针注入失败 ${String(e).slice(0, 120)}`))
  })
  wc.on('did-finish-load', () => log(`加载完成 ${at()}`))
  wc.on('did-stop-loading', () => log(`停止加载 ${at()}`))
  wc.on('did-fail-load', (_e, code: number, desc: string, url: string, isMainFrame: boolean) => {
    log(`加载失败 code=${code} desc=${desc} main=${isMainFrame} url=${String(url).slice(0, 160)}`)
  })
  wc.on('render-process-gone', (_e, details: { reason?: string; exitCode?: number }) => {
    log(`渲染进程退出 reason=${details.reason} exitCode=${details.exitCode}`)
  })
  wc.on('unresponsive', () => log(`页面无响应 ${at()}`))
  wc.on('responsive', () => log(`页面恢复响应 ${at()}`))
  /**
   * Electron 45 改了 `console-message` 的签名（旧的是 (event, level, message, ...)，
   * 新的是 (event, details)）。两种都接住，否则页面里的探针输出会静默丢掉。
   */
  const onConsole = (first: unknown, second?: unknown) => {
    const isDetails = typeof first === 'object' && first !== null
    const text = isDetails
      ? String((first as { message?: unknown }).message ?? '')
      : String(second ?? '')
    const level = isDetails ? Number((first as { level?: unknown }).level ?? 0) : Number(first ?? 0)
    if (text.includes('[wq-qr]')) {
      logger.info('登录诊断', `${label} page: ${text.slice(0, 900)}`)
      return
    }
    if (level >= 2) log(`page-error(${level}): ${text.slice(0, 300)}`)
  }
  wc.on('console-message', onConsole as never)

  const onRequestFailed = (details: { webContentsId?: number; url: string; error: string; resourceType?: string }) => {
    if (details.webContentsId !== wid) return
    log(`请求失败 ${details.error} type=${details.resourceType ?? '?'} url=${details.url.slice(0, 160)}`)
  }
  const onRequestDone = (details: { webContentsId?: number; url: string; statusCode: number; resourceType?: string }) => {
    if (details.webContentsId !== wid) return
    if (details.statusCode < 400) return
    log(`请求 ${details.statusCode} url=${details.url.slice(0, 160)}`)
  }
  /**
   * 会话可能不存在：纯 Node 冒烟夹具里的假窗口没有 `webContents.session`。
   * 这种情况下只记录窗口级事件，不要因为诊断把登录流程本身弄挂。
   */
  if (ses && ses.webRequest) {
    ses.webRequest.onErrorOccurred({ urls: ['*://*/*'] }, onRequestFailed)
    ses.webRequest.onCompleted({ urls: ['*://*/*'] }, onRequestDone)
  }

  return {
    detach: () => {
      if (!ses || !ses.webRequest) return
      try {
        ses.webRequest.onErrorOccurred(null)
      } catch {
        /* 会话可能已销毁 */
      }
      try {
        ses.webRequest.onCompleted(null)
      } catch {
        /* 同上 */
      }
    },
  }
}
