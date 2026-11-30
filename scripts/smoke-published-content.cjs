const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')
const Database = require('better-sqlite3')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-content-'))
process.env.MUYU_DATA_DIR = dir
let read = async () => ({ items: [], nextCursor: null })
let opened
const load = Module._load
Module._load = function (request, ...args) {
  if (request.endsWith('/platform/published-content')) return {
    SUPPORTED_CONTENT_PLATFORMS: require('../dist/shared/published-content-policy').CONTENT_PLATFORMS,
    readPublishedPage: (...args) => read(...args),
  }
  if (request === 'electron') return { shell: { openExternal: async (url) => { opened = url } } }
  return load.call(this, request, ...args)
}
let closeDb = () => {}
let server
async function main() {
  assert.ok(fs.existsSync(path.join(__dirname, '../dist/main/services/published-content-service.js')), 'published content service must exist')
  const legacy = new Database(path.join(dir, 'muyu-dispatch.db'))
  legacy.exec(`CREATE TABLE accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, nickname TEXT, partition TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'offline', last_checked_at INTEGER, note TEXT, tags TEXT, created_at INTEGER NOT NULL); INSERT INTO accounts VALUES (7,'csdn','old','persist:acct_7','online',123,NULL,NULL,456)`)
  legacy.close()
  const db = require('../dist/main/db')
  closeDb = db.closeDb
  const { accounts, publishedContents, contentSyncStates } = db.schema
  const { eq } = require('drizzle-orm')
  const { publishedContentService: service, checkedContentUrl } = require('../dist/main/services/published-content-service')
  const create = (platform = 'csdn') => db.getDb().insert(accounts).values({ platform, partition: `persist:test_${Math.random()}`, createdAt: Date.now() }).returning().get()
  assert.equal(db.getDb().select().from(accounts).where(eq(accounts.id, 7)).get().partition, 'persist:acct_7')
  const a = create(), b = create(), unsupported = create('unsupported_fixture')
  assert.deepEqual(service.list(a.id), { supported: true, items: [], total: 0, lastSyncedAt: null, lastError: null, nextCursor: null })
  assert.equal(service.list(unsupported.id).supported, false)
  await assert.rejects(service.sync(unsupported.id), /不支持/)
  for (const id of [0, -1, 1.5, '1', NaN]) assert.throws(() => service.list(id), /账号/)
  for (const offset of [-1, 1.5, '1', Infinity]) assert.throws(() => service.list(a.id, offset), /offset/)
  await assert.rejects(service.sync(a.id, 'false'), /more/)
  assert.throws(() => service.list(99999), /不存在/)
  const item = (id, title = `title ${id}`) => ({ externalId: String(id), title, url: `https://blog.csdn.net/user/article/details/${id}`, coverUrl: null, publishedAt: 123, contentType: 'article', platformStatus: '已发布' })
  read = async () => ({ items: [item(1), item(2)], nextCursor: 'page2' })
  const first = await service.sync(a.id)
  assert.equal(first.syncedCount, 2)
  assert.equal(first.total, 2)
  assert.equal(first.nextCursor, 'page2')
  assert.ok(first.lastSyncedAt > 0)
  const firstId = first.items.find((row) => row.externalId === '1').id
  read = async (_account, cursor) => { assert.equal(cursor, 'page2'); return { items: [item(1, 'updated'), item(3)], nextCursor: 'page3' } }
  await service.sync(a.id, true)
  assert.equal(service.list(a.id).total, 3, 'upsert never removes missing previous-page rows')
  assert.equal(service.list(a.id).items.find((row) => row.externalId === '1').id, firstId)
  assert.equal(service.list(a.id).items.find((row) => row.externalId === '1').title, 'updated')
  read = async () => ({ items: [item(1)], nextCursor: null })
  await service.sync(b.id)
  assert.equal(service.list(b.id).total, 1, 'external IDs are unique within account only')
  const before = service.list(a.id)
  read = async () => { throw new Error('请重新登录后重试') }
  await assert.rejects(service.sync(a.id, true), /重新登录/)
  assert.equal(service.list(a.id).nextCursor, before.nextCursor)
  assert.equal(service.list(a.id).lastSyncedAt, before.lastSyncedAt)
  assert.equal(service.list(a.id).total, before.total)
  assert.match(service.list(a.id).lastError, /重新登录/)
  for (const page of [{}, { items: [{}], nextCursor: null }, { items: [item(4), { ...item(5), title: 3 }], nextCursor: null }, { items: [], nextCursor: 2 }]) {
    read = async () => page
    await assert.rejects(service.sync(a.id), /响应/)
    assert.equal(service.list(a.id).total, 3, 'malformed page is atomic')
  }
  read = async (_account, cursor) => { assert.equal(cursor, undefined); return { items: [], nextCursor: null } }
  await service.sync(a.id)
  assert.equal(service.list(a.id).lastError, null)
  assert.equal(service.list(a.id).nextCursor, null)
  assert.equal(service.list(a.id).total, 3, 'genuine empty refresh keeps cached snapshots')
  read = async () => { throw new Error('terminal cursor must not fetch') }
  assert.equal((await service.sync(a.id, true)).syncedCount, 0, 'more at end is a no-op, refresh is explicit')
  let calls = 0, release
  read = () => { calls++; return new Promise((resolve) => { release = resolve }) }
  const one = service.sync(a.id), two = service.sync(a.id, true)
  await Promise.resolve()
  assert.equal(calls, 1)
  release({ items: [item(8)], nextCursor: null })
  assert.deepEqual(await one, await two, 'concurrent account syncs coalesce')
  const gone = create()
  const pending = service.sync(gone.id)
  await Promise.resolve()
  db.getDb().delete(accounts).where(eq(accounts.id, gone.id)).run()
  release({ items: [item(9)], nextCursor: 'stale' })
  await assert.rejects(pending, /删除|不存在/)
  assert.equal(db.getDb().select().from(publishedContents).where(eq(publishedContents.accountId, gone.id)).all().length, 0)
  assert.equal(db.getDb().select().from(contentSyncStates).where(eq(contentSyncStates.accountId, gone.id)).all().length, 0)
  const many = create()
  read = async () => ({ items: Array.from({ length: 50 }, (_, i) => item(i + 100)), nextCursor: 'more' })
  await service.sync(many.id)
  read = async () => ({ items: [item(200)], nextCursor: null })
  await service.sync(many.id, true)
  assert.equal(service.list(many.id).items.length, 50)
  assert.equal(service.list(many.id, 50).items.length, 1)
  closeDb()
  assert.equal(service.list(many.id).total, 51, 'cache and cursors survive reopen')
  db.getDb().delete(accounts).where(eq(accounts.id, b.id)).run()
  assert.equal(db.getDb().select().from(publishedContents).where(eq(publishedContents.accountId, b.id)).all().length, 0, 'account deletion cascades cache')
  for (const url of ['javascript:alert(1)', 'file:///etc/passwd', 'http://blog.csdn.net/u/article/details/1', 'https://blog.csdn.net.evil.com/u/article/details/1', 'https://user:pass@blog.csdn.net/u/article/details/1', 'https://blog.csdn.net/login', 'https://www.toutiao.com/', 'https://blog.csdn.net:444/u/article/details/1']) assert.throws(() => checkedContentUrl(url), /链接/)
  for (const url of ['https://blog.csdn.net/u/article/details/123', 'https://www.toutiao.com/article/123/', 'https://www.toutiao.com/item/123/', 'https://www.toutiao.com/i123/', 'https://baijiahao.baidu.com/s?id=123', 'https://www.baidu.com/s?wd=x']) {
    if (url.includes('www.baidu.com')) assert.throws(() => checkedContentUrl(url), /链接/)
    else assert.equal(checkedContentUrl(url), url)
  }
  server = await require('../dist/main/server/http').startHttpServer(0, { skipPortFile: true })
  const inject = (method, url, payload) => server.inject({ method, url, ...(payload === undefined ? {} : { payload }) })
  for (const url of ['/api/accounts/0/content', '/api/accounts/no/content', `/api/accounts/${a.id}/content?offset=-1`, `/api/accounts/${a.id}/content?offset=1.2`, `/api/accounts/${a.id}/content?offset=`]) assert.equal((await inject('GET', url)).statusCode, 400)
  assert.equal((await inject('GET', '/api/accounts/99999/content')).statusCode, 404)
  assert.equal((await inject('GET', `/api/accounts/${unsupported.id}/content`)).json().supported, false)
  assert.equal((await inject('POST', `/api/accounts/${unsupported.id}/content/sync`, { more: false })).statusCode, 400)
  assert.equal((await inject('POST', `/api/accounts/${a.id}/content/sync`, { more: 'false' })).statusCode, 400)
  read = async () => ({ items: [item(300)], nextCursor: 'http-next' })
  const httpSync = await inject('POST', `/api/accounts/${a.id}/content/sync`, { more: false })
  assert.equal(httpSync.statusCode, 200)
  assert.equal(httpSync.json().syncedCount, 1)
  assert.equal(httpSync.json().nextCursor, 'http-next')
  assert.equal((await inject('GET', `/api/accounts/${a.id}/content`)).json().total, service.list(a.id).total)
  read = async (_account, cursor) => { assert.equal(cursor, 'http-next'); throw new Error('reader failed') }
  assert.equal((await inject('POST', `/api/accounts/${a.id}/content/sync`, { more: true })).statusCode, 502)
  assert.equal((await inject('POST', '/api/content/open', { url: 'https://evil.example' })).statusCode, 400)
  assert.equal((await inject('POST', '/api/content/open', { url: item(1).url })).statusCode, 200)
  assert.equal(opened, item(1).url)
  for (const platform of ['zhihu', 'gongzhonghao', 'cnblogs', 'sohu', 'xiaohongshu', 'douyin', 'weixin_channels']) {
    const account = create(platform)
    assert.equal(service.list(account.id).supported, true, platform)
    read = async owner => { assert.equal(owner.id, account.id); return { items: [{ ...item('same-remote-id'), url: null, publishedAt: null, contentType: '视频', platformStatus: '1' }], nextCursor: null } }
    const result = await inject('POST', `/api/accounts/${account.id}/content/sync`, { more: false })
    assert.equal(result.statusCode, 200, platform)
    assert.equal(result.json().items[0].accountId, account.id)
    assert.equal(result.json().items[0].platformStatus, '1')
    assert.equal(result.json().items[0].url, null)
    assert.equal(result.json().items[0].publishedAt, null)
    read = async () => { throw Error('创作中心权限受限') }
    assert.equal((await inject('POST', `/api/accounts/${account.id}/content/sync`, { more: false })).statusCode, 502)
    assert.equal(service.list(account.id).total, 1)
    assert.match(service.list(account.id).lastError, /权限受限/)
  }
  console.log('PASS published-content: additive migration, validation, account-scoped upsert, pagination, empty/error distinction, cursor preservation, atomic malformed rejection, coalescing, deletion, persistence, HTTP statuses, safe external open')
}
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(async () => {
  await server?.close()
  closeDb()
  assert.ok(dir.startsWith(path.join(os.tmpdir(), 'muyu-content-')))
  fs.rmSync(dir, { recursive: true, force: true })
})
