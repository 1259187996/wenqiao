const assert = require('node:assert/strict')
const fs = require('node:fs')
assert.ok(fs.existsSync('src/main/platform/published-content.ts'), 'published reader must exist')
const { normalizePublishedPage } = require('../dist/main/platform/published-content')
const bjh = normalizePublishedPage('baijiahao', { errno: 0, data: { list: [{ id:'123',title:'示例',url:'http://baijiahao.baidu.com/s?id=123',status:'publish',publish_at:'2026-10-27 10:39:50' }], page:{currentPage:1,totalPage:1} } }, '1')
assert.equal(bjh.items[0].url,'https://baijiahao.baidu.com/s?id=123')
assert.equal(bjh.nextCursor,null)
assert.equal(bjh.items[0].publishedAt,Date.parse('2026-10-27T10:39:50+08:00'))
assert.throws(()=>normalizePublishedPage('baijiahao',{errno:1,errmsg:'unauthorized'},'1'))
assert.throws(()=>normalizePublishedPage('baijiahao',{errno:0,data:{}},'1'))
const tt = normalizePublishedPage('toutiaohao',{errno:20100,message:'success',login_status:1,data:[{assembleCell:{itemCell:{extra:{origin_content:JSON.stringify({ArticleAttr:{Gid:'9999999999999999999',Title:'头条文章',TypeDesc:'文章',StatusDesc:'已发布',ShowTime:1700000000,ActionUrls:{2:{Share:'https://www.toutiao.com/item/9999999999999999999/'}}}})}}}}],has_more:false},'0')
assert.equal(tt.items[0].externalId,'9999999999999999999')
assert.equal(tt.items[0].publishedAt,1700000000000)
assert.equal(tt.nextCursor,null)
assert.throws(()=>normalizePublishedPage('toutiaohao',{message:'error'},'0'))
console.log('PASS published reader shape validation, IDs, dates, URLs and terminal cursors')
assert.throws(()=>normalizePublishedPage('baijiahao',{errno:0,data:{list:[],page:{currentPage:1,totalPage:3}}},'2'),/分页/)
assert.throws(()=>normalizePublishedPage('baijiahao',{errno:0,data:{list:[],page:{currentPage:NaN,totalPage:3}}},'1'),/分页/)
assert.throws(()=>normalizePublishedPage('toutiaohao',{data:[],has_more:false},'0'))

// Run the real reader scripts against a delayed list response, without live navigation.
async function checkCsdnInitialResponse() {
  const vm = require('node:vm')
  const { stripTypeScriptTypes } = require('node:module')
  const source = stripTypeScriptTypes(fs.readFileSync('src/main/platform/published-content.ts', 'utf8'))
    .replace(/^import .*session-manager.*$/m, 'const sessionManager = { partitionOf: id => `persist:acct_${id}` }')
    .replace(/^import .*published-content-policy.*$/m, 'const CONTENT_PLATFORMS = []')
    .replace(/^import .*published-content-(articles|social|video).*$/gm, '')
    .replace(/^export const SUPPORTED_CONTENT_PLATFORMS/m, 'const ARTICLE_CONTENT_HOMES = {}, SOCIAL_CONTENT_HOMES = {}, VIDEO_CONTENT_HOMES = {}; const SUPPORTED_CONTENT_PLATFORMS')
    .replace(/^export /gm, '')
  const endpoint = 'https://bizapi.csdn.net/blog/phoenix/console/v1/article/list'
  async function scenario({ sameRows = false, selected = false, complete = true, empty = false } = {}) {
    const state = { selected, ticks: 0, clicks: 0, finished: selected, destroyed: false }
    const resources = [
      { name: endpoint + '?status=all_v3', startTime: 1, responseEnd: 10 },
      // An earlier in-flight list and an unrelated response must not release the barrier.
      { name: endpoint + '?status=all_v3', startTime: 99, responseEnd: 120 },
      { name: 'https://bizapi.csdn.net/other/article/list', startTime: 101, responseEnd: 120 },
    ]
    const ids = () => state.finished ? (empty ? [] : ['123']) : [sameRows ? '123' : '456']
    const tab = { textContent: `已发布(${empty ? 0 : 1})`, classList: { contains: () => state.selected }, click() { state.clicks++; state.selected = true } }
    const row = value => ({ textContent: value, innerText: value })
    const document = {
      body: { innerText: tab.textContent },
      querySelector(selector) {
        if (selector === '.article-list-item-txt, [class*="empty"]') return row('ready')
        if (selector === '.btn-next') return { disabled: true, getAttribute: () => 'true' }
        if (selector.startsWith('.el-pager')) return row('1')
        throw Error('Unexpected selector ' + selector)
      },
      querySelectorAll(selector) {
        if (selector === '[role="tab"]') return [tab]
        if (selector === '.article-list-item-txt') return ids().map(value => row(value))
        if (selector === '.el-loading-mask,.el_mcm-loading-mask') return []
        if (selector.startsWith('a[href')) return ids().map(value => ({
          href: `https://blog.csdn.net/user/article/details/${value}`,
          closest: () => ({ querySelector: selector => selector === '.article-list-item-txt' ? row(value) : row('2026-10-29 10:00:00') }),
        }))
        throw Error('Unexpected selector ' + selector)
      },
    }
    class BrowserWindow {
      webContents = { setUserAgent() {}, getURL: () => 'https://mp.csdn.net/mp_blog/manage/article', mainFrame: {
        executeJavaScript: async code => vm.runInNewContext(code, { document, URL, performance: { now: () => 100, getEntriesByType: () => resources }, getComputedStyle: () => ({ display: 'none' }) }),
      } }
      async loadURL() {}
      isDestroyed() { return state.destroyed }
      destroy() { state.destroyed = true }
    }
    const exports = {}
    vm.runInNewContext(source + '\nexports.readPublishedPage = readPublishedPage', {
      exports, URL, require: name => { assert.equal(name, 'electron'); return { BrowserWindow } },
      clearTimeout() {}, setTimeout(callback, delay) {
        if (delay !== 500) return 1
        state.ticks++
        if (state.ticks === 3 && complete) {
          resources.push({ name: endpoint + '?status=published', startTime: 101, responseEnd: 150 })
          state.finished = true
        }
        queueMicrotask(callback)
        return 2
      },
    })
    const promise = exports.readPublishedPage({ id: 9, platform: 'csdn' })
    return { promise, state }
  }
  const delayed = await scenario()
  assert.equal((await delayed.promise).items[0].externalId, '123', 'initial published selection must not accept old all-list rows')
  assert.equal(delayed.state.ticks, 3, 'wait for a completed exact list request issued after selection')
  const identical = await scenario({ sameRows: true })
  assert.equal((await identical.promise).items[0].externalId, '123')
  assert.equal(identical.state.ticks, 3, 'identical all/published rows still require the new response')
  const existing = await scenario({ selected: true })
  assert.equal((await existing.promise).items[0].externalId, '123')
  assert.equal(existing.state.ticks, 0, 'an already selected ready list does not need another request')
  assert.equal(existing.state.clicks, 0)
  const empty = await scenario({ empty: true })
  assert.equal((await empty.promise).items.length, 0)
  assert.equal(empty.state.ticks, 3, 'published zero count must not accept stale all-list rows')
  const stalled = await scenario({ complete: false })
  await assert.rejects(stalled.promise, /分页未完成/)
  assert.equal(stalled.state.ticks, 30, 'response wait is bounded')
  assert.equal(stalled.state.destroyed, true)
  console.log('PASS CSDN initial tab response barrier: stale rows, identical rows, exact request timing, existing ready tab, empty list, bounded failure')
}
checkCsdnInitialResponse().catch(error => { console.error(error); process.exitCode = 1 })
