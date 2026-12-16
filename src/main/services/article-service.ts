import { eq, and, desc } from 'drizzle-orm'
import { getDb } from '../db'
import { articles, type Article, type NewArticle } from '../db/schema'

export function parseImagesJson(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string' && item.trim().length > 0) : []
  } catch {
    return []
  }
}

export function serializeImagesJson(images: string[] | null | undefined): string | null {
  if (!Array.isArray(images)) return null
  const cleaned = images.map((item) => item.trim()).filter(Boolean)
  return cleaned.length > 0 ? JSON.stringify(cleaned) : null
}

export const articleService = {
  list(status?: string, format?: string): Article[] {
    const db = getDb()
    const conds = []
    if (status) conds.push(eq(articles.status, status))
    if (format) conds.push(eq(articles.format, format))
    const q = db.select().from(articles).orderBy(desc(articles.updatedAt))
    return conds.length > 0 ? q.where(and(...conds)).all() : q.all()
  },

  get(id: number): Article | undefined {
    return getDb().select().from(articles).where(eq(articles.id, id)).get()
  },

  /** 网页那侧内容 id 对应的本地文章；同一份内容重复同步要落到同一条上。 */
  getByRemoteId(remoteArticleId: string): Article | undefined {
    return getDb().select().from(articles).where(eq(articles.remoteArticleId, remoteArticleId)).get()
  },

  create(data: Pick<NewArticle, 'title'> & Partial<NewArticle>): Article {
    const now = Date.now()
    const row: NewArticle = {
      title: data.title,
      content: data.content ?? '',
      summary: data.summary ?? null,
      coverPath: data.coverPath ?? null,
      imagesJson: data.imagesJson ?? null,
      videoPath: data.videoPath ?? null,
      format: data.format ?? null,
      targetUrl: data.targetUrl ?? null,
      targetQuery: data.targetQuery ?? null,
      form: data.form ?? null,
      tags: data.tags ?? null,
      status: data.status ?? 'draft',
      remoteArticleId: data.remoteArticleId ?? null,
      createdAt: now,
      updatedAt: now,
    }
    return getDb().insert(articles).values(row).returning().get()
  },

  update(id: number, patch: Partial<NewArticle>): Article | undefined {
    return getDb()
      .update(articles)
      .set({ ...patch, updatedAt: Date.now() })
      .where(eq(articles.id, id))
      .returning()
      .get()
  },

  remove(id: number): boolean {
    return getDb().delete(articles).where(eq(articles.id, id)).run().changes > 0
  },

  /**
   * 分发成功后把文章标记为已发布。
   *
   * - 只把 `draft` 提升为 `published`：`archived`（已归档）和已发布的不动，
   *   多次分发到多个平台时，第一次成功就已经代表文章发出去了。
   * - 不更新 `updated_at`：这是派生状态，不是内容编辑，
   *   否则文章列表的「最近修改」排序会被自动分发打乱。
   * - 返回是否真的发生了状态变更，供调用方判断要不要记日志。
   */
  markPublished(id: number): boolean {
    return (
      getDb()
        .update(articles)
        .set({ status: 'published' })
        .where(and(eq(articles.id, id), eq(articles.status, 'draft')))
        .run().changes > 0
    )
  },
}
