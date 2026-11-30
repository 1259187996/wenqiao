/** Build first: npm run build:main && node scripts/smoke-account-tags.cjs */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Database = require('better-sqlite3')

// Never use the user's database, even when MUYU_DATA_DIR is already set.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-account-tags-'))
process.env.MUYU_DATA_DIR = dir
const file = path.join(dir, 'muyu-dispatch.db')
const { getDb, closeDb } = require('../dist/main/db')
const { accountService } = require('../dist/main/services/account-service')
const { startHttpServer } = require('../dist/main/server/http')

async function main() {
  let app
  try {
    // Reproduce the schema shipped before account tags, including existing login metadata.
    const legacy = new Database(file)
    legacy.exec(`CREATE TABLE accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, nickname TEXT,
      partition TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'offline',
      last_checked_at INTEGER, note TEXT, created_at INTEGER NOT NULL
    ); INSERT INTO accounts VALUES (7, 'zhihu', 'legacy', 'persist:acct_7', 'online', 123, 'keep', 456);`)
    legacy.close()
    getDb()
    assert.equal(accountService.get(7).tags, null, 'legacy accounts gain nullable tags')
    assert.equal(accountService.get(7).partition, 'persist:acct_7')
    assert.equal(accountService.get(7).lastCheckedAt, 123)
    console.log('PASS legacy migration preserves account and session metadata')

    app = await startHttpServer(0, { skipPortFile: true })
    const api = async (method, url, payload) => {
      const response = await app.inject({ method, url: '/api' + url, payload })
      return { status: response.statusCode, body: response.json() }
    }
    const created = await api('POST', '/accounts', { platform: 'zhihu', note: 'main', tags: '品牌,主号' })
    assert.equal(created.status, 200)
    assert.equal(created.body.tags, '品牌,主号')
    const id = created.body.id
    const partition = `persist:acct_${id}`
    assert.equal(created.body.partition, partition)
    assert.notEqual(partition, accountService.get(7).partition)
    const omitted = accountService.create('zhihu', 'old caller')
    assert.equal(omitted.tags, null, 'old create callers remain supported')
    assert.equal(accountService.create('zhihu', undefined, null).tags, null)
    console.log('PASS create tags and legacy create signature with isolated partitions')

    assert.equal((await api('PATCH', `/accounts/${id}`, { note: 'edited' })).body.tags, '品牌,主号')
    assert.equal((await api('PATCH', `/accounts/${id}`, { tags: '副号,测试' })).body.tags, '副号,测试')
    closeDb()
    assert.equal(accountService.get(id).tags, '副号,测试', 'tags survive reopening and repeated migration')
    assert.equal(accountService.get(7).nickname, 'legacy')
    assert.equal(accountService.get(id).partition, partition)
    assert.equal((await api('GET', '/accounts')).body.find((a) => a.id === id).tags, '副号,测试')
    assert.equal((await api('PATCH', `/accounts/${id}`, { tags: null })).body.tags, null)
    assert.equal((await api('PATCH', `/accounts/${id}`, { tags: '' })).body.tags, '')
    console.log('PASS update, omitted tags, clearing, list, and disk persistence')

    for (const tags of [1, [], {}]) {
      assert.equal((await api('POST', '/accounts', { platform: 'zhihu', tags })).status, 400)
      assert.equal((await api('PATCH', `/accounts/${id}`, { tags })).status, 400)
      assert.throws(() => accountService.create('zhihu', undefined, tags))
      assert.throws(() => accountService.update(id, { tags }))
    }
    for (const patch of [{ partition: 'persist:acct_7' }, { id: 7 }, { platform: 'bilibili' }, { createdAt: 0 }, {}]) {
      assert.equal((await api('PATCH', `/accounts/${id}`, patch)).status, 400)
      assert.throws(() => accountService.update(id, patch))
    }
    assert.equal(accountService.get(id).partition, partition)
    assert.equal((await api('PATCH', '/accounts/999999', { tags: 'missing' })).status, 404)
    console.log('PASS HTTP and service validation protect account identity and partitions')

    closeDb()
    // Fresh installations take the CREATE TABLE path rather than ALTER TABLE.
    process.env.MUYU_DATA_DIR = path.join(dir, 'fresh')
    assert.equal(accountService.create('zhihu', undefined, '新库').tags, '新库')
    console.log('PASS fresh database supports tags')
  } finally {
    if (app) await app.close()
    closeDb()
    // dir is the exact mkdtemp directory created above, never a user supplied path.
    assert.ok(dir.startsWith(path.join(os.tmpdir(), 'muyu-account-tags-')))
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1 })
