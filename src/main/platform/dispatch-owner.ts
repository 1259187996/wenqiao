import fs from 'node:fs'
import path from 'node:path'
import { APP_NAME } from '../utils/paths'

/** 端口记录文件里我们关心的字段 */
interface OwnerMarker {
  port?: unknown
  pid?: unknown
  ts?: unknown
}

/**
 * 该端口上的服务是不是「另一个文桥客户端」。
 *
 * 只看 pid 存活是不够的：Windows 会复用 pid，`muyu-port.json` 又从不删除
 * （它由 `writePortFile` 在启动时写入，正常退出时不清）。于是上一次运行留下的
 * pid 一旦被系统分配给了别的进程，新启动的客户端就会误判「原客户端还在跑」，
 * 弹出「无法安全启动发布队列」然后退出 —— 用户看到的就是「双击没反应 / 闪退」。
 *
 * 真正能证明「对面是文桥」的是端口上那个 `/api/health` 自报的应用名。
 */
async function respondsAsClient(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(1500),
    })
    if (!res.ok) return false
    const body = (await res.json()) as { app?: unknown } | null
    return body?.app === APP_NAME
  } catch {
    return false
  }
}

/**
 * 判断启动前是否还有「旧的、不认识单实例锁的」客户端持有着发布队列。
 *
 * 返回 `true` 表示原客户端已经退出（可以安全恢复中断任务），
 * 抛错表示无法确认或确认仍在运行（调用方应拒绝启动并说明原因）。
 */
export async function checkDispatchStartupOwner(
  userData: string,
  probe: (pid: number) => void = (pid) => {
    process.kill(pid, 0)
  },
  alive: (port: number) => Promise<boolean> = respondsAsClient,
): Promise<boolean> {
  let marker: unknown
  try {
    marker = JSON.parse(fs.readFileSync(path.join(userData, 'muyu-port.json'), 'utf8'))
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw new Error('无法确认原客户端是否已停止：本地端口记录不可读，请先核对原客户端')
  }
  const raw = marker as OwnerMarker | null
  const pid = raw?.pid
  if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid < 1)
    throw new Error('无法确认原客户端是否已停止：进程记录无效')
  if (pid === process.pid) return true

  try {
    probe(pid)
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ESRCH') return true
    throw new Error('无法确认原客户端是否已停止，请先退出原客户端并核对任务')
  }

  /**
   * pid 还活着，但**不代表它还是文桥**。
   *
   * 拿端口自报的身份来分辨：对面答得上 `/api/health` 且 app 名一致才算真的还在跑；
   * 答不上（连不上 / 端口被别人占 / 返回别的服务）说明 pid 已被复用，记录是陈旧的。
   */
  const port = raw?.port
  if (typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535) {
    if (await alive(port)) throw new Error('其他客户端仍在运行，请先安全退出原客户端，不能并行恢复或启动发布队列')
    return true
  }
  throw new Error('其他客户端仍在运行，请先安全退出原客户端，不能并行恢复或启动发布队列')
}
