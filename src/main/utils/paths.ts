import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'

export const APP_NAME = 'wenqiao-dispatch'
// 保留历史存储目录，改产品名不能切换数据库或平台登录态。
export const DATA_DIR_NAME = 'muyu-dispatch'

/**
 * Electron 运行时用 app.getPath('userData')；
 * 纯 Node（MCP 独立模式 / 冒烟 / CI）回落到一个**等价的**系统目录，
 * 从而与 Electron 模式共用同一份数据库和端口文件——这点很关键，
 * 否则 MCP 与客户端会各读各的库。
 */
function fallbackUserData(): string {
  const home = os.homedir()
  switch (process.platform) {
    case 'win32':
      return process.env.APPDATA
        ? path.join(process.env.APPDATA, DATA_DIR_NAME)
        : path.join(home, 'AppData', 'Roaming', DATA_DIR_NAME)
    case 'darwin':
      return path.join(home, 'Library', 'Application Support', DATA_DIR_NAME)
    default:
      return process.env.XDG_DATA_HOME
        ? path.join(process.env.XDG_DATA_HOME, DATA_DIR_NAME)
        : path.join(home, '.local', 'share', DATA_DIR_NAME)
  }
}

export function resolveUserDataDir(): string {
  try {
    // 动态 require，避免在无 electron 的环境里顶层 import 直接崩
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('electron')
    const app = mod?.app ?? mod?.default?.app
    if (app && typeof app.getPath === 'function') return app.getPath('userData')
  } catch {
    /* 非 Electron 环境，走回落 */
  }
  if (process.env.MUYU_DATA_DIR) return process.env.MUYU_DATA_DIR
  const dir = fallbackUserData()
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export function resolveDbPath(): string {
  const dir = resolveUserDataDir()
  fs.mkdirSync(dir, { recursive: true })
  return path.join(dir, 'muyu-dispatch.db')
}

/** 浏览器 Profile 隔离目录：每个平台账号一个独立 partition，登录态互不干扰。 */
export function resolveProfilesDir(): string {
  const dir = path.join(resolveUserDataDir(), 'profiles')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
