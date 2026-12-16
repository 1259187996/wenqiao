import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { migrate } from 'drizzle-orm/better-sqlite3/migrator'
import { resolveDbPath } from '../utils/paths'
import * as schema from './schema'
import { migrateDispatch } from './dispatch-migration'

let db: ReturnType<typeof drizzle<typeof schema>> | null = null
let sqlite: Database.Database | null = null

/**
 * 数据库文件放在 Electron userData 下；无 Electron 环境时回落到项目内 .runtime。
 * Electron 缺失时回落到项目内 .runtime（见 utils/paths）。
 */
export function getDb() {
  if (db) return db
  const file = resolveDbPath()
  sqlite = new Database(file)
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('foreign_keys = ON')

  db = drizzle(sqlite, { schema })

  // 首次启动时建表。这里直接执行 schema DDL，避免引入 drizzle-kit 迁移产物依赖；
  // 后续如需版本化迁移，可改用 drizzle/ 目录下的迁移文件 + migrate()。
  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS articles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      content TEXT NOT NULL DEFAULT '',
      summary TEXT,
      cover_path TEXT,
      tags TEXT,
      status TEXT NOT NULL DEFAULT 'draft',
      remote_article_id TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_articles_status ON articles(status);

    CREATE TABLE IF NOT EXISTS accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      platform TEXT NOT NULL,
      nickname TEXT,
      avatar_url TEXT,
      partition TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'offline',
      last_checked_at INTEGER,
      note TEXT,
      tags TEXT,
      platform_account_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_platform ON accounts(platform);

    CREATE TABLE IF NOT EXISTS distributions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      article_id INTEGER NOT NULL,
      account_id INTEGER NOT NULL,
      platform TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      scheduled_at INTEGER,
      published_at INTEGER,
      url TEXT,
      error TEXT,
      retry_count INTEGER NOT NULL DEFAULT 0,
      remote_task_id TEXT,
      remote_attempt_id TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_dist_status ON distributions(status);
    CREATE INDEX IF NOT EXISTS idx_dist_article ON distributions(article_id);
    CREATE INDEX IF NOT EXISTS idx_dist_scheduled ON distributions(scheduled_at);

    CREATE TABLE IF NOT EXISTS published_contents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
      platform TEXT NOT NULL,
      external_id TEXT NOT NULL,
      title TEXT NOT NULL,
      url TEXT,
      cover_url TEXT,
      published_at INTEGER,
      content_type TEXT NOT NULL,
      platform_status TEXT NOT NULL,
      last_seen_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_content_account_external ON published_contents(account_id, external_id);
    CREATE INDEX IF NOT EXISTS idx_content_account_published ON published_contents(account_id, published_at, id);
    CREATE TABLE IF NOT EXISTS content_sync_states (
      account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
      last_synced_at INTEGER,
      last_error TEXT,
      next_cursor TEXT
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `)

  // CREATE TABLE IF NOT EXISTS does not add columns to databases from older releases.
  // Inspect first so reopening an already migrated database is safe and preserves rows/partitions.
  const accountColumns = sqlite.pragma('table_info(accounts)') as { name: string }[]
  if (!accountColumns.some((column) => column.name === 'tags')) {
    sqlite.exec('ALTER TABLE accounts ADD COLUMN tags TEXT')
  }

  if (!accountColumns.some((column) => column.name === 'avatar_url')) {
    sqlite.exec('ALTER TABLE accounts ADD COLUMN avatar_url TEXT')
  }

  /**
   * 网页那边的账号 id。本机的分区名、窗口表、登录态都以本地 id 为键，
   * 这个列只是把「哪个本地账号对应网页上那一行」记下来，可空——从网页之外
   * 建的账号（开发者手动加的）没有它，不该因此建不出来。
   */
  if (!accountColumns.some((column) => column.name === 'platform_account_id')) {
    sqlite.exec('ALTER TABLE accounts ADD COLUMN platform_account_id TEXT')
  }
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_accounts_platform_account ON accounts(platform_account_id)')

  // 同一份网页内容只该对应一条本地文章，否则每同步一次就多一篇。
  const articleColumns = sqlite.pragma('table_info(articles)') as { name: string }[]
  if (!articleColumns.some((column) => column.name === 'remote_article_id')) {
    sqlite.exec('ALTER TABLE articles ADD COLUMN remote_article_id TEXT')
  }
  /**
   * 视频只记本地路径（见 schema 注释）。老库不会因为加了这一列而丢数据，
   * 已有文章这一列为 NULL，按「没有视频」处理。
   */
  if (!articleColumns.some((column) => column.name === 'video_path')) {
    sqlite.exec('ALTER TABLE articles ADD COLUMN video_path TEXT')
  }
  /** 发布形态（image/video/article）。老库这一列为 NULL，按内容推导。 */
  if (!articleColumns.some((column) => column.name === 'form')) {
    sqlite.exec('ALTER TABLE articles ADD COLUMN form TEXT')
  }
  /** 统一内容载体（article/image_text/video/answer）、图集路径数组、问答目标链接与搜索词。 */
  if (!articleColumns.some((column) => column.name === 'format')) {
    sqlite.exec('ALTER TABLE articles ADD COLUMN format TEXT')
  }
  if (!articleColumns.some((column) => column.name === 'images_json')) {
    sqlite.exec('ALTER TABLE articles ADD COLUMN images_json TEXT')
  }
  if (!articleColumns.some((column) => column.name === 'target_url')) {
    sqlite.exec('ALTER TABLE articles ADD COLUMN target_url TEXT')
  }
  if (!articleColumns.some((column) => column.name === 'target_query')) {
    sqlite.exec('ALTER TABLE articles ADD COLUMN target_query TEXT')
  }
  sqlite.exec('CREATE INDEX IF NOT EXISTS idx_articles_remote ON articles(remote_article_id)')

  /**
   * 网页那一轮的提交令牌（见 schema 注释）。
   *
   * 老库没有这一列，补上即可：已有记录这一列为 NULL，网页那边按「不认识这一轮」处理，
   * 与它们本来就没有轮次信息的情况一致。
   */
  const distributionColumns = sqlite.pragma('table_info(distributions)') as { name: string }[]
  if (!distributionColumns.some((column) => column.name === 'remote_attempt_id')) {
    sqlite.exec('ALTER TABLE distributions ADD COLUMN remote_attempt_id TEXT')
  }

  migrateDispatch(sqlite)
  return db
}

/** Shared raw connection for transactional writes outside the Drizzle schema. */
export function getSqlite(): Database.Database {
  getDb()
  return sqlite!
}

export function closeDb() {
  sqlite?.close()
  sqlite = null
  db = null
}

export { schema }
