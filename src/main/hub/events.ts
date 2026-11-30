/**
 * SSE 连接表。
 *
 * 网页这一侧只有一个长期连接，但用户可能同时开多个标签页，
 * 所以这里维护一个集合：任何事件都广播给所有活着的连接。
 */
import type { FastifyReply } from 'fastify'

export interface HubEvent {
  /** 事件名：`snapshot` / `accounts.changed` / `dispatch.changed` / `ping` */
  type: string
  data: unknown
}

interface Subscriber {
  id: number
  reply: FastifyReply
  origin: string
  openedAt: number
}

const subscribers = new Map<number, Subscriber>()
let nextId = 1
let heartbeat: NodeJS.Timeout | null = null

/**
 * 打开一条 SSE 连接。
 *
 * 注意 Fastify 的 reply 一旦 `hijack()` 就不再走正常生命周期，
 * 必须自己管关闭；`raw` 的 `close` 事件是唯一可靠的清理时机。
 *
 * `headers` 必须由调用方传进来：`reply.headers()` 只是记在 reply 对象上，
 * 真正写出去要等 Fastify 自己 send；这里抢在它前面直接 `writeHead`，
 * 没传进来的头（尤其是 CORS 那几个）一个都不会出现在响应里，浏览器
 * 就会把这条跨域的事件流判成失败。
 */
export function openEventStream(
  reply: FastifyReply,
  origin: string,
  heartbeatMs: number,
  headers: Record<string, string> = {},
): number {
  const raw = reply.raw
  raw.writeHead(200, {
    ...headers,
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    // 关了 nginx 之类反代的缓冲，事件才能立刻到达
    'x-accel-buffering': 'no',
  })
  raw.write(': connected\n\n')
  reply.hijack()

  const id = nextId++
  const subscriber: Subscriber = { id, reply, origin, openedAt: Date.now() }
  subscribers.set(id, subscriber)
  ensureHeartbeat(heartbeatMs)

  const cleanup = (): void => {
    subscribers.delete(id)
  }
  raw.on('close', cleanup)
  raw.on('error', cleanup)
  return id
}

/** 心跳：中间设备常在 60 秒空闲后掐连接，注释行足够保活。 */
function ensureHeartbeat(intervalMs: number): void {
  if (heartbeat) return
  heartbeat = setInterval(() => {
    if (subscribers.size === 0) {
      stopHeartbeat()
      return
    }
    for (const sub of subscribers.values()) write(sub, { type: 'ping', data: { ts: Date.now() } })
  }, intervalMs)
  heartbeat.unref?.()
}

export function stopHeartbeat(): void {
  if (heartbeat) clearInterval(heartbeat)
  heartbeat = null
}

function write(sub: Subscriber, event: HubEvent): void {
  try {
    sub.reply.raw.write(`event: ${event.type}\ndata: ${JSON.stringify(event.data)}\n\n`)
  } catch {
    // 对端已断开但还没触发 close：丢掉它，别让一次写失败影响其他订阅者
    subscribers.delete(sub.id)
  }
}

/**
 * 广播一个事件。
 *
 * 这里**必须**吞掉所有异常：发布流程是长事务，一个断掉的网页标签
 * 不能把正在进行的发布打断。
 */
export function emit(event: HubEvent): void {
  if (subscribers.size === 0) return
  for (const sub of [...subscribers.values()]) write(sub, event)
}

export function subscriberCount(): number {
  return subscribers.size
}

/** 仅测试用 */
export function closeAll(): void {
  for (const sub of subscribers.values()) {
    try {
      sub.reply.raw.end()
    } catch {
      /* 已关闭 */
    }
  }
  subscribers.clear()
  stopHeartbeat()
}
