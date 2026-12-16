const assert = require('node:assert/strict')
const Module = require('node:module')
const original = Module._load
let window, call, failure, finalUrl, loadFailure = false, loadError
const families = {
  articles: { zhihu: 'https://www.zhihu.com/creator', cnblogs: 'https://i.cnblogs.com/posts', sohu: 'https://mp.sohu.com/home', juejin: 'https://juejin.cn/creator/content/article/essays', netease: 'https://mp.163.com/#/content-manage' },
  social: { gongzhonghao: 'https://mp.weixin.qq.com/', xiaohongshu: 'https://creator.xiaohongshu.com/new/note-manager' },
  video: { douyin: 'https://creator.douyin.com/creator-micro/content/manage', weixin_channels: 'https://channels.weixin.qq.com/' },
}
class FakeWindow {
  constructor(options) { window = this; this.options = options; this.destroyed = false; this.webContents = { setUserAgent() {}, getURL: () => finalUrl || this.url, mainFrame: { executeJavaScript: async code => { assert.equal(code, 'metadata probe'); return 'sandbox result' } } } }
  async loadURL(url) { this.url = url; if (loadFailure) throw loadError }
  isDestroyed() { return this.destroyed }
  destroy() { this.destroyed = true }
}
Module._load = function(request, ...args) {
  if (request === 'electron') return { BrowserWindow: FakeWindow }
  if (request === './session-manager') return { sessionManager: { partitionOf: id => `persist:acct_${id}` } }
  const family = Object.keys(families).find(key => request === `./published-content-${key}`)
  if (family) {
    const name = family === 'articles' ? 'Article' : family === 'social' ? 'Social' : 'Video'
    return { [`${family === 'articles' ? 'ARTICLE' : family.toUpperCase()}_CONTENT_HOMES`]: families[family], [`read${name}ContentPage`]: async (platform, cursor, execute) => {
      call = { platform, cursor, family }
      assert.equal(await execute('metadata probe'), 'sandbox result')
      if (failure) throw Error('metadata read failed')
      return { items: [], nextCursor: null }
    } }
  }
  return original.call(this, request, ...args)
}
;(async () => {
  const { readPublishedPage } = require('../dist/main/platform/published-content')
  for (const [family, homes] of Object.entries(families)) for (const [platform, home] of Object.entries(homes)) {
    const result = await readPublishedPage({ id: 987, platform }, 'opaque:cursor')
    assert.deepEqual(result, { items: [], nextCursor: null })
    assert.deepEqual(call, { platform, cursor: 'opaque:cursor', family })
    assert.equal(window.url, home)
    assert.equal(window.options.webPreferences.partition, 'persist:acct_987')
    assert.equal(window.options.webPreferences.sandbox, true)
    assert.equal(window.options.webPreferences.nodeIntegration, false)
    assert.equal(window.options.show, false)
    assert.equal(window.destroyed, true)
  }
  loadFailure = true
  await assert.rejects(readPublishedPage({ id: 987, platform: 'weixin_channels' }), /内容页导航失败：未知页面错误/)
  assert.equal(window.destroyed, true)
  loadError = new Error('ERR_ABORTED fixture')
  await assert.rejects(readPublishedPage({ id: 987, platform: 'weixin_channels' }), /内容页导航失败：ERR_ABORTED fixture/)
  assert.equal(window.destroyed, true)
  loadFailure = false
  failure = true
  await assert.rejects(readPublishedPage({ id: 987, platform: 'gongzhonghao' }), /metadata read failed/)
  assert.equal(window.destroyed, true)
  failure = false; finalUrl = 'https://passport.example.com/login'
  await assert.rejects(readPublishedPage({ id: 987, platform: 'douyin' }), /登录跳转/)
  assert.equal(window.destroyed, true)
  console.log('PASS seven-platform router: isolated account partition, adapter cursors, sandbox, final origin guard and cleanup on success/error')
})().catch(error => { console.error(error); process.exitCode = 1 }).finally(() => { Module._load = original })
