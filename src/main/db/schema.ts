import { sqliteTable, integer, text, index, uniqueIndex } from 'drizzle-orm/sqlite-core'

/**
 * 精简后的数据模型。
 *
 * 文章分发主线及独立的远端内容缓存：
 *   - articles：文章内容
 *   - accounts：平台账号与登录状态
 *   - distributions：发布任务与结果
 *   - settings：本地配置
 */

/** 文章 */
export const articles = sqliteTable(
  'articles',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    title: text('title').notNull(),
    /** 正文 Markdown（Source of Truth） */
    content: text('content').notNull().default(''),
    /** 摘要 / 导语，用于平台填「摘要」字段 */
    summary: text('summary'),
    /** 封面图本地绝对路径，可为空 */
    coverPath: text('cover_path'),
    /** 图集图文（`image_text`）的有序本地图片路径列表（JSON 字符串数组）。 */
    imagesJson: text('images_json'),
    /**
     * 视频本地绝对路径，可为空。
     *
     * 只存路径不存内容：视频是几十上百 MB 的二进制，塞进 SQLite 会让库迅速膨胀，
     * 也让每次查询都拖着它走。执行器按这个路径读文件、注入平台的上传控件。
     */
    videoPath: text('video_path'),
    /**
     * 统一内容载体：article（图文长文）/ image_text（图集图文）/ video（短视频）/ answer（问答回答）。
     * 老库为 NULL 时由 `resolveCarrier()` 兼容旧版 `form` 与媒体字段推导。
     */
    format: text('format'),
    /** 问答载体目标问题 URL（如知乎问题链接）；留空时由执行器自动搜索匹配问题。 */
    targetUrl: text('target_url'),
    /** 问答载体自动搜索问题的关键词；留空时回退到标题。 */
    targetQuery: text('target_query'),
    /**
     * 发布形态：image / video / article（兼容旧版字段，新代码统一读写 `format`）。
     */
    form: text('form'),
    /** 逗号分隔标签 */
    tags: text('tags'),
    /** draft | published | archived */
    status: text('status').notNull().default('draft'),
    /**
     * 网页那侧的内容 id（`workbench_entries.id`，uuid）。
     *
     * 同一份内容反复发布要落到同一条本地文章上，否则每发一次就多一篇；
     * 网页推送正文过来时按它 upsert。本地自己写的文章为空。
     */
    remoteArticleId: text('remote_article_id'),
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('idx_articles_status').on(t.status)],
)

/** 平台账号（一个平台下的一个登录身份） */
export const accounts = sqliteTable(
  'accounts',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    /** 平台 key，见 platform/registry.ts */
    platform: text('platform').notNull(),
    /** 展示名（平台侧昵称） */
    nickname: text('nickname'),
    /** 平台账号头像，仅保存有效的 HTTP(S) 地址 */
    avatarUrl: text('avatar_url'),
    /** Electron session partition，多账号隔离的关键 */
    partition: text('partition').notNull(),
    /** online | offline | expired | checking */
    status: text('status').notNull().default('offline'),
    /** 上次登录态校验时间 */
    lastCheckedAt: integer('last_checked_at'),
    /** 备注 */
    note: text('note'),
    /** 逗号分隔账号标签 */
    tags: text('tags'),
    /**
     * 网页那一侧的账号 id（`platform_accounts.id`，uuid）。
     *
     * 可空：本机也能单独建账号，那种行没有对应网页记录。只用来核对「这个本地
     * 登录会话是网页上哪一行」，不当主键。
     */
    platformAccountId: text('platform_account_id'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_accounts_platform').on(t.platform),
    index('idx_accounts_platform_account').on(t.platformAccountId),
  ],
)

/** 分发记录：一篇文章 × 一个账号 = 一条 */
export const distributions = sqliteTable(
  'distributions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    articleId: integer('article_id').notNull(),
    accountId: integer('account_id').notNull(),
    platform: text('platform').notNull(),
    /** pending | running | awaiting_manual | needs_review | success | failed | canceled */
    status: text('status').notNull().default('pending'),
    attemptId: text('attempt_id'),
    mode: text('mode'),
    phase: text('phase'),
    startedAt: integer('started_at'),
    finishedAt: integer('finished_at'),
    deadlineAt: integer('deadline_at'),
    submissionDisposition: text('submission_disposition').notNull().default('not_sent'),
    resultSource: text('result_source'),
    confirmedAt: integer('confirmed_at'),
    handedOffAt: integer('handed_off_at'),
    instruction: text('instruction'),
    errorCode: text('error_code'),
    accountNickname: text('account_nickname'),
    accountNote: text('account_note'),
    ownerPid: integer('owner_pid'),
    /** 定时发布时间戳；为空表示立即执行 */
    scheduledAt: integer('scheduled_at'),
    publishedAt: integer('published_at'),
    /** 发布后的线上链接 */
    url: text('url'),
    /** 失败原因 */
    error: text('error'),
    /** 重试次数 */
    retryCount: integer('retry_count').notNull().default(0),
    /**
     * 网页那一侧对应的发布任务 id（`publication_tasks.id`，uuid）。
     *
     * 网页发起发布时带下来，客户端执行完按它把结果写回去。本地自己发起的
     * 分发没有这一列，所以可空。
     */
    remoteTaskId: text('remote_task_id'),
    /**
     * 网页那一侧的**提交轮次**（`publication_tasks.submitted_at` 的 ISO 串）。
     *
     * 同一条任务可以重试，重试后 `remoteTaskId` 不变而轮次变了。网页只认「这一轮」的
     * 回执，拿别的轮次的结果去落库会把上一次的失败当成这一次的结论。网页比对时要求
     * 这个字段与它手里的 `attemptId` 完全相等，所以这里必须原样带回，不能自己造。
     */
    remoteAttemptId: text('remote_attempt_id'),
    createdAt: integer('created_at').notNull(),
  },
  (t) => [
    index('idx_dist_status').on(t.status),
    index('idx_dist_article').on(t.articleId),
    index('idx_dist_scheduled').on(t.scheduledAt),
    index('idx_dist_remote_task').on(t.remoteTaskId),
  ],
)

/** 键值对设置（如 MCP 端口、并发数） */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

/** Remote snapshots stay separate from local authoring/publishing records. */
export const publishedContents = sqliteTable('published_contents', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  accountId: integer('account_id').notNull().references(() => accounts.id, { onDelete: 'cascade' }),
  platform: text('platform').notNull(),
  externalId: text('external_id').notNull(),
  title: text('title').notNull(),
  url: text('url'),
  coverUrl: text('cover_url'),
  publishedAt: integer('published_at'),
  contentType: text('content_type').notNull(),
  platformStatus: text('platform_status').notNull(),
  lastSeenAt: integer('last_seen_at').notNull(),
}, (t) => [
  uniqueIndex('idx_content_account_external').on(t.accountId, t.externalId),
  index('idx_content_account_published').on(t.accountId, t.publishedAt, t.id),
])

export const contentSyncStates = sqliteTable('content_sync_states', {
  accountId: integer('account_id').primaryKey().references(() => accounts.id, { onDelete: 'cascade' }),
  lastSyncedAt: integer('last_synced_at'),
  lastError: text('last_error'),
  nextCursor: text('next_cursor'),
})

export type Article = typeof articles.$inferSelect
export type NewArticle = typeof articles.$inferInsert
export type Account = typeof accounts.$inferSelect
export type NewAccount = typeof accounts.$inferInsert
export type Distribution = typeof distributions.$inferSelect
export type NewDistribution = typeof distributions.$inferInsert
