import { app, Menu, Notification, Tray, nativeImage, type NativeImage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { logger } from './utils/logger'

/**
 * 托盘常驻：点 X 只是收进托盘，进程继续跑。
 *
 * 用户 2026-11-23 要求：「希望右下角任务栏有个图标，避免有时候 X 掉了找不到。
 * 现在 X 掉了就是完全退出了吧？我觉得不应该这样，应该是缩小到任务栏。」
 *
 * 确实如此：修复之前的语义是关窗口 = 退进程。而发布任务是按分钟排队跑的，
 * 中途退掉等于把队列掐了；退掉之后还要重新双击快捷方式才能回来。
 * 所以这里把「关闭」改成「收进托盘」，真正的退出走托盘菜单的「退出文桥」。
 */
let tray: Tray | null = null
let quitting = false
let hinted = false

/** 正在退出：窗口的 close 处理器据此放行，不能拦成「收进托盘」。 */
export function isQuitting(): boolean {
  return quitting
}

/**
 * 托盘是否真的建起来了。
 *
 * 建不起来（图标缺失、系统限制）时**不能**再把关闭拦成 hide ——
 * 那样窗口一关就再也找不回来了，比原来的「关掉即退出」还糟。
 * 拿不到托盘就退回「关窗即退出」的老语义。
 */
export function hasTray(): boolean {
  return tray !== null
}

/** 必须在 app.quit() 之前调用，否则退出会被 close 处理器拦回来。 */
export function beginQuit(): void {
  quitting = true
}

function loadIcon(): NativeImage | null {
  // 图标由 scripts/build-shell-assets.cjs 从 build/ 拷进 dist/main/assets。
  // 不能直接读 build/：那是 electron-builder 的 buildResources，不进安装包，
  // 于是会出现「开发版有托盘、安装版没有」这种只在打包后才暴露的问题。
  const file = path.join(__dirname, 'assets', 'tray.png')
  let image: NativeImage
  try {
    if (!fs.existsSync(file)) {
      logger.warn('tray', '找不到托盘图标，托盘不创建', file)
      return null
    }
    image = nativeImage.createFromPath(file)
  } catch (error) {
    logger.warn('tray', '读取托盘图标失败', error instanceof Error ? error.message : String(error))
    return null
  }
  if (image.isEmpty()) {
    logger.warn('tray', '托盘图标为空，托盘不创建', file)
    return null
  }
  return image
}

/**
 * 第一次收进托盘时告诉用户「程序还在跑、去哪儿找」。
 *
 * 不说的话，用户看到窗口消失会以为已经退出，再双击快捷方式撞上单实例锁，
 * 得到的还是「文桥已经在运行」——这正是这次要他别再遇到的困惑。
 */
export function notifyHidden(): void {
  if (hinted) return
  hinted = true
  try {
    if (!Notification.isSupported()) return
    new Notification({
      title: '文桥还在后台运行',
      body: '窗口已收进右下角托盘。点托盘图标可以重新打开，或在托盘菜单里退出。',
      silent: true,
    }).show()
  } catch (error) {
    // 通知失败（没有通知权限、被系统策略拦掉）不影响收进托盘本身
    logger.warn('tray', '托盘提示未弹出', error instanceof Error ? error.message : String(error))
  }
}

export function installTray(opts: { onShow: () => void; onQuit: () => void }): void {
  if (tray) return
  const image = loadIcon()
  if (!image) return
  try {
    tray = new Tray(image)
  } catch (error) {
    logger.warn('tray', '创建托盘失败', error instanceof Error ? error.message : String(error))
    tray = null
    return
  }
  tray.setToolTip('文桥 · 内容分发工作台')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开主界面', click: () => opts.onShow() },
      { type: 'separator' },
      { label: '退出文桥', click: () => opts.onQuit() },
    ]),
  )
  // Windows 上左键点击 + 双击都给「打开」，不然菜单之外没有别的入口
  tray.on('click', () => opts.onShow())
  tray.on('double-click', () => opts.onShow())
  app.on('will-quit', () => {
    try {
      tray?.destroy()
    } catch {
      /* 退出路径上失败无所谓 */
    }
    tray = null
  })
  logger.info('tray', '托盘图标已创建')
}
