import path from 'node:path'
import type { BrowserWindow } from 'electron'

/**
 * 内置浏览器的地址栏。
 *
 * ⚠️ 历史：这个地址栏先是「往页面里插一段 DOM」。页面是第三方站点，注入的东西会被站点自己的
 *    脚本摘掉、被 `document.write` 换掉、被更高的浮层压住——补了 MutationObserver、补了定时器、
 *    补了主进程 watchdog，用户仍然反馈「经常看不到」。
 *
 * 现在是真正的常驻模块：地址栏是平台的**一个独立窗口**（父窗口的子窗口），由主进程直接排版。
 *    它不在页面里，页面怎么重写自己的 DOM 都碰不到它；父窗口移动/缩放/最大化时跟着走，
 *    父窗口最小化或被关掉时一起收起。
 *
 *    没有用 WebContentsView 叠在窗口内部：这台机器 GPU 合成被关掉（`gpu_compositing:
 *    disabled_software`），子视图在软件合成下整窗发白——实测过，不能用。
 *
 * 页面里仍保留一件事：顶部留白 46px，免得正文被这条栏盖住（PAD_SCRIPT，同样自愈）。
 */
export const URL_BAR_HEIGHT = 46

const attached = new WeakSet<BrowserWindow>()
const padded = new WeakSet<BrowserWindow>()
const bars = new WeakMap<BrowserWindow, BrowserWindow>()
let copyChannelInstalled = false

function electronOrNull(): typeof import('electron') | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod: unknown = require('electron')
    if (typeof mod !== 'object' || mod === null) return null
    const m = mod as Record<string, unknown>
    // 冒烟夹具里 `electron` 是个只实现了 BrowserWindow 的假模块：没有 ipcMain/clipboard
    // 就不算真环境，直接不装（页面里也就不会多出任何东西）。
    if (typeof m.BrowserWindow !== 'function') return null
    if (!m.ipcMain || !m.clipboard) return null
    return mod as typeof import('electron')
  } catch {
    /* 非 Electron 环境 */
  }
  return null
}

/** 地址栏界面：只读输入框 + 复制按钮，不发任何请求，也不碰站点状态。 */
const BAR_HTML = `<!doctype html><meta charset="utf-8"><style>
  html,body{margin:0;height:46px;overflow:hidden;background:#f7f8fa;-webkit-user-select:none;user-select:none}
  .bar{box-sizing:border-box;height:46px;display:flex;gap:8px;align-items:center;padding:7px 12px;
       border-bottom:1px solid #d9dde5;font:13px -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;color:#303846}
  .label{color:#667085;white-space:nowrap}
  input{box-sizing:border-box;flex:1;min-width:0;height:30px;padding:0 9px;border:1px solid #d0d5dd;
        border-radius:5px;background:#fff;color:#344054;font:12px ui-monospace,SFMono-Regular,Menlo,monospace;
        -webkit-user-select:text;user-select:text}
  button{height:30px;padding:0 12px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;
         color:#344054;cursor:pointer;font:inherit}
  button:hover{background:#eef2f7}
  .status{min-width:38px;color:#16803c}
</style>
<div class="bar"><span class="label">当前网址</span>
<input id="url" aria-label="当前网址" readonly spellcheck="false"><button id="copy" type="button">复制</button><span class="status" id="status" aria-live="polite"></span></div>
<script>
  const input = document.getElementById('url')
  const status = document.getElementById('status')
  const api = window.urlBar
  if (api) {
    api.onUrl(url => { if (input.value !== url) input.value = url })
    document.getElementById('copy').onclick = async () => {
      try {
        await api.copy(input.value)
        status.textContent = '已复制'
        setTimeout(() => { status.textContent = '' }, 1600)
      } catch {
        status.textContent = '复制失败'
      }
    }
  }
</script>`

/**
 * 页面内只做「顶部留白」，不再画任何可见控件。
 * 自愈：站点重写 body 样式后重新加上（内联 !important 才压得住）。
 */
function padScript(height: number): string {
  return `(() => {
  const H = ${height};
  const pad = () => {
    try {
      document.documentElement.style.setProperty('scroll-padding-top', H ? H + 'px' : '0px', 'important');
      if (document.body) document.body.style.setProperty('padding-top', H ? H + 'px' : '0px', 'important');
    } catch {}
  };
  const live = window.__wqUrlBarPad;
  if (live && typeof live.pad === 'function') { live.pad(); return 'ok'; }
  pad();
  const timer = setInterval(pad, 1000);
  addEventListener('pagehide', () => clearInterval(timer));
  window.__wqUrlBarPad = { pad };
  return 'ok';
})()`
}

/** 页面里跑留白脚本：导航后、加载完后、以及每 2 秒兜底确认一次。 */
function keepPadding(win: BrowserWindow): void {
  const run = () => {
    if (win.isDestroyed()) return
    // 全屏时不显示地址栏，也就不要留白
    void win.webContents.executeJavaScript(padScript(win.isFullScreen() ? 0 : URL_BAR_HEIGHT)).catch(() => {})
  }
  win.webContents.on('dom-ready', run)
  win.webContents.on('did-navigate', run)
  win.webContents.on('did-navigate-in-page', run)
  win.webContents.on('did-finish-load', run)
  win.webContents.on('did-stop-loading', run)
  run()
  if (padded.has(win)) return
  padded.add(win)
  const watchdog = setInterval(() => {
    if (win.isDestroyed()) {
      clearInterval(watchdog)
      return
    }
    void win.webContents
      .executeJavaScript('window.__wqUrlBarPad ? "ok" : "missing"')
      .then((state: unknown) => {
        if (state !== 'ok') run()
      })
      .catch(() => {})
  }, 2000)
  watchdog.unref?.()
  win.on('closed', () => clearInterval(watchdog))
}

/**
 * 给窗口装地址栏。幂等：同一个窗口重复调用只会重新对齐位置。
 *
 * 调用点：登录窗创建时、以及任何窗口的 `show` 事件（发布流程会先把隐藏窗口显示出来才点得中）。
 */
export function installUrlBar(win: BrowserWindow): void {
  if (win.isDestroyed()) return
  const electron = electronOrNull()
  if (!electron) return

  const existing = bars.get(win)
  if (existing) {
    if (!existing.isDestroyed()) align(win, existing)
    return
  }
  if (attached.has(win)) return
  attached.add(win)

  const { BrowserWindow, ipcMain, clipboard } = electron
  if (!copyChannelInstalled) {
    copyChannelInstalled = true
    ipcMain.handle('url-bar:copy', (_event, text: unknown) => {
      try {
        clipboard.writeText(typeof text === 'string' ? text : String(text ?? ''))
        return true
      } catch {
        return false
      }
    })
  }

  const content = win.getContentBounds()
  const bar = new BrowserWindow({
    parent: win,
    frame: false,
    show: false,
    width: Math.max(200, content.width),
    height: URL_BAR_HEIGHT,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    backgroundColor: '#f7f8fa',
    webPreferences: {
      preload: path.join(__dirname, 'url-bar-preload.js'),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  bar.setMenu(null)
  bars.set(win, bar)

  const pushUrl = () => {
    if (bar.isDestroyed() || win.isDestroyed()) return
    try {
      bar.webContents.send('url-bar:url', win.webContents.getURL())
    } catch {
      /* 栏正在销毁 */
    }
  }

  void bar.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(BAR_HTML)}`).then(pushUrl).catch(() => {})
  bar.webContents.on('did-finish-load', pushUrl)

  win.webContents.on('did-start-navigation', pushUrl)
  win.webContents.on('did-navigate', pushUrl)
  win.webContents.on('did-navigate-in-page', pushUrl)
  win.webContents.on('did-finish-load', pushUrl)
  win.webContents.on('did-stop-loading', pushUrl)
  win.webContents.on('page-title-updated', pushUrl)

  const showBar = () => {
    if (bar.isDestroyed() || win.isDestroyed() || win.isMinimized()) return
    align(win, bar)
    if (win.isFullScreen()) {
      if (!bar.isDestroyed()) bar.hide()
      return
    }
    if (!bar.isDestroyed()) bar.showInactive()
    if (!win.isDestroyed()) void win.webContents.executeJavaScript(padScript(URL_BAR_HEIGHT)).catch(() => {})
    pushUrl()
  }
  const hideBar = () => {
    if (!bar.isDestroyed()) bar.hide()
    // 全屏时不留白
    if (!win.isDestroyed()) void win.webContents.executeJavaScript(padScript(0)).catch(() => {})
  }

  win.on('show', showBar)
  win.on('resize', showBar)
  win.on('move', showBar)
  win.on('maximize', showBar)
  win.on('unmaximize', showBar)
  win.on('restore', showBar)
  win.on('leave-full-screen', showBar)
  win.on('enter-full-screen', hideBar)
  win.on('minimize', hideBar)
  win.on('hide', hideBar)
  win.on('closed', () => {
    bars.delete(win)
    if (!bar.isDestroyed()) bar.destroy()
  })

  // 父窗口已经显示着的时候（发布流程里 show() 出来、或登录窗刚建好）立刻出现
  if (win.isVisible()) showBar()

  keepPadding(win)
  pushUrl()
}

/** 把地址栏对齐到父窗口内容区顶部 */
function align(win: BrowserWindow, bar: BrowserWindow): void {
  try {
    if (win.isDestroyed() || bar.isDestroyed()) return
    const { x, y, width } = win.getContentBounds()
    const height = win.isFullScreen() ? 0 : URL_BAR_HEIGHT
    if (height === 0) {
      bar.hide()
      return
    }
    bar.setBounds({ x, y, width: Math.max(200, width), height })
  } catch {
    /* 窗口正在销毁 */
  }
}

