/**
 * `/api/hub/*` —— 网页 ↔ 本地客户端的私有通道。
 *
 * 与既有的 `/api/*`（给本机脚本/MCP 用，无鉴权）刻意隔离：
 *   - 只挂在这一条前缀上的 hook 里做 Origin 校验 + JWT 验签；
 *   - 网页带来的身份是**服务端签发的短效 JWT**，客户端离线验签，
 *     不用手输配对码，也不把长期凭据交给客户端。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { hubConfig, hubEnabled, isAllowedOrigin } from './config'
import { emit, openEventStream, subscriberCount } from './events'
import { COMMAND_NAMES, runCommand, snapshot } from './commands'
import { JwtError, verifyJwt, type JwtClaims } from './jwks'
import { logger } from '../utils/logger'

interface HubAuth {
  claims: JwtClaims
  origin: string
}

declare module 'fastify' {
  interface FastifyRequest {
    hubAuth?: HubAuth
  }
}

const HUB_PREFIX = '/api/hub/'

function corsHeaders(origin: string): Record<string, string> {
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '600',
    // 允许网页读取这些头：否则 401 的 code 在前端拿不到，只能看到 network error
    'access-control-expose-headers': 'x-hub-code',
    // 公网页面（https）访问 127.0.0.1 属于 Private Network Access：
    // Chrome 会先发预检，并要求响应显式允许，否则请求在预检阶段就被拦掉。
    'access-control-allow-private-network': 'true',
    vary: 'origin',
  }
}

/**
 * 取出待验的 token。
 *
 * SSE 的 `EventSource` 不能带自定义头，所以 `?token=` 也接受——
 * 但只在这条**已限制 Origin、且只监听 127.0.0.1** 的通道上。
 */
function bearerOf(req: FastifyRequest): string | null {
  const header = req.headers.authorization
  if (typeof header === 'string' && header.startsWith('Bearer ')) return header.slice(7).trim()
  const query = req.query as { token?: unknown } | undefined
  if (typeof query?.token === 'string' && query.token) return query.token
  return null
}

function reject(reply: FastifyReply, status: number, code: string, message: string, origin?: string) {
  if (origin) void reply.headers(corsHeaders(origin))
  void reply.headers({ 'x-hub-code': code })
  return reply.code(status).send({ ok: false, error: { code, message } })
}

export async function registerHubRoutes(
  app: FastifyInstance,
  opts: { port: number } = { port: 0 },
): Promise<void> {
  /**
   * 没配置站点就不挂这条通道。
   *
   * hub 是可选能力：独立使用时没有任何网页要连进来，挂上它只会多开一个
   * 能被浏览器驱动的入口。配置了 `HUB_ISSUER` 才启用。
   */
  if (!hubEnabled()) {
    logger.info('hub', '未配置 HUB_ISSUER，网页通道未启用（本地功能不受影响）')
    return
  }

  const config = hubConfig()

  /**
   * 端口发现用：网页在不知道 token 的情况下也要能判断「这台机器上有没有客户端」。
   * 只回不敏感的信息，且仍然限制 Origin。
   */
  app.options(`${HUB_PREFIX}*`, async (req, reply) => {
    const origin = req.headers.origin
    if (!isAllowedOrigin(origin, config.allowedOrigins)) {
      return reply.code(403).send({ ok: false, error: { code: 'origin_forbidden', message: '来源不被允许' } })
    }
    void reply.headers(corsHeaders(origin!))
    return reply.code(204).send()
  })

  app.get(`${HUB_PREFIX}health`, async (req, reply) => {
    const origin = req.headers.origin
    if (origin && !isAllowedOrigin(origin, config.allowedOrigins)) {
      return reply.code(403).send({ ok: false, error: { code: 'origin_forbidden', message: '来源不被允许' } })
    }
    if (origin) void reply.headers(corsHeaders(origin))
    return {
      ok: true,
      app: 'wenqiao-dispatch',
      hub: 1,
      port: opts.port || null,
      issuer: config.issuer,
      /** 网页据此判断「这条连接后面有没有人正连着」，用于 UI 展示 */
      subscribers: subscriberCount(),
      serverTime: Date.now(),
    }
  })

  /** 只对 hub 前缀做鉴权：既有 /api/* 的行为一个字都不改。 */
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith(HUB_PREFIX)) return
    // 预检与健康检查已在上面单独处理
    if (req.method === 'OPTIONS' || req.url.startsWith(`${HUB_PREFIX}health`)) return

    const origin = req.headers.origin
    if (!isAllowedOrigin(origin, config.allowedOrigins)) {
      logger.warn('hub', `拒绝来源 ${origin ?? '(无 Origin)'} 的请求 ${req.url}`)
      return reject(reply, 403, 'origin_forbidden', '来源不被允许', origin)
    }

    const token = bearerOf(req)
    if (!token) return reject(reply, 401, 'missing_token', '缺少访问令牌', origin)

    try {
      const claims = await verifyJwt(token, { jwksUrl: config.jwksUrl, issuer: config.issuer })
      req.hubAuth = { claims, origin: origin! }
    } catch (e) {
      const code = e instanceof JwtError ? e.code : 'invalid_token'
      const message = e instanceof Error ? e.message : String(e)
      logger.warn('hub', `令牌校验失败 code=${code}`, message)
      return reject(reply, 401, code, message, origin)
    }
  })

  /** 当前连接身份：网页用它显示「已连接为 xxx@...」 */
  app.get(`${HUB_PREFIX}session`, async (req, reply) => {
    const auth = req.hubAuth!
    void reply.headers(corsHeaders(auth.origin))
    return {
      ok: true,
      data: {
        subject: auth.claims.sub ?? null,
        email: (auth.claims.email as string | undefined) ?? null,
        name: (auth.claims.name as string | undefined) ?? null,
        issuer: auth.claims.iss ?? null,
        expiresAt: typeof auth.claims.exp === 'number' ? auth.claims.exp * 1000 : null,
        commands: COMMAND_NAMES,
      },
    }
  })

  /** 命令入口：网页所有动作都走这一条 POST */
  app.post(`${HUB_PREFIX}command`, async (req, reply) => {
    const auth = req.hubAuth!
    void reply.headers(corsHeaders(auth.origin))
    const body = (req.body ?? {}) as { command?: unknown; payload?: unknown }
    const result = await runCommand(body.command, body.payload)
    // 命令级失败用 200 + ok:false：网页要能读到 code/message，而不是被 fetch 抛掉
    return reply.code(result.ok ? 200 : 400).send(result)
  })

  /** 快照：网页重连后补齐断线期间的变化 */
  app.get(`${HUB_PREFIX}snapshot`, async (req, reply) => {
    const auth = req.hubAuth!
    void reply.headers(corsHeaders(auth.origin))
    return snapshot()
  })

  /** SSE 长连接：客户端 → 网页的所有状态变化都从这里推出去 */
  app.get(`${HUB_PREFIX}events`, async (req, reply) => {
    const auth = req.hubAuth!
    // 这条路由不走 Fastify 的 send：CORS 头必须交给 openEventStream 直接写进
    // writeHead，否则 reply.headers() 记下的那几个头一个都到不了浏览器。
    const id = openEventStream(reply, auth.origin, config.heartbeatMs, corsHeaders(auth.origin))
    emit({ type: 'connected', data: { subscriberId: id, serverTime: Date.now() } })
    logger.info('hub', `网页已连接（订阅 ${subscriberCount()} 条）`)
    // hijack 之后不能再 return body，等 close 事件自己清理
    return reply
  })
}
