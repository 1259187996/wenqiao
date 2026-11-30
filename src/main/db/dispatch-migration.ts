import type Database from 'better-sqlite3'
import { canonicalArticleUrl } from '../platform/article-url'

/** Additive only: recovery belongs to the desktop process after ownership is established. */
export function migrateDispatch(sqlite: Database.Database): void {
  const columns: Record<string, string> = {
    attempt_id: 'TEXT', mode: 'TEXT', phase: 'TEXT', started_at: 'INTEGER',
    finished_at: 'INTEGER', deadline_at: 'INTEGER',
    submission_disposition: "TEXT NOT NULL DEFAULT 'not_sent'",
    result_source: 'TEXT', confirmed_at: 'INTEGER', handed_off_at: 'INTEGER',
    instruction: 'TEXT', error_code: 'TEXT', account_nickname: 'TEXT', account_note: 'TEXT', owner_pid: 'INTEGER',
    /** 网页发起的那条任务 id；本地自己发起的为空。 */
    remote_task_id: 'TEXT',
    remote_attempt_id: 'TEXT',
  }
  const existing = new Set((sqlite.pragma('table_info(distributions)') as { name: string }[]).map(c => c.name))
  sqlite.transaction(() => {
    for (const [name, ddl] of Object.entries(columns)) {
      if (!existing.has(name)) sqlite.exec(`ALTER TABLE distributions ADD COLUMN ${name} ${ddl}`)
    }
    sqlite.exec('CREATE INDEX IF NOT EXISTS idx_dist_remote_task ON distributions(remote_task_id)')
  })()
  repairToutiaoPreviewUrls(sqlite)
}

/**
 * 一次性数据修复：早期版本把头条号创作者后台的预览地址当回执存了下来
 * （`mp.toutiao.com/preview_article?pgc_id=…`，对外打开是 502）。
 * 文章 id 本身是好的，改写成公开页即可，不必让用户重发。
 *
 * 幂等：改写后不再命中 `mp.toutiao.com`，重复执行不会有副作用。
 */
function repairToutiaoPreviewUrls(sqlite: Database.Database): void {
  /**
   * 只在列齐了才动手：这一步是「修历史回执」，不是结构迁移，
   * 遇到结构还没长齐的库（老库、测试用的内存库）应当安静跳过，不能挡住启动。
   */
  const columns = new Set(
    (sqlite.pragma('table_info(distributions)') as { name: string }[]).map((c) => c.name),
  )
  if (!columns.has('url') || !columns.has('platform')) return

  const rows = sqlite
    .prepare("SELECT id, url FROM distributions WHERE platform = 'toutiaohao' AND url LIKE '%mp.toutiao.com%'")
    .all() as { id: number; url: string | null }[]
  if (rows.length === 0) return
  const update = sqlite.prepare('UPDATE distributions SET url = ? WHERE id = ?')
  sqlite.transaction(() => {
    for (const row of rows) {
      const canonical = canonicalArticleUrl('toutiaohao', row.url)
      if (canonical) update.run(canonical, row.id)
    }
  })()
}
