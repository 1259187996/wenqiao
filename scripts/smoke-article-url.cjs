/**
 * 头条号「公开文章页」判定与改写的回归测试。
 *
 * 背景（2026-11-26 用户反馈）：文章发出去了，详情页的回执链接却是
 * `mp.toutiao.com/preview_article?pgc_id=…`，对外打开 502。
 * 根因是 `toutiaohao` 的正则写成了 `(article|a)\d+`，`/article/<id>/` 中间那个斜杠
 * 让它一条都匹配不上，于是 `finish()` 认为「不是文章页」，把后台地址原样存了下来。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')

const source = path.resolve(__dirname, '../src/main/platform/article-url.ts')
const compiled = stripTypeScriptTypes(fs.readFileSync(source, 'utf8'), { mode: 'strip' }).replace(/^export /gm, '')
const mod = { exports: {} }
vm.runInNewContext(
  compiled + '\nmodule.exports = { isArticleUrl, articleUrlPattern, canonicalArticleUrl };',
  { module: mod, URL },
  { filename: source },
)
const { isArticleUrl, articleUrlPattern, canonicalArticleUrl } = mod.exports

const ARTICLE_ID = '7712377325874102822'

// 1) 公开页的三种写法都必须认（第一种就是这次出事的那个）
for (const url of [
  `https://www.toutiao.com/article/${ARTICLE_ID}/`,
  `https://www.toutiao.com/article/${ARTICLE_ID}`,
  `https://www.toutiao.com/item/${ARTICLE_ID}/`,
  `https://www.toutiao.com/i${ARTICLE_ID}/`,
  `https://m.toutiao.com/i${ARTICLE_ID}/`,
]) {
  assert.equal(isArticleUrl('toutiaohao', url), true, `应认作文章页：${url}`)
}

// 2) 创作者后台的预览页不是文章页——它就是这次 502 的来源
for (const url of [
  `https://mp.toutiao.com/preview_article/?pgc_id=${ARTICLE_ID}&enter_from=click_creation_center`,
  `https://mp.toutiao.com/profile_v4/graphic/detail?pgc_id=${ARTICLE_ID}`,
  'https://mp.toutiao.com/profile_v4/graphic/publish',
  'https://mp.toutiao.com/',
]) {
  assert.equal(isArticleUrl('toutiaohao', url), false, `不该认作文章页：${url}`)
}

// 3) 预览页能改写成公开页（回执必须存这一条）
assert.equal(
  canonicalArticleUrl('toutiaohao', `https://mp.toutiao.com/preview_article/?pgc_id=${ARTICLE_ID}&enter_from=click_creation_center&category_name=creation_center`),
  `https://www.toutiao.com/article/${ARTICLE_ID}/`,
)
assert.equal(canonicalArticleUrl('toutiaohao', `https://www.toutiao.com/profile_v4/graphic/detail?item_id=${ARTICLE_ID}`), `https://www.toutiao.com/article/${ARTICLE_ID}/`)
assert.equal(canonicalArticleUrl('toutiaohao', `https://www.toutiao.com/profile_v4/graphic/detail?article_id=${ARTICLE_ID}`), `https://www.toutiao.com/article/${ARTICLE_ID}/`)

// 4) 已经是公开页 / 别的平台 / 别的域名 / id 不像文章 id → 不改写
assert.equal(canonicalArticleUrl('toutiaohao', `https://www.toutiao.com/article/${ARTICLE_ID}/`), null)
assert.equal(canonicalArticleUrl('zhihu', `https://mp.toutiao.com/preview_article/?pgc_id=${ARTICLE_ID}`), null)
assert.equal(canonicalArticleUrl('toutiaohao', `https://evil.test/preview_article/?pgc_id=${ARTICLE_ID}`), null)
assert.equal(canonicalArticleUrl('toutiaohao', 'https://mp.toutiao.com/preview_article/?pgc_id=12345'), null, '短 id 不能拼成假链接')
assert.equal(canonicalArticleUrl('toutiaohao', 'https://mp.toutiao.com/preview_article/?pgc_id=abc'), null)
assert.equal(canonicalArticleUrl('toutiaohao', ''), null)
assert.equal(canonicalArticleUrl('toutiaohao', null), null)
assert.equal(canonicalArticleUrl('toutiaohao', 'not a url'), null)

// 5) 列表页里挑链接用的正则跟判定保持一致
const pattern = articleUrlPattern('toutiaohao')
assert.ok(pattern.test(`https://www.toutiao.com/article/${ARTICLE_ID}/`))
assert.equal(pattern.test(`https://mp.toutiao.com/preview_article/?pgc_id=${ARTICLE_ID}`), false)

// 6) 其他平台的判据不能被顺手改坏
assert.equal(isArticleUrl('zhihu', 'https://zhuanlan.zhihu.com/p/2109302184508772954'), true)
assert.equal(isArticleUrl('zhihu', 'https://zhuanlan.zhihu.com/write'), false)
assert.equal(isArticleUrl('baijiahao', 'https://baijiahao.baidu.com/s?id=1234567890'), true)
assert.equal(isArticleUrl('baijiahao', 'https://baijiahao.baidu.com/builder/rc/edit'), false)
assert.equal(isArticleUrl('csdn', 'https://blog.csdn.net/u/article/details/123'), true)
assert.equal(isArticleUrl('csdn', 'https://mp.csdn.net/mp_blog/creation/success/123'), false)
assert.equal(isArticleUrl('cnblogs', 'https://www.cnblogs.com/u/p/23442894.html'), true)
assert.equal(isArticleUrl('cnblogs', 'https://www.cnblogs.com/muyu-geo/p/23865674'), true, '博客园不带 .html 后缀的公开链接也必须识别')
assert.equal(isArticleUrl('cnblogs', 'https://www.cnblogs.com/muyu-geo/articles/23865674'), true, '博客园文章页 /articles/<id> 也必须识别')
assert.equal(isArticleUrl('cnblogs', 'https://i.cnblogs.com/posts/edit-done;postId=23865674;isPublished=false'), false, '博客园 edit-done 后台页不是公开文章页')
assert.equal(isArticleUrl('gongzhonghao', 'https://mp.weixin.qq.com/s/abcdef'), true)
assert.equal(isArticleUrl('unknown-platform', 'https://example.test/x'), true)
assert.equal(isArticleUrl('toutiaohao', null), false)

console.log('smoke-article-url: ok')
