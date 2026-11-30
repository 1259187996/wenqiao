import fs from 'node:fs'
import path from 'node:path'
import { resolveUserDataDir } from './paths'

/**
 * 落盘日志。之前只有 console.log，客户端一关就什么都查不到，
 * 平台自动化这类「现场才知道发生了什么」的问题完全没法定位。
 *
 * 位置：%APPDATA%\muyu-dispatch\logs\YYYY-MM-DD.log
 */
const MAX_BYTES = 4 * 1024 * 1024
let dirReady = false
let logDir = ''

function ensureDir(): string {
  if (dirReady) return logDir
  logDir = path.join(resolveUserDataDir(), 'logs')
  try {
    fs.mkdirSync(logDir, { recursive: true })
    dirReady = true
  } catch {
    dirReady = false
  }
  return logDir
}

function file(): string {
  const d = ensureDir()
  if (!d) return ''
  return path.join(d, `${new Date().toISOString().slice(0, 10)}.log`)
}

function rotate(p: string) {
  try {
    const st = fs.statSync(p)
    if (st.size > MAX_BYTES) {
      fs.renameSync(p, p.replace(/\.log$/, `.${Date.now()}.log`))
    }
  } catch {
    /* 文件还不存在 */
  }
}

function ts(): string {
  return new Date().toTimeString().slice(0, 8) + '.' + String(Date.now() % 1000).padStart(3, '0')
}

export type Level = 'INFO' | 'WARN' | 'ERROR' | 'DEBUG'

function write(level: Level, tag: string, msg: string, extra?: unknown) {
  const line = `[${ts()}] ${level} ${tag} ${msg}${extra === undefined ? '' : ' ' + safe(extra)}`
  /**
   * ⚠️ 控制台输出必须包 try/catch。
   *
   * 从 `electron dist/main/index.js` 启动时，stdout 是父进程的管道；父 shell 一退出
   * 管道就断，console.log 会抛 `EPIPE: broken pipe, write`。它此前在 try/catch 之外，
   * 异常一路冒到 Electron 默认的 uncaughtException 处理器，弹出**模态** Error 框，
   * 直接卡死主进程事件循环——表现是本地 API 全部超时、TCP 能连但不回包。
   * 日志只是辅助，任何情况下都不能反过来把主流程打挂。
   */
  try {
    if (level === 'ERROR') console.error(line)
    else if (level === 'WARN') console.warn(line)
    else console.log(line)
  } catch {
    /* stdout 已断开，静默忽略；落盘仍然继续 */
  }

  const p = file()
  if (!p) return
  try {
    rotate(p)
    fs.appendFileSync(p, line + '\n', 'utf8')
  } catch {
    /* 写不进去也不能影响主流程 */
  }
}

function safe(v: unknown): string {
  if (typeof v === 'string') return v
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

export const logger = {
  info: (tag: string, msg: string, extra?: unknown) => write('INFO', tag, msg, extra),
  warn: (tag: string, msg: string, extra?: unknown) => write('WARN', tag, msg, extra),
  error: (tag: string, msg: string, extra?: unknown) => write('ERROR', tag, msg, extra),
  debug: (tag: string, msg: string, extra?: unknown) => write('DEBUG', tag, msg, extra),
  /** 日志目录，用于 UI 上「打开日志目录」 */
  dir: () => (ensureDir() || ''),
}
