const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')

async function main() {
  const file = path.join(__dirname, '../src/renderer/src/lib/published-content-cache.ts')
  assert.ok(fs.existsSync(file), 'cache prefix reader must exist')
  const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8')).replace(/^export /gm, '')
  const exports = {}
  vm.runInNewContext(source + '\nexports.readCachedPrefix = readCachedPrefix', { exports })
  const { readCachedPrefix } = exports
  const item = id => ({ id, title: String(id) })
  const snapshot = (items, total) => ({ supported: true, items, total, lastSyncedAt: 123, lastError: null, nextCursor: null })

  // Another client inserts IDs 51..100 ahead of the displayed IDs 1..50.
  // Appending offset=50 would return only the already displayed IDs 1..50.
  const changed = Array.from({ length: 100 }, (_, i) => item(100 - i))
  const offsets = []
  const result = await readCachedPrefix(async offset => {
    offsets.push(offset)
    return snapshot(changed.slice(offset, offset + 50), changed.length)
  }, 100)
  assert.deepEqual(offsets, [0, 50], 'load more must read a fresh ordered prefix, not append a stale offset')
  assert.equal(result.items.length, 100)
  assert.equal(new Set(result.items.map(x => x.id)).size, 100)
  assert.equal(result.items[0].id, 100)

  // Concurrent inserts between requests can duplicate rows. Advance by raw rows.
  const shiftedOffsets = []
  const shifted = await readCachedPrefix(async offset => {
    shiftedOffsets.push(offset)
    if (offset === 0) return snapshot(changed.slice(0, 50), 150)
    if (offset === 50) return snapshot(changed.slice(0, 50), 150)
    return snapshot(changed.slice(50), 150)
  }, 150)
  assert.deepEqual(shiftedOffsets, [0, 50, 100])
  assert.equal(shifted.items.length, 100)
  assert.equal(new Set(shifted.items.map(x => x.id)).size, 100)

  const emptyOffsets = []
  const empty = await readCachedPrefix(async offset => {
    emptyOffsets.push(offset)
    return snapshot([], 100)
  }, 100)
  assert.deepEqual(emptyOffsets, [0], 'empty page terminates even with stale total')
  assert.equal(empty.items.length, 0)
  await assert.rejects(readCachedPrefix(async () => { throw new Error('cache unavailable') }, 100), /cache unavailable/)

  const apiSource = stripTypeScriptTypes(fs.readFileSync(path.join(__dirname, '../src/renderer/src/lib/api.ts'), 'utf8')).replace(/^export /gm, '')
  const api = {}, requests = []
  vm.runInNewContext(apiSource + '\nexports.call = call', { exports: api, window: {}, fetch: async (url, init) => {
    requests.push({ url, ...init })
    return { ok: true, text: async () => JSON.stringify(snapshot([], 0)) }
  } })
  await api.call('content:list', 9, 50)
  assert.equal(requests[0].url, '/api/accounts/9/content?offset=50')
  await api.call('content:sync', 9, true)
  assert.equal(requests[1].url, '/api/accounts/9/content/sync')
  assert.equal(requests[1].method, 'POST')
  assert.deepEqual(JSON.parse(requests[1].body), { more: true })
  await api.call('content:open', 'https://blog.csdn.net/u/article/details/123')
  assert.equal(requests[2].url, '/api/content/open')
  assert.deepEqual(JSON.parse(requests[2].body), { url: 'https://blog.csdn.net/u/article/details/123' })
  console.log('PASS published cache pagination: fresh prefix after inserts, raw-offset progress, de-duplication, empty-page termination, failures and HTTP bridge')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
