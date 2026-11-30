/**
 * 独立服务模式：不启动 Electron 窗口，只跑 Fastify 本地 API。
 *
 * 用途：
 *  1) MCP 在客户端没开时也能读写文章/查看分发结果（真正开浏览器发布仍需客户端）
 *  2) 无 GUI 环境（服务器/CI/远程桌面）下做冒烟与联调
 *  3) 排查数据层问题时不必拉起整个 Electron
 */
import { startHttpServerAuto, DEFAULT_PORT } from './http'
import { dispatchService } from '../services/dispatch-service'
import { closeDb } from '../db'

async function main() {
  // 独立服务不写端口文件，避免覆盖客户端端口让 MCP 连错目标
  await startHttpServerAuto(DEFAULT_PORT, 20, { skipPortFile: true })

  // No automatic publishing/recovery here: this process owns no Electron attempt windows.
  // Explicit API actions remain available, but only the single-instance desktop scans the queue.

  let shuttingDown = false
  const shutdown = () => {
    if (shuttingDown) return
    shuttingDown = true
    dispatchService.stopScheduler()
    closeDb()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
