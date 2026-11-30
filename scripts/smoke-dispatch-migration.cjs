const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')
const Database = require('better-sqlite3')

/**
 * 把 TS 源码编成能在 vm 里跑的脚本：去掉 import/export，只留实现。
 *
 * 沙箱里必须显式给 `URL`：`canonicalArticleUrl` 用它解析地址，缺了会走到
 * `catch` 静默返回 null——测试看起来「修好了其实是没修」，很容易误判。
 */
function loadTs(file, vars = {}) {
  const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'transform' })
    .replace(/^import .*$/mg, '')
    .replace(/^export /mg, '')
  const context = { URL, ...vars }
  vm.createContext(context)
  vm.runInContext(source, context)
  return context
}

/**
 * `dispatch-migration.ts` 会顺手修一条历史数据（头条号把创作者后台的预览地址
 * 当成回执存下来的那些行），所以这里要先有真实的 `canonicalArticleUrl`。
 */
const urlModule = loadTs(path.join(__dirname, '../src/main/platform/article-url.ts'))
assert.equal(typeof urlModule.canonicalArticleUrl, 'function', 'article-url must export canonicalArticleUrl')

const file = path.join(__dirname, '../src/main/db/dispatch-migration.ts')
assert.ok(fs.existsSync(file), 'dispatch lifecycle migration must exist')
const context = loadTs(file, { canonicalArticleUrl: urlModule.canonicalArticleUrl })
vm.runInContext('globalThis.migrateDispatch = migrateDispatch', context)

const db = new Database(':memory:')
db.exec(`
  CREATE TABLE distributions (
    id INTEGER PRIMARY KEY, article_id INTEGER, account_id INTEGER, platform TEXT,
    status TEXT, created_at INTEGER, url TEXT
  );
  INSERT INTO distributions (id, article_id, account_id, platform, status, created_at, url)
    VALUES (5,5,9,'csdn','running',123,NULL),
           (6,6,4,'baijiahao','pending',124,NULL),
           (7,50,42,'toutiaohao','success',125,'https://mp.toutiao.com/preview_article/?pgc_id=7712377325874102822&enter_from=click_creation_center'),
           (8,56,47,'zhihu','success',126,'https://zhuanlan.zhihu.com/p/2109302184508772954');
  CREATE TABLE unrelated_sentinel(id INTEGER PRIMARY KEY, value TEXT);
  INSERT INTO unrelated_sentinel VALUES(3,'keep');
  CREATE TABLE accounts(id INTEGER PRIMARY KEY,partition TEXT);
  INSERT INTO accounts VALUES(9,'persist:acct_9');
`)
context.migrateDispatch(db)
context.migrateDispatch(db)

const row = db.prepare('SELECT * FROM distributions WHERE id=5').get()
for (const name of ['attempt_id','remote_attempt_id','mode','phase','started_at','finished_at','deadline_at','result_source','confirmed_at','handed_off_at','instruction','error_code','account_nickname','account_note','owner_pid']) assert.equal(row[name],null,name)
assert.equal(row.submission_disposition,'not_sent')
assert.equal(row.status,'running','migration does not recover another live process')
assert.equal(db.prepare('SELECT status FROM distributions WHERE id=6').get().status,'pending')
assert.equal(db.prepare('SELECT partition FROM accounts').get().partition,'persist:acct_9')
assert.equal(db.prepare('SELECT value FROM unrelated_sentinel').get().value,'keep')
// 迁移只碰发布相关的表，别的表原样保留

// 头条号那条后台预览地址（对外打开 502）应当被改写成公开文章页；别的平台不动
assert.equal(
  db.prepare('SELECT url FROM distributions WHERE id=7').get().url,
  'https://www.toutiao.com/article/7712377325874102822/',
  '创作者后台预览地址应改写成公开文章页',
)
assert.equal(
  db.prepare('SELECT url FROM distributions WHERE id=8').get().url,
  'https://zhuanlan.zhihu.com/p/2109302184508772954',
  '其他平台的回执链接不能被顺手改掉',
)

db.close()
console.log('PASS additive idempotent dispatch migration preserves task/account/unrelated rows and repairs toutiao links')
