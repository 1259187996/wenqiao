import { app, BrowserWindow, ipcMain, shell, dialog, type OpenDialogOptions } from 'electron'
import path from 'node:path'
import fs from 'node:fs'
import { articleService } from './services/article-service'
import { accountService } from './services/account-service'
import { publishedContentService, openPublishedContent } from './services/published-content-service'
import { dispatchService } from './services/dispatch-service'
import { checkDispatchStartupOwner } from './platform/dispatch-owner'
import { sessionManager } from './platform/session-manager'
import { checkAllAndSync, getLoginWatchState, setCheckInterval, startLoginWatch } from './services/login-watch'
import { startHttpServerAuto, DEFAULT_PORT } from './server/http'
import { SPECS, PLATFORM_KEYS } from './platform/specs'
import { searchZhihuQuestionsWithAccount } from './platform/zhihu-answer'
import { closeDb, getSqlite } from './db'
import { logger } from './utils/logger'
import { APP_NAME, DATA_DIR_NAME } from './utils/paths'
import { beginQuit, hasTray, installTray, isQuitting, notifyHidden } from './tray'
import { pathToFileURL } from 'node:url'

let mainWindow: BrowserWindow | null = null

/** 把主窗口弄到前台：收进托盘的、最小化的、被别的窗口盖住的都走这里。 */
function showMainWindow() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    createMainWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  if (!mainWindow.isVisible()) mainWindow.show()
  mainWindow.focus()
}

/**
 * 固定应用名。
 *
 * ⚠️ 以 `electron dist/main/index.js` 方式启动时，Electron 不会把项目 package.json
 * 当应用包，app.getName() 返回 "Electron"，userData 就落到 %APPDATA%\Electron，
 * 与独立服务 / MCP（用 %APPDATA%\muyu-dispatch）变成**两个互不相干的数据库**。
 * 症状：MCP 看不到客户端的账号，客户端看不到 MCP 建的文章。
 * 必须在任何 getPath 调用之前设置。
 */
app.setName(APP_NAME)
// 应用名称对外更新，历史数据库和 Cookie 继续使用原目录。
const userDataDir = path.join(app.getPath('appData'), DATA_DIR_NAME)
fs.mkdirSync(userDataDir, { recursive: true })
app.setPath('userData', userDataDir)
app.setPath('sessionData', userDataDir)

// Only one desktop process may recover interrupted attempts or own login partitions.
//
// ⚠️ 抢不到锁时必须给用户**可见**反馈，不能静默退出。
// 开发版（`electron dist/main/index.js`）与安装版共用同一个 userData
// （%APPDATA%\muyu-dispatch），锁也落在同一路径。所以只要开发版还开着，
// 双击安装版就会抢锁失败——用户看到的就是「点了没反应」。2026-11-20 用户报障即此。
// 提示统一放在 whenReady 里弹（那里事件循环已就绪，模态框才可靠）。
const ownsDesktop = app.requestSingleInstanceLock()


app.on('second-instance', (_event, argv) => {
  // 窗口可能只是收进了托盘（hide），这时要重新显示而不是只 focus。
  showMainWindow()
})

/**
 * 一次性迁移：老数据目录（%APPDATA%\Electron）→ 新目录。
 * 避免用户重新扫码登录（登录态存在 Partitions 里，一并搬过去）。
 */
/**
 * 补齐登录态文件（只拷目标缺失的，不覆盖已有）。
 * 分两步跑的原因：Cookie 文件常被旧客户端占用，首次复制可能只成功一部分；
 * 每次启动再补一次，最终一定能补齐，用户无需重新扫码。
 */
function syncLegacyPartitions(target: string, legacy: string): number {
  const srcRoot = path.join(legacy, 'Partitions')
  if (!fs.existsSync(srcRoot)) return 0
  const dstRoot = path.join(target, 'Partitions')
  let n = 0
  const walk = (rel: string, depth: number) => {
    if (depth > 6) return
    const srcDir = path.join(srcRoot, rel)
    let entries: fs.Dirent[] = []
    try {
      entries = fs.readdirSync(srcDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const relP = path.join(rel, e.name)
      const s = path.join(srcRoot, relP)
      const d = path.join(dstRoot, relP)
      if (e.isDirectory()) {
        walk(relP, depth + 1)
      } else if (!fs.existsSync(d)) {
        try {
          fs.mkdirSync(path.dirname(d), { recursive: true })
          fs.copyFileSync(s, d)
          n++
        } catch {
          /* 被占用就下次再试 */
        }
      }
    }
  }
  walk('.', 0)
  return n
}

function migrateLegacyUserData(): void {
  try {
    const target = app.getPath('userData')
    const legacy = path.join(process.env.APPDATA || '', 'Electron')
    if (!legacy || legacy === target) return
    if (!fs.existsSync(path.join(legacy, 'muyu-dispatch.db'))) return

    fs.mkdirSync(target, { recursive: true })

    // 数据库：只在目标不存在时搬（已有数据优先，绝不覆盖）
    if (!fs.existsSync(path.join(target, 'muyu-dispatch.db'))) {
      for (const f of ['muyu-dispatch.db', 'muyu-dispatch.db-wal', 'muyu-dispatch.db-shm']) {
        const src = path.join(legacy, f)
        if (fs.existsSync(src)) fs.copyFileSync(src, path.join(target, f))
      }
      console.log(`[main] 已迁移历史数据库：${legacy} → ${target}`)
    }

    // 登录态：每次启动都补齐缺失文件
    const n = syncLegacyPartitions(target, legacy)
    if (n > 0) console.log(`[main] 已补齐 ${n} 个登录态文件`)
  } catch (e) {
    console.warn('[main] 历史数据迁移失败（忽略）：', e instanceof Error ? e.message : e)
  }
}

/**
 * ⚠️ 平台页面会主动「探测」本机的自定义协议。
 *
 * 抖音创作者中心等页面的风控脚本会去试 `bitbrowser://cc/`（比特浏览器的私有协议），
 * 靠 onload / onerror 判断这台机器是不是跑在比特浏览器里。系统里没有该协议的处理
 * 程序时，Electron 会把请求转给 ShellExecute，Windows 随即弹「获取打开此
 * "bitbrowser"链接的应用」——2026-10-28 已确认就是本应用里的抖音页面触发的
 * （登录巡检每次加载 creator.douyin.com 都会试一次）。
 *
 * 这里统一拦死：窗口请求和页面内导航只放行 http(s)/file/about/data/blob，
 * 其余（bitbrowser:、jiqimao:、weixin: 这类）全部丢弃，既不弹系统框也不开新窗。
 */
const ALLOWED_SCHEME = /^(https?:|file:|about:|data:|blob:|devtools:|chrome-extension:)/i

function blockScheme(url: string): void {
  logger.warn('main', `已忽略非 HTTP(S) 协议请求（平台风控探测）：${url}`)
}

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(({ url }) => {
    if (ALLOWED_SCHEME.test(url)) return { action: 'allow' }
    if (/^(mailto|tel):/i.test(url)) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    blockScheme(url)
    return { action: 'deny' }
  })

  const blockNav = (event: { preventDefault: () => void }, url: string) => {
    if (!ALLOWED_SCHEME.test(url)) {
      blockScheme(url)
      event.preventDefault()
    }
  }
  contents.on('will-navigate', (event, url) => blockNav(event, url))
  // Electron 26+ 才有：子 frame 的导航（iframe.src = 'bitbrowser://cc/' 走这里）
  contents.on('will-frame-navigate', (event) => blockNav(event, event.url))
})

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 1024,
    minHeight: 700,
    title: '文桥',
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  })

  // 开发模式加载 vite dev server，生产加载打包产物
  const devUrl = process.env.VITE_DEV_SERVER_URL
  if (devUrl) {
    win.loadURL(devUrl)
  } else {
    win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // 记录渲染进程报错与加载失败，避免静默白屏难以定位
  win.webContents.on('console-message', (_e, level, message, line, sourceId) => {
    if (level >= 2) {
      logger.warn('renderer', `[L${level}] ${message} (${sourceId}:${line})`)
    }
  })
  win.webContents.on('did-fail-load', (_e, errorCode, errorDescription, validatedURL) => {
    logger.error('renderer', `主窗口加载失败 code=${errorCode} ${errorDescription} url=${validatedURL}`)
  })

  // 外链用系统浏览器打开；非 http(s) 协议一律拦掉（平台风控探测，见上方说明）
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http')) {
      shell.openExternal(url)
      return { action: 'deny' }
    }
    if (ALLOWED_SCHEME.test(url)) return { action: 'allow' }
    blockScheme(url)
    return { action: 'deny' }
  })

  mainWindow = win
  // 从终端/脚本后台启动时 Windows 可能向首个窗口传递 SW_HIDE；窗口就绪后显式展示并前置，确保用户能看到界面。
  win.once('ready-to-show', () => {
    if (!win.isDestroyed()) {
      win.show()
      win.focus()
    }
  })
  /**
   * 点 X = 收进托盘，不退出。
   *
   * 用户 2026-11-23 的要求：「希望右下角任务栏有个图标，避免有时候 X 掉了找不到。
   * 现在 X 掉了就是完全退出了吧？我觉得不应该这样，应该是缩小到任务栏。」
   *
   * 之前确实是「关窗口 = 退进程」，这有两个问题：发布任务按分钟排队，
   * 中途退掉等于把队列掐了；退掉之后还得重新双击快捷方式才能回来。
   * 现在关闭只是 hide，真退出走托盘菜单的「退出文桥」（beginQuit 之后放行）。
   *
   * ⚠️ 这里不能再用 `closed` + app.quit()：`closed` 是窗口已经销毁之后才发的，
   * 那时再 hide 已经来不及。用 `close` 在销毁前拦下来。
   */
  win.on('close', (event) => {
    if (isQuitting()) return
    /**
     * 托盘没建起来就不能拦。
     *
     * 拦成 hide 的前提是托盘图标在、用户能点回来；拿不到托盘还 hide，
     * 窗口就再也找不回来了，比原来的「关掉即退出」更糟。
     */
    if (!hasTray()) return
    event.preventDefault()
    win.hide()
    notifyHidden()
  })
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null
  })
  return win
}

/** 托盘菜单里的「退出文桥」：先放行 close 处理器，再走正常退出流程。 */
function quitFromTray() {
  beginQuit()
  try {
    sessionManager.destroyAll()
  } catch (error) {
    logger.warn('main', '关闭后台窗口失败', error instanceof Error ? error.message : String(error))
  }
  app.quit()
}

/** 通用转发：所有渲染层调用走这一个入口 */
const handlers: Record<string, (...args: unknown[]) => unknown | Promise<unknown>> = {
  // 文章
  'articles:list': (status, format) =>
    articleService.list(status as string | undefined, format as string | undefined),
  'articles:get': (id) => articleService.get(Number(id)),
  'articles:create': (data) => articleService.create(data as never),
  'articles:update': (id, patch) => articleService.update(Number(id), patch as never),
  'articles:remove': (id) => articleService.remove(Number(id)),
  /**
   * 选封面：封面必须是本地绝对路径（执行器要读文件塞进平台的 file input），
   * 让用户手打路径不现实，这里开系统文件选择框。
   */
  'articles:pickCover': async () => {
    const opts: OpenDialogOptions = {
      title: '选择封面图',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
    }
    const r =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, opts)
        : await dialog.showOpenDialog(opts)
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0]
  },
  /** 选择多张图集图片（图集图文 `image_text` 用） */
  'articles:pickImages': async () => {
    const opts: OpenDialogOptions = {
      title: '选择图集图片（可多选）',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
    }
    const r =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, opts)
        : await dialog.showOpenDialog(opts)
    return r.canceled ? [] : r.filePaths
  },
  /** 选择单张正文插图（图文混排长文 / 问答正文插入用，返回 file:// 引用与路径） */
  'articles:pickInlineImage': async () => {
    const opts: OpenDialogOptions = {
      title: '选择要插入正文的图片',
      properties: ['openFile'],
      filters: [{ name: '图片', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
    }
    const r =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, opts)
        : await dialog.showOpenDialog(opts)
    if (r.canceled || !r.filePaths.length) return null
    const filePath = r.filePaths[0]
    return { path: filePath, fileUrl: pathToFileURL(filePath).href, name: path.basename(filePath) }
  },
  /** 选择视频文件（短视频 `video` 用） */
  'articles:pickVideo': async () => {
    const opts: OpenDialogOptions = {
      title: '选择视频文件',
      properties: ['openFile'],
      filters: [{ name: '视频', extensions: ['mp4', 'mov', 'm4v'] }],
    }
    const r =
      mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showOpenDialog(mainWindow, opts)
        : await dialog.showOpenDialog(opts)
    return r.canceled || !r.filePaths.length ? null : r.filePaths[0]
  },
  /** 使用已登录知乎账号自动搜索知乎问题 */
  'zhihu:searchQuestions': (query, accountId) =>
    searchZhihuQuestionsWithAccount(String(query ?? ''), {
      accountId: accountId ? Number(accountId) : undefined,
    }),

  // 账号
  'accounts:list': () => accountService.list(),
  // 建号后必须立刻弹登录窗，否则用户在 UI 上点了「新增并扫码登录」却什么也没发生
  'accounts:create': (platform, note, tags) => {
    const acc = accountService.create(
      platform as never,
      note as string | null | undefined,
      tags as string | null | undefined,
    )
    const r = accountService.openLogin(acc.id)
    return { ...acc, loginWindowOpened: r.ok, loginError: r.message }
  },
  'accounts:update': (id, patch) => accountService.update(Number(id), patch as never),
  'accounts:login': (id) => accountService.openLogin(Number(id)),
  'accounts:checkAll': (reason) => checkAllAndSync(String(reason ?? '手动')),
  'settings:loginWatch': (intervalMin) =>
    intervalMin === undefined ? getLoginWatchState() : setCheckInterval(Number(intervalMin)),
  'accounts:check': (id) => accountService.checkStatus(Number(id)),
  'accounts:remove': (id) => accountService.remove(Number(id)),

  // 平台已发布内容：服务统一校验 IPC/HTTP 参数，不进行隐式类型转换。
  'content:list': (accountId, offset) => publishedContentService.list(accountId as number, offset as number | undefined),
  'content:sync': (accountId, more) => publishedContentService.sync(accountId as number, more as boolean | undefined),
  'content:open': (url) => openPublishedContent(url),

  // 分发（与云端自动领单互斥，避免两个自动化窗口同时抢焦点/撞同一账号会话）
  'dispatch:create': (articleId, accountIds, scheduledAt) =>
    dispatchService.create(
      Number(articleId),
      (accountIds as number[]).map(Number),
      scheduledAt ? Number(scheduledAt) : undefined,
    ),
  'dispatch:list': (filter) => dispatchService.list(filter as never),
  'dispatch:run': (id) => {
    return dispatchService.runOne(Number(id))
  },
  'dispatch:fill': (id) => {
    return dispatchService.fillOne(Number(id))
  },
  'dispatch:retry': (id, options) => {
    return dispatchService.retry(Number(id), options as never)
  },
  'dispatch:cancel': (id) => dispatchService.cancel(Number(id)),
  'dispatch:confirmManual': (id, result) => {
    const confirmed = dispatchService.confirmManual(Number(id), result as never)
    return confirmed
  },
  'dispatch:verifyManual': (id, attemptId) => dispatchService.verifyManual(Number(id), attemptId as string),
  'dispatch:autoVerify': async (id) => {
    const res = await dispatchService.verifyNeedsReview(Number(id))
    return res
  },
  'dispatch:reopenManual': (id, attemptId) => dispatchService.reopenManual(Number(id), attemptId as string),
  'dispatch:runDue': () => {
    return dispatchService.runDue()
  },


  // 元信息
  'meta:platforms': () =>
    PLATFORM_KEYS.map((k) => ({
      key: k,
      name: SPECS[k].name,
      supportedFormats: SPECS[k].supportedFormats,
      defaultFormat: SPECS[k].defaultFormat,
      rules: SPECS[k].rules,
    })),
  'meta:port': () => DEFAULT_PORT,
  'meta:userData': () => app.getPath('userData'),
  'meta:logDir': () => logger.dir(),
  'meta:openLogDir': () => {
    const d = logger.dir()
    if (d) shell.openPath(d)
    return d
  },
}

function registerIpc() {
  ipcMain.handle('ipc/forward', async (_e, payload: { channel: string; args?: unknown[] }) => {
    const fn = handlers[payload.channel]
    if (!fn) throw new Error(`未知通道：${payload.channel}`)
    return fn(...(payload.args ?? []))
  })
}

app.whenReady().then(async () => {
  if (!ownsDesktop) {
    /**
     * 已有实例在跑：静默退出即可。
     *
     * 这里以前会弹一个模态框「文桥已经在运行」。加了托盘之后它变成了干扰：
     * 上面的 `second-instance` 处理器已经把老窗口从托盘里叫到最前，
     * 用户眼睛看到的是窗口弹出来了，同时脸上再盖一个「请去任务栏找窗口」的框，
     * 完全是自相矛盾的提示，还得再点一次「知道了」。
     *
     * 真正该防的是「点了没反应」——那个场景现在由托盘图标兜住：
     * 窗口收进托盘时托盘图标一直在，点它就能回来。所以这里只留日志。
     */
    logger.info('main', `退出：已有实例在运行，已请求其显示窗口 pid=${process.pid}`)
    app.exit(0)
    return
  }
  // 数据目录（必须先迁移，再建库）
  const dataDir = app.getPath('userData')
  fs.mkdirSync(dataDir, { recursive: true })
  try {
    const legacyOwnerExcluded = await checkDispatchStartupOwner(dataDir)
    migrateLegacyUserData()
    const recovered = dispatchService.recoverInterrupted({ legacyOwnerExcluded })
    if (recovered) logger.warn('dispatch', `已将 ${recovered} 条中断/旧版任务转为待人工核对，未重新发布`)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    logger.error('dispatch', message)
    dialog.showErrorBox('无法安全启动发布队列', message)
    app.quit()
    return
  }

  registerIpc()
  createMainWindow()
  // 托盘必须在窗口之后装：菜单里的「打开主界面」要能立刻工作。
  installTray({ onShow: showMainWindow, onQuit: quitFromTray })

  // 本地 API（MCP 与 UI 共用）；端口被占用会自动顺延，真实端口落盘供 MCP 发现。
  // 渲染层走 IPC 桥，不受端口变化影响。
  await startHttpServerAuto(DEFAULT_PORT)

  // 定时扫描到期任务
  dispatchService.startScheduler(60_000)

  // 登录态巡检：状态变化会通过 hub SSE 推给网页
  startLoginWatch()


  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
  })
})

/**
 * 兜底：主进程的未捕获异常不能弹模态框。
 *
 * Electron 默认会在 uncaughtException 时弹一个**模态**原生 Error 窗，主进程事件循环
 * 随之停住——Fastify 的请求全部挂在 syscall 里，客户端看起来就是「API 全超时、
 * TCP 能连但不回包」，而窗口本身并不算卡死（IsHungAppWindow=False）。
 * 一个可以在后台循环复发的写日志错误（如父 shell 退出导致的 stdout EPIPE）
 * 就足以把整个客户端锁死。所以这里改成只落盘 + 弹非阻塞通知，进程继续跑。
 */
process.on('uncaughtException', (error) => {
  try {
    logger.error('main', '未捕获异常（进程继续运行）', error instanceof Error ? `${error.message}\n${error.stack ?? ''}` : String(error))
  } catch {
    /* 日志本身再失败也不能再抛 */
  }
})
process.on('unhandledRejection', (reason) => {
  try {
    logger.error('main', '未处理的 Promise 拒绝', reason instanceof Error ? `${reason.message}\n${reason.stack ?? ''}` : String(reason))
  } catch {
    /* 同上 */
  }
})

app.on('window-all-closed', () => {
  // 有托盘时窗口全没了也不退出：点 X 只是 hide，真退出走托盘菜单。
  // 没有托盘就必须照旧退出，否则窗口关了就再也回不来了（后台进程还占着端口）。
  if (process.platform === 'darwin') return
  if (hasTray() && !isQuitting()) return
  dispatchService.stopScheduler()
  app.quit()
})

let shutdownDone = false
app.on('before-quit', (event) => {
  // 走到这里说明是**真的要退出**（托盘菜单、Cmd+Q、/api/app/quit 都算），
  // 先放行窗口的 close 处理器，否则它会把这次退出又拦成「收进托盘」。
  beginQuit()
  dispatchService.stopScheduler()
  if (shutdownDone) return
  event.preventDefault()
  shutdownDone = true
  closeDb()
  app.quit()
})

/**
 * 启动 / 退出埋点。
 *
 * 用户报「闪退」时，日志里此前**一行都看不出是哪份客户端在跑、为什么退出**：
 * 只有业务日志，没有身份和退出原因，只能靠猜。这里把 exe 路径、版本、
 * 是否打包版、pid、数据目录都记下来；退出时记下是否正常退出。
 * 有了这两行，下次再报「闪退」就能直接分辨是哪份程序、有没有走到正常退出路径。
 */
logger.info(
  'main',
  `客户端启动：version=${app.getVersion()} packaged=${app.isPackaged} pid=${process.pid} exe=${process.execPath}`,
  `userData=${app.getPath('userData')}`,
)
app.on('will-quit', () => {
  logger.info('main', `客户端退出：pid=${process.pid}`, `uptime=${Math.round(process.uptime())}s`)
})
