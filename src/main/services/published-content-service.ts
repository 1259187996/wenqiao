import { publicContentUrl } from '../../shared/published-content-policy'
import { count, desc, eq } from 'drizzle-orm'
import { z } from 'zod'
import { getDb } from '../db'
import { accounts, contentSyncStates, publishedContents, type Account } from '../db/schema'
import { readPublishedPage, SUPPORTED_CONTENT_PLATFORMS } from '../platform/published-content'
import type { PublishedContentList, PublishedContentSync } from '../platform/published-content-types'

export class PublishedContentError extends Error {
  constructor(message: string, public readonly statusCode: number) { super(message) }
}

function validInteger(value: unknown, minimum: number, name: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new PublishedContentError(`${name} 必须是${minimum ? '正' : '非负'}安全整数`, 400)
  }
  return value
}

function accountFor(id: unknown): Account {
  validInteger(id, 1, '账号 ID')
  const account = getDb().select().from(accounts).where(eq(accounts.id, id as number)).get()
  if (!account) throw new PublishedContentError('账号不存在或已删除', 404)
  return account
}

function supported(platform: string): boolean {
  return (SUPPORTED_CONTENT_PLATFORMS as readonly string[]).includes(platform)
}

const webUrl = z.string().max(8192).refine((value) => {
  try { const u = new URL(value); return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password } catch { return false }
})
const pageSchema = z.object({
  items: z.array(z.object({
    externalId: z.string().trim().min(1).max(512),
    title: z.string().min(1).max(10000),
    url: webUrl.nullable(),
    coverUrl: webUrl.nullable(),
    publishedAt: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).nullable(),
    contentType: z.string().min(1).max(256),
    platformStatus: z.string().min(1).max(1000),
  })).max(50),
  nextCursor: z.string().min(1).max(16384).nullable(),
})
const jobs = new Map<number, Promise<PublishedContentSync>>()

export const publishedContentService = {
  list(accountId: number, offset = 0): PublishedContentList {
    const account = accountFor(accountId)
    validInteger(offset, 0, 'offset')
    const db = getDb()
    const state = db.select().from(contentSyncStates).where(eq(contentSyncStates.accountId, accountId)).get()
    return {
      supported: supported(account.platform),
      items: db.select().from(publishedContents).where(eq(publishedContents.accountId, accountId))
        .orderBy(desc(publishedContents.publishedAt), desc(publishedContents.id)).limit(50).offset(offset).all(),
      total: db.select({ total: count() }).from(publishedContents).where(eq(publishedContents.accountId, accountId)).get()!.total,
      lastSyncedAt: state?.lastSyncedAt ?? null,
      lastError: state?.lastError ?? null,
      nextCursor: state?.nextCursor ?? null,
    }
  },

  /**
   * 按标题在已发布列表里找回真正的文章地址。
   *
   * 发布成功那一刻页面上往往只有引导页（百家号是 `/builder/rc/clue`），公开链接要等
   * 平台把稿子挂到列表里才存在。这里同步一次列表再按标题认领，认不到就回 null——
   * 调用方据此保留原样，而不是把引导页当成文章地址存下来。
   */
  async findUrlByTitle(accountId: number, title: string): Promise<string | null> {
    const account = accountFor(accountId)
    if (!supported(account.platform)) return null
    const wanted = title.trim()
    if (!wanted) return null
    try {
      await publishedContentService.sync(accountId)
    } catch {
      // 同步失败不该影响已经成功的发布，下一次巡检还会再试。
      return null
    }
    const rows = getDb().select().from(publishedContents).where(eq(publishedContents.accountId, accountId)).all()
    const hit = rows.find((row) => row.title.trim() === wanted && row.url)
    return hit?.url ?? null
  },

  async sync(accountId: number, more = false): Promise<PublishedContentSync> {
    const account = accountFor(accountId)
    if (typeof more !== 'boolean') throw new PublishedContentError('more 必须是布尔值', 400)
    if (!supported(account.platform)) throw new PublishedContentError('该平台暂不支持读取已发布内容', 400)
    const pending = jobs.get(accountId)
    if (pending) return pending
    const job = syncAccount(account, more)
    jobs.set(accountId, job)
    try { return await job } finally { if (jobs.get(accountId) === job) jobs.delete(accountId) }
  },
}

function stillSameAccount(account: Account): boolean {
  const current = getDb().select().from(accounts).where(eq(accounts.id, account.id)).get()
  return !!current && current.platform === account.platform && current.partition === account.partition && current.createdAt === account.createdAt
}

async function syncAccount(account: Account, more: boolean): Promise<PublishedContentSync> {
  const db = getDb()
  const prior = db.select().from(contentSyncStates).where(eq(contentSyncStates.accountId, account.id)).get()
  // A terminal cursor means no remote work, not "start again". Refresh is explicit.
  if (more && prior?.lastSyncedAt != null && prior.nextCursor === null) {
    return { ...publishedContentService.list(account.id), syncedCount: 0 }
  }
  try {
    const raw = await readPublishedPage(account, more ? prior?.nextCursor ?? undefined : undefined)
    const parsed = pageSchema.safeParse(raw)
    if (!parsed.success) throw new Error('平台内容响应格式异常，请重新登录后重试或更新客户端')
    const page = parsed.data
    const now = Date.now()
    db.transaction((tx) => {
      if (!stillSameAccount(account)) throw new PublishedContentError('账号已删除或已更换，已取消同步', 404)
      for (const item of page.items) {
        const values = { ...item, accountId: account.id, platform: account.platform, lastSeenAt: now }
        tx.insert(publishedContents).values(values).onConflictDoUpdate({
          target: [publishedContents.accountId, publishedContents.externalId],
          set: values,
        }).run()
      }
      tx.insert(contentSyncStates).values({ accountId: account.id, lastSyncedAt: now, lastError: null, nextCursor: page.nextCursor })
        .onConflictDoUpdate({ target: contentSyncStates.accountId, set: { lastSyncedAt: now, lastError: null, nextCursor: page.nextCursor } }).run()
    })
    return { ...publishedContentService.list(account.id), syncedCount: new Set(page.items.map((item) => item.externalId)).size }
  } catch (error) {
    if (!stillSameAccount(account)) throw new PublishedContentError('账号已删除或已更换，已取消同步', 404)
    const message = error instanceof Error ? error.message : String(error)
    // Only lastError changes: successful snapshots, timestamps and continuation cursor survive.
    db.insert(contentSyncStates).values({ accountId: account.id, lastError: message })
      .onConflictDoUpdate({ target: contentSyncStates.accountId, set: { lastError: message } }).run()
    throw new PublishedContentError(`同步失败：${message}`, 502)
  }
}

/** Only public article routes on exact official hosts may reach the system browser. */
export function checkedContentUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length > 8192) throw new PublishedContentError('无效的原文链接', 400)
  if (!publicContentUrl(value)) throw new PublishedContentError('仅支持 HTTPS 平台原文链接', 400)
  return value
}

export async function openPublishedContent(value: unknown): Promise<{ ok: true }> {
  const url = checkedContentUrl(value)
  const electron = require('electron') as typeof import('electron') | string
  const shell = typeof electron === 'object' ? electron.shell : undefined
  if (!shell?.openExternal) throw new PublishedContentError('当前环境无法打开系统浏览器', 503)
  await shell.openExternal(url)
  return { ok: true }
}
