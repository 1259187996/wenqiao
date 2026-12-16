import Fastify from 'fastify'
import { z } from 'zod'
import fs from 'node:fs'
import path from 'node:path'
import { articleService } from '../services/article-service'
import { accountService } from '../services/account-service'
import { publishedContentService, openPublishedContent, PublishedContentError } from '../services/published-content-service'
import { accountCreate, accountPatch } from '../services/account-validation'
import { checkAllAndSync, getLoginWatchState, setCheckInterval, DEFAULT_INTERVAL_MIN } from '../services/login-watch'
import { dispatchService, validateFor, warnFor } from '../services/dispatch-service'
import { PLATFORM_KEYS, SPECS } from '../platform/specs'
import { searchZhihuQuestionsWithAccount } from '../platform/zhihu-answer'
import type { PlatformKey } from '../platform/types'
import { APP_NAME, resolveUserDataDir } from '../utils/paths'
import { writeCliRuntime } from '../utils/cli-runtime'
import { getSqlite } from '../db'
import { registerHubRoutes } from '../hub/routes'

/** 默认端口；可用 MUYU_PORT 覆盖（多实例/端口冲突时用） */
export const DEFAULT_PORT = Number(process.env.MUYU_PORT || 17890)

const articleCreate = z.object({
  title: z.string().min(1),
  content: z.string().default(''),
  summary: z.string().optional(),
  tags: z.string().optional(),
  coverPath: z.string().optional(),
  imagesJson: z.string().optional(),
  videoPath: z.string().optional(),
  format: z.enum(['article', 'image_text', 'video', 'answer']).optional(),
  targetUrl: z.string().optional(),
  targetQuery: z.string().optional(),
  form: z.enum(['image', 'video', 'article']).optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
})

/**
 * ⚠️ PATCH schema 必须**逐个字段显式声明**，不能用 articleCreate.partial()。
 *
 * articleCreate 里 content 带 `.default('')`，被 .partial() 包成
 * ZodOptional(ZodDefault(...)) 后，请求里不带该字段时默认值仍会生效，
 * 于是「只改标题」的 PATCH 会把正文、摘要、标签一并清空——真实事故。
 */
const articlePatch = z.object({
  title: z.string().min(1).optional(),
  content: z.string().optional(),
  summary: z.string().nullable().optional(),
  tags: z.string().nullable().optional(),
  coverPath: z.string().nullable().optional(),
  imagesJson: z.string().nullable().optional(),
  videoPath: z.string().nullable().optional(),
  format: z.enum(['article', 'image_text', 'video', 'answer']).nullable().optional(),
  targetUrl: z.string().nullable().optional(),
  targetQuery: z.string().nullable().optional(),
  form: z.enum(['image', 'video', 'article']).nullable().optional(),
  status: z.enum(['draft', 'published', 'archived']).optional(),
})

export const PORT_FILE = 'muyu-port.json'

/** 惰性取 electron 的 app，非 Electron 环境（独立服务/冒烟）直接忽略 */
function quitElectron(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('electron') as { app?: { quit(): void } } | string
    if (typeof mod === 'object' && mod !== null && typeof mod.app?.quit === 'function') {
      mod.app.quit()
      return true
    }
  } catch {
    /* 非 Electron 环境 */
  }
  return false
}

/** 把实际监听端口写进 userData，供 MCP / 外部脚本发现 */
export function writePortFile(port: number) {
  try {
    const file = path.join(resolveUserDataDir(), PORT_FILE)
    fs.writeFileSync(file, JSON.stringify({ port, pid: process.pid, ts: Date.now() }))
    writeCliRuntime(path.dirname(file), process.execPath)
  } catch (e) {
    console.warn('[http] 写端口文件失败：', e instanceof Error ? e.message : e)
  }
}

const dispatchCreate = z.object({
  articleId: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  accountIds: z.array(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)).min(1),
  /** 毫秒时间戳；不传则立即执行 */
  scheduledAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  /**
   * 明确承认「这篇文章在这个账号上可能已经发出去了，我仍要再发一次」。
   *
   * 不传时，如果同一篇文章在该账号上还有 needs_review / possibly_sent 的任务，
   * 直接 409 —— 这是防重复发布的最后一道闸（2026-11-21 头条号那次 3 篇重复的教训）。
   * 只有在平台上核对过、确认要重发时才传 true。
   */
  allowDuplicateRisk: z.boolean().optional(),
}).strict()

export async function startHttpServer(
  port: number = DEFAULT_PORT,
  opts: { skipPortFile?: boolean } = {},
) {
  const app = Fastify({ logger: false })

  app.addHook('onError', async (_req, _res, err) => {
    console.error('[http]', err)
  })

  app.get('/api/health', async () => ({ ok: true, port, app: APP_NAME, cliVersion: 1 }))

  /**
   * 优雅退出。
   *
   * ⚠️ 用任务管理器强杀 Electron 会丢掉尚未落盘的 Cookie，
   *    表现为「明明扫码登录过，下次启动又变未登录」。重启前先调这个接口。
   */
  app.post('/api/app/quit', async () => {
    setTimeout(() => quitElectron(), 200)
    return { ok: true, message: '客户端即将退出' }
  })

  app.get('/api/platforms', async () =>
    PLATFORM_KEYS.map((k) => ({
      key: k,
      name: SPECS[k].name,
      editorUrl: SPECS[k].editorUrl,
      supportedFormats: SPECS[k].supportedFormats,
      defaultFormat: SPECS[k].defaultFormat,
      rules: SPECS[k].rules,
    })),
  )

  // ---------- 文章 ----------
  app.get('/api/articles', async (req) => {
    const q = req.query as { status?: string; format?: string }
    return articleService.list(q.status, q.format)
  })
  app.get('/api/articles/:id', async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const a = articleService.get(id)
    if (!a) return reply.code(404).send({ error: 'not found' })
    return a
  })
  app.post('/api/articles', async (req, reply) => {
    const parsed = articleCreate.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message })
    return articleService.create(parsed.data)
  })
  app.patch('/api/articles/:id', async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const parsed = articlePatch.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message })
    const a = articleService.update(id, parsed.data)
    if (!a) return reply.code(404).send({ error: 'not found' })
    return a
  })
  app.delete('/api/articles/:id', async (req) => {
    const id = Number((req.params as { id: string }).id)
    return { ok: articleService.remove(id) }
  })

  app.post('/api/zhihu/search-questions', async (req, reply) => {
    const body = z
      .object({
        query: z.string().min(1).max(200),
        accountId: z.number().int().positive().optional(),
        limit: z.number().int().min(1).max(20).optional(),
      })
      .safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: body.error.message })
    try {
      return await searchZhihuQuestionsWithAccount(body.data.query, {
        accountId: body.data.accountId,
        limit: body.data.limit,
      })
    } catch (e) {
      return reply.code(409).send({ error: e instanceof Error ? e.message : String(e) })
    }
  })

  // ---------- 平台账号 ----------
  app.get('/api/accounts', async () => accountService.list())
  app.post('/api/accounts', async (req, reply) => {
    const parsed = accountCreate.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message })
    const acc = accountService.create(parsed.data.platform, parsed.data.note, parsed.data.tags)
    // 建号后直接弹登录窗，用户扫码即可；开窗失败不影响建号（无 GUI 环境下会失败）
    try {
      accountService.openLogin(acc.id)
    } catch (e) {
      console.warn('[http] 打开登录窗失败：', e instanceof Error ? e.message : e)
    }
    return acc
  })
  app.patch('/api/accounts/:id', async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const parsed = accountPatch.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message })
    const acc = accountService.update(id, parsed.data)
    if (!acc) return reply.code(404).send({ error: 'not found' })
    return acc
  })
  // 全部校验：UI 上的「全部校验」按钮和定时巡检共用这一条
  app.post('/api/accounts/check-all', async (req) => {
    const body = (req.body ?? {}) as { reason?: string }
    return checkAllAndSync(body.reason ?? '手动')
  })
  // 自动巡检间隔（分钟，0 = 关闭）
  app.get('/api/settings/login-watch', async () => getLoginWatchState())
  app.post('/api/settings/login-watch', async (req) => {
    const body = (req.body ?? {}) as { intervalMin?: number }
    return setCheckInterval(Number(body.intervalMin ?? DEFAULT_INTERVAL_MIN))
  })
  app.delete('/api/accounts/:id', async (req) => {
    const id = Number((req.params as { id: string }).id)
    return { ok: accountService.remove(id) }
  })
  // 打开登录窗并等待扫码完成：命中登录特征即刷盘 cookie 并标记 online
  app.post('/api/accounts/:id/wait-login', async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const body = (req.body ?? {}) as { timeoutMs?: number }
    try {
      return await accountService.waitForLogin(
        id,
        typeof body.timeoutMs === 'number' ? body.timeoutMs : 180000,
      )
    } catch (e) {
      return reply.code(409).send({ error: e instanceof Error ? e.message : String(e) })
    }
  })
  app.post('/api/accounts/:id/login', async (req) => {
    const id = Number((req.params as { id: string }).id)
    return accountService.openLogin(id)
  })
  // 现场抓取：打开页面并把 URL/标题/文本/按钮文案带回来，用于排查登录判定与 selector
  app.post('/api/accounts/:id/inspect', async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const body = (req.body ?? {}) as { url?: string; waitMs?: number }
    try {
      return await accountService.inspect(
        id,
        body.url,
        typeof body.waitMs === 'number' ? body.waitMs : 3000,
      )
    } catch (e) {
      return reply.code(409).send({ error: e instanceof Error ? e.message : String(e) })
    }
  })
  // 诊断通道：在账号会话里执行 JS，用于校准 selector（本地应用，仅限 127.0.0.1）
  app.post('/api/accounts/:id/eval', async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const body = (req.body ?? {}) as { code?: string; url?: string; waitMs?: number }
    if (!body.code) return reply.code(400).send({ error: '缺少 code' })
    try {
      return {
        result: await accountService.evalDom(
          id,
          body.code,
          body.url,
          typeof body.waitMs === 'number' ? body.waitMs : 3000,
        ),
      }
    } catch (e) {
      return reply.code(409).send({ error: e instanceof Error ? e.message : String(e) })
    }
  })

  app.post('/api/accounts/:id/check', async (req) => {
    const id = Number((req.params as { id: string }).id)
    return (await accountService.checkStatus(id)) ?? { error: 'not found' }
  })

  // ---------- 平台已发布内容（独立缓存，只读同步） ----------
  const contentParams = z.object({ id: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)) })
  const contentQuery = z.object({ offset: z.string().regex(/^\d+$/).transform(Number).pipe(z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER)).optional() })
  const contentSync = z.object({ more: z.boolean().optional() }).strict()
  const contentError = (error: unknown, reply: import('fastify').FastifyReply) =>
    reply.code(error instanceof PublishedContentError ? error.statusCode : 500).send({ error: error instanceof Error ? error.message : String(error) })
  app.get('/api/accounts/:id/content', async (req, reply) => {
    const params = contentParams.safeParse(req.params)
    const query = contentQuery.safeParse(req.query)
    if (!params.success || !query.success) return reply.code(400).send({ error: '账号 ID 和 offset 必须是有效整数' })
    try { return publishedContentService.list(params.data.id, query.data.offset) } catch (error) { return contentError(error, reply) }
  })
  app.post('/api/accounts/:id/content/sync', async (req, reply) => {
    const params = contentParams.safeParse(req.params)
    const body = contentSync.safeParse(req.body ?? {})
    if (!params.success || !body.success) return reply.code(400).send({ error: '账号 ID 必须是正整数，more 必须是布尔值' })
    try { return await publishedContentService.sync(params.data.id, body.data.more) } catch (error) { return contentError(error, reply) }
  })
  app.post('/api/content/open', async (req, reply) => {
    const body = z.object({ url: z.string() }).strict().safeParse(req.body)
    if (!body.success) return reply.code(400).send({ error: '缺少有效原文链接' })
    try { return await openPublishedContent(body.data.url) } catch (error) { return contentError(error, reply) }
  })

  // ---------- 网页（工作台）↔ 客户端的本地通道 ----------
  // 浏览器标签页是客户端，本机进程是服务端：网页 POST 命令、客户端用 SSE 推状态。
  // 身份来自服务端签发的短效 JWT，客户端离线验签——没有配对码，也没有出站长连接。
  await registerHubRoutes(app, { port })


  // ---------- 分发 ----------
  app.get('/api/distributions', async (req) => {
    const q = req.query as { articleId?: string; status?: string }
    return dispatchService.list({
      articleId: q.articleId ? Number(q.articleId) : undefined,
      status: q.status,
    })
  })
  // CLI 入队前体检：此接口不创建任务，不会触发调度器。
  app.post('/api/distributions/preflight', async (req, reply) => {
    const parsed = dispatchCreate.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message })
    const article = articleService.get(parsed.data.articleId)
    if (!article) return reply.code(404).send({ error: '文章不存在' })
    const checks = []
    for (const id of parsed.data.accountIds) {
      const account = accountService.get(id)
      if (!account) return reply.code(404).send({ error: `账号 ${id} 不存在` })
      const platform = account.platform as PlatformKey
      if (!SPECS[platform]) return reply.code(400).send({ error: `不支持的平台：${platform}` })
      checks.push({ accountId: id, platform, problems: validateFor(article, platform), warnings: warnFor(article, platform) })
    }
    return { checks }
  })
  app.post('/api/distributions', async (req, reply) => {
    const parsed = dispatchCreate.safeParse(req.body)
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.message })
    // 账号不存在时 create 会抛 DispatchError(404)，这里必须把它翻译成真实状态码：
    // 不接住就落到 onError 变 500，网页那边分不清「参数错了」和「服务炸了」。
    try {
      return dispatchService.create(
        parsed.data.articleId,
        parsed.data.accountIds,
        parsed.data.scheduledAt,
        undefined,
        { allowDuplicateRisk: parsed.data.allowDuplicateRisk === true },
      )
    } catch (e) { return dispatchFailure(e, reply) }
  })
  const distributionId = (params: unknown) => z.object({ id: z.string().regex(/^[1-9]\d*$/).transform(Number).pipe(z.number().int().positive().max(Number.MAX_SAFE_INTEGER)) }).parse(params).id
  const dispatchFailure = (error: unknown, reply: import('fastify').FastifyReply) => {
    const status = error instanceof z.ZodError ? 400 : typeof (error as { statusCode?: unknown })?.statusCode === 'number' ? (error as { statusCode: number }).statusCode : 409
    return reply.code(status).send({ error: error instanceof Error ? error.message : String(error) })
  }
  app.post('/api/distributions/:id/run', async (req, reply) => {
    try { return await dispatchService.runOne(distributionId(req.params)) } catch (e) { return dispatchFailure(e, reply) }
  })
  app.post('/api/distributions/:id/cancel', async (req, reply) => {
    try { return { ok: true, ...dispatchService.cancel(distributionId(req.params)) } } catch (e) { return dispatchFailure(e, reply) }
  })
  app.post('/api/distributions/:id/retry', async (req, reply) => {
    try {
      const body = z.object({ duplicateRiskAcknowledged: z.boolean().optional() }).strict().parse(req.body ?? {})
      return dispatchService.retry(distributionId(req.params), body)
    } catch (e) { return dispatchFailure(e, reply) }
  })
  // 填充前即原子领取任务；交接后的 awaiting_manual 永不由调度器执行。
  app.post('/api/distributions/:id/fill', async (req, reply) => {
    try { return await dispatchService.fillOne(distributionId(req.params)) } catch (e) { return dispatchFailure(e, reply) }
  })
  app.post('/api/distributions/:id/reopen-manual', async (req, reply) => {
    try {
      const body = z.object({ attemptId: z.string().min(1).max(100) }).strict().parse(req.body)
      return dispatchService.reopenManual(distributionId(req.params), body.attemptId)
    } catch (e) { return dispatchFailure(e, reply) }
  })
  app.post('/api/distributions/:id/verify-manual', async (req, reply) => {
    try {
      const body = z.object({ attemptId: z.string().min(1).max(100) }).strict().parse(req.body)
      return await dispatchService.verifyManual(distributionId(req.params), body.attemptId)
    } catch (e) { return dispatchFailure(e, reply) }
  })
  app.post('/api/distributions/:id/confirm-manual', async (req, reply) => {
    try { return dispatchService.confirmManual(distributionId(req.params), req.body as never) } catch (e) { return dispatchFailure(e, reply) }
  })
  // 发布前置体检：内容不满足平台规则（如知乎标题少于 5 字、百家号缺封面）会静默存草稿，先查出来
  app.get('/api/distributions/:id/validate', async (req, reply) => {
    const id = Number((req.params as { id: string }).id)
    const d = dispatchService.get(id)
    if (!d) return reply.code(404).send({ error: 'not found' })
    const article = articleService.get(d.articleId)
    const account = accountService.get(d.accountId)
    if (!article || !account) return reply.code(404).send({ error: '文章或账号不存在' })
    const platform = account.platform as PlatformKey
    return {
      platform,
      name: SPECS[platform].name,
      rules: SPECS[platform].rules,
      /** 硬性阻断：任一存在即不该开浏览器 */
      problems: validateFor(article, platform),
      /** 软性提醒：不填也能发，但会影响效果（如公众号摘要） */
      warnings: warnFor(article, platform),
    }
  })

  // 探查也通过领取/提交标记；默认不点击发布，显式点击最多一次潜在投稿。
  app.post('/api/distributions/:id/probe', async (req, reply) => {
    try {
      const body = z.object({
        clickPublish: z.boolean().optional(),
        waitMs: z.number().int().min(0).max(30_000).optional(),
        clicks: z.number().int().min(1).max(3).optional(),
      }).strict().parse(req.body ?? {})
      return await dispatchService.probeOne(distributionId(req.params), {
        clickPublish: body.clickPublish ?? false, waitMs: body.waitMs ?? 2500, clicks: body.clicks ?? 1,
      })
    } catch (e) { return dispatchFailure(e, reply) }
  })
  app.post('/api/distributions/run-due', async () => {
    const n = await dispatchService.runDue()
    return { executed: n }
  })

  await app.listen({ host: '127.0.0.1', port })
  console.log(`[http] local API on http://127.0.0.1:${port}`)
  // 独立服务（预览/联调用）不抢写端口文件，否则会覆盖客户端的真实端口，导致 MCP 连错
  if (!opts.skipPortFile) writePortFile(port)
  return app
}

/**
 * 端口被占用时自动顺延（最多试 20 个），保证客户端一定能起来。
 * 真实端口落盘，MCP 通过读该文件连接，不必与客户端约定死端口。
 */
export async function startHttpServerAuto(
  base = DEFAULT_PORT,
  tries = 20,
  opts: { skipPortFile?: boolean } = {},
) {
  let lastErr: unknown
  for (let i = 0; i < tries; i++) {
    const p = base + i
    try {
      return await startHttpServer(p, opts)
    } catch (e) {
      const code = (e as NodeJS.ErrnoException)?.code
      if (code !== 'EADDRINUSE') throw e
      lastErr = e
      console.warn(`[http] 端口 ${p} 被占用，尝试 ${p + 1}`)
    }
  }
  throw lastErr ?? new Error('无可用端口')
}
