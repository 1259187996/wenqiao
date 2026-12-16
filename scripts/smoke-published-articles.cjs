const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')
const source = path.resolve(__dirname, '../src/main/platform/published-content-articles.ts')
const compiled = stripTypeScriptTypes(fs.readFileSync(source, 'utf8'), { mode: 'strip' }).replace(/^export /gm, '')
const mod = { exports: {} }
vm.runInNewContext(compiled + '\nmodule.exports = { ARTICLE_CONTENT_HOMES, normalizeArticleDate, normalizeArticleUrl, normalizeArticleItem, normalizeArticleContentPage, readArticleContentPage };', { module: mod, URL, setTimeout, clearTimeout }, { filename: source })
const api = mod.exports
const row = (extra = {}) => ({ id: '23442894', title: 'Blog title', url: 'https://www.cnblogs.com/u/p/23442894', publishedAt: '2026-10-26 16:47', status: '已发布', type: '随笔', ...extra })
const shape = (rows, extra = {}) => ({ rows, page: 1, listKnown: true, total: rows.length, hasMore: false, ...extra })
const json = x => JSON.parse(JSON.stringify(x))

async function main() {
  assert.equal(api.ARTICLE_CONTENT_HOMES.cnblogs, 'https://i.cnblogs.com/posts')
  assert.equal(api.ARTICLE_CONTENT_HOMES.sohu, 'https://mp.sohu.com/home')
  assert.equal(api.ARTICLE_CONTENT_HOMES.zhihu, 'https://www.zhihu.com/creator')
  assert.equal(api.ARTICLE_CONTENT_HOMES.juejin, 'https://juejin.cn/creator/content/article/essays')
  const posts = api.normalizeArticleContentPage('cnblogs', shape([row()]), 'posts:1')
  assert.equal(posts.items[0].externalId, '23442894')
  assert.equal(posts.items[0].publishedAt, Date.parse('2026-10-26T16:47:00+08:00'))
  assert.equal(posts.items[0].platformStatus, '已发布')
  assert.equal(posts.items[0].coverUrl, null)
  assert.equal(posts.nextCursor, 'articles:1', 'cnblogs must enumerate the separate article list after posts')
  const articles = api.normalizeArticleContentPage('cnblogs', shape([row({ id: '23467169', type: '文章', url: 'https://www.cnblogs.com/u/articles/23467169' })]), 'articles:1')
  assert.equal(articles.nextCursor, null)
  assert.equal(articles.items[0].contentType, '文章')
  assert.equal(api.normalizeArticleContentPage('cnblogs', shape([row()], { hasMore: true, total: 11, pageSize: 10 }), 'posts:1').nextCursor, 'posts:2')
  const sohuRow = { id: '1091562164_123029743', title: 'Sohu title', url: 'https://www.sohu.com/a/1091562164_123029743', publishedAt: '2026-10-29 11:48', type: '文章', status: '已发布' }
  const sohu = api.normalizeArticleContentPage('sohu', shape([sohuRow], { hasMore: true, total: 11, pageSize: 10 }), '1')
  assert.equal(sohu.nextCursor, '2')
  assert.equal(sohu.items[0].externalId, '1091562164_123029743')
  assert.equal(api.normalizeArticleItem('sohu', { ...sohuRow, id: '9007199254740993123_123', url: null, publishedAt: null, status: '审核中' }).externalId, '9007199254740993123_123')
  const absent = api.normalizeArticleItem('cnblogs', row({ url: null, publishedAt: null, status: '草稿（私密）' }))
  assert.equal(absent.url, null)
  assert.equal(absent.publishedAt, null)
  assert.equal(absent.platformStatus, '草稿（私密）')
  assert.equal(api.normalizeArticleItem('cnblogs', row({ status: undefined })).platformStatus, '未标明状态')
  assert.deepEqual(json(api.normalizeArticleContentPage('sohu', shape([]), '1')), { items: [], nextCursor: null })
  assert.equal(api.normalizeArticleContentPage('cnblogs', shape([]), 'posts:1').nextCursor, 'articles:1')
  for (const bad of [{}, [], { rows: [] }, { rows: [], total: 0 }, shape([], { total: '0' }), shape([row()], { total: -1 }), shape([row()], { hasMore: 'yes' }), shape(Array.from({ length: 51 }, () => row())), shape([row(), row()])]) assert.throws(() => api.normalizeArticleContentPage('cnblogs', bad, 'posts:1'))
  for (const bad of [row({ id: Number.MAX_SAFE_INTEGER + 1 }), row({ id: 1.5 }), row({ id: {} }), row({ title: '' }), row({ url: 'javascript:alert(1)' }), row({ url: 'https://evil.test/p/23442894' }), row({ url: 'https://www.cnblogs.com/u/p/123' }), row({ status: 2 }), row({ publishedAt: 'not a date' }), row({ publishedAt: '2026-02-30 09:00' })]) assert.throws(() => api.normalizeArticleItem('cnblogs', bad))
  for (const cursor of ['', '0', '-1', '1001', 'posts:0', 'articles:999999', 'https://evil.test', 'posts:1&url=x']) await assert.rejects(api.readArticleContentPage('cnblogs', cursor, async () => { throw Error('execute must not run') }), /cursor|pagination/i)
  let called = 0
  await assert.rejects(api.readArticleContentPage('other', undefined, async () => { called++; }), /unsupported/)
  assert.equal(called, 0)
  const retry = await api.readArticleContentPage('cnblogs', undefined, async code => { new vm.Script(code); called++; return called === 1 ? { state: 'loading' } : { state: 'ready', ...shape([row()]) } })
  assert.equal(called, 2)
  assert.equal(retry.items.length, 1)
  let zhihuCode
  await assert.rejects(api.readArticleContentPage('zhihu', undefined, async code => { zhihuCode = code; return { state: 'error', message: '该账号类型无法开通创作中心' } }), /该账号类型无法开通创作中心/)
  assert.ok(zhihuCode, 'Zhihu must inspect page state instead of always claiming account restriction')
  let errorCalls = 0
  await assert.rejects(api.readArticleContentPage('sohu', undefined, async () => { errorCalls++; return { state: 'error', message: 'sohu login required' } }), /login/)
  assert.equal(errorCalls, 1, 'explicit invalid/login errors must not be retried')
  let sohuCode
  await api.readArticleContentPage('sohu', '2', async code => { sohuCode = code; new vm.Script(code); return { state: 'ready', ...shape([sohuRow], { page: 2 }) } })
  assert.ok(sohuCode.includes('.status-control.published'))
  assert.ok(sohuCode.includes('.btn-next'), 'Sohu paginates using the rendered next control')
  assert.ok(!/fetch\(|XMLHttpRequest|document\.cookie|localStorage|sessionStorage/.test(sohuCode))
  // Execute the actual generated probe, not a separate approximation of its navigation logic.
  let deepPagerCode
  await assert.rejects(api.readArticleContentPage('cnblogs', 'posts:11', async code => { deepPagerCode = code; throw Error('capture generated probe') }), /capture generated probe/)
  const pagerState = { page: 1, clicks: [] }
  const cnLocation = {
    origin: 'https://i.cnblogs.com', hostname: 'i.cnblogs.com', protocol: 'https:', pathname: '/posts',
    get href() { return `https://i.cnblogs.com/posts?page=${pagerState.page}` },
  }
  const cnDocument = {
    readyState: 'complete',
    body: {
      querySelectorAll: () => [],
      querySelector: selector => selector === '.cnb-pager-position' ? {
        querySelectorAll: () => [{
          href: `https://i.cnblogs.com/posts?page=${pagerState.page + 1}`,
          click: () => { pagerState.page += 1; pagerState.clicks.push(pagerState.page) },
        }],
      } : null,
    },
  }
  const cnContext = vm.createContext({ document: cnDocument, location: cnLocation, URL })
  assert.equal(vm.runInContext(deepPagerCode, cnContext).state, 'loading')
  assert.deepEqual(pagerState.clicks, [2], 'deep cursor should first follow the only rendered adjacent page 2')
  assert.equal(vm.runInContext(deepPagerCode, cnContext).state, 'loading')
  assert.deepEqual(pagerState.clicks, [2, 3], 'next poll should follow adjacent page 3 rather than demand a page 11 link')

  // Real single-item lists use 第1篇 rather than 第1-1篇; exercise the generated probe.
  let singleItemCode
  await assert.rejects(api.readArticleContentPage('cnblogs', 'articles:1', async code => { singleItemCode = code; throw Error('capture single-item probe') }), /capture single-item probe/)
  function singleItemPagerContext(pagerText) {
    let clock = 1000
    const inner = innerText => ({ innerText })
    const title = inner('One article')
    const cells = [title, inner('2026-10-28 14:12'), inner('已发布')]
    const rowNode = {
      querySelector: selector => selector === 'a.entry.post-title-appendix' ? { href: 'https://www.cnblogs.com/u/articles/23467169' } : selector === '.post-title-content' ? title : null,
      querySelectorAll: selector => selector === 'td' ? cells : [],
    }
    const table = {
      querySelector: selector => selector === 'thead' ? inner('标题 发布时间 发布状态') : null,
      querySelectorAll: selector => selector === 'tr.post-list-item' ? [rowNode] : [],
    }
    const pager = { querySelector: selector => selector === '.post-list-pager-total-count' ? inner(pagerText) : selector === 'cnb-pager a.current' ? inner('1') : null }
    const context = vm.createContext({
      URL, window: {}, Date: class extends Date { static now() { return clock } },
      location: { origin: 'https://i.cnblogs.com', hostname: 'i.cnblogs.com', protocol: 'https:', pathname: '/articles', href: 'https://i.cnblogs.com/articles' },
      document: { readyState: 'complete', body: { querySelectorAll: () => [], querySelector: selector => selector === 'table' ? table : selector === '.cnb-pager-position' ? pager : null } },
    })
    return { run: () => vm.runInContext(singleItemCode, context), advance: () => { clock += 500 } }
  }
  for (const pagerText of ['第\n1\n篇,\u00a0\n共1篇\n1\n10\n/页', '第 1-1 篇, 共1篇']) {
    const fixture = singleItemPagerContext(pagerText)
    assert.equal(fixture.run().state, 'loading', `valid single-item pager should enter stability check: ${pagerText}`)
    fixture.advance()
    const ready = fixture.run()
    assert.equal(ready.state, 'ready')
    assert.equal(ready.total, 1)
    assert.equal(ready.hasMore, false)
    assert.equal(ready.rows.length, 1)
    assert.equal(api.normalizeArticleContentPage('cnblogs', ready, 'articles:1').nextCursor, null)
  }
  for (const pagerText of ['第 2 篇, 共1篇', '第 2-1 篇, 共1篇', '第 1-2 篇, 共1篇', '第 0 篇, 共1篇']) {
    assert.equal(singleItemPagerContext(pagerText).run().state, 'error', `invalid pager range must fail closed: ${pagerText}`)
  }

  let sohuAssignments = 0
  const correctSohuContext = vm.createContext({
    URL, window: {},
    location: {
      origin: 'https://mp.sohu.com', hostname: 'mp.sohu.com', protocol: 'https:',
      pathname: '/mpfe/v4/contentManagement/first/page',
      href: 'https://mp.sohu.com/mpfe/v4/contentManagement/first/page?newsType=1',
      assign: () => { sohuAssignments += 1 },
    },
    document: { readyState: 'complete', body: { querySelector: () => null } },
  })
  assert.equal(vm.runInContext(sohuCode, correctSohuContext).state, 'loading')
  assert.equal(sohuAssignments, 0, 'correct Sohu pathname plus newsType=1 must not trigger repeated navigation')

  // Juejin fixture normalization and reader contract
  const juejinRow = { id: '7716443423301042211', title: 'Next.js官网适配AI搜索工程实战', url: 'https://juejin.cn/post/7716443423301042211', publishedAt: 1796625572000, type: '文章', status: '已发布' }
  const juejinPage = api.normalizeArticleContentPage('juejin', shape([juejinRow], { hasMore: false, total: 1 }), '1')
  assert.equal(juejinPage.items[0].externalId, '7716443423301042211')
  assert.equal(juejinPage.items[0].url, 'https://juejin.cn/post/7716443423301042211')
  assert.equal(juejinPage.items[0].platformStatus, '已发布')
  assert.equal(juejinPage.nextCursor, null)
  const juejinPending = api.normalizeArticleItem('juejin', { ...juejinRow, url: null, status: '审核中' })
  assert.equal(juejinPending.url, null)
  assert.equal(juejinPending.platformStatus, '审核中')
  assert.throws(() => api.normalizeArticleItem('juejin', { ...juejinRow, url: 'https://juejin.cn/post/999999999999' }))
  let juejinCode
  const juejinRead = await api.readArticleContentPage('juejin', undefined, async code => {
    juejinCode = code
    new vm.Script(code)
    return { state: 'ready', ...shape([juejinRow]) }
  })
  assert.ok(juejinCode.includes('api.juejin.cn/content_api/v1/article/query_list'))
  assert.equal(juejinRead.items.length, 1)

  // NetEase Hao fixture normalization and reader contract
  const neteaseRow = { id: 'LDL1Q4DJ0556QW24', title: '从SEO到GEO：企业AI搜索流量变局', url: 'https://www.163.com/dy/article/LDL1Q4DJ0556QW24.html', publishedAt: '2026-12-08 16:48', type: '文章', status: '已发布' }
  const neteasePage = api.normalizeArticleContentPage('netease', shape([neteaseRow], { hasMore: false, total: 1 }), '1')
  assert.equal(neteasePage.items[0].externalId, 'LDL1Q4DJ0556QW24')
  assert.equal(neteasePage.items[0].url, 'https://www.163.com/dy/article/LDL1Q4DJ0556QW24.html')
  assert.equal(neteasePage.items[0].platformStatus, '已发布')
  assert.equal(neteasePage.nextCursor, null)
  assert.throws(() => api.normalizeArticleItem('netease', { ...neteaseRow, url: 'https://www.163.com/dy/article/WRONGID12345.html' }))
  let neteaseCode
  const neteaseRead = await api.readArticleContentPage('netease', undefined, async code => {
    neteaseCode = code
    new vm.Script(code)
    return { state: 'ready', ...shape([neteaseRow]) }
  })
  assert.ok(neteaseCode.includes('163.com/dy/article/'))
  assert.equal(neteaseRead.items.length, 1)

  console.log('PASS article metadata fixtures: normalization, strict shapes, cursors, readiness, login, generated adjacent-pager, single-item range, Sohu, Juejin and NetEase regressions')
}
main().catch(error => { console.error(error); process.exitCode = 1 })
