const assert = require('node:assert/strict')

const { SPECS, PLATFORM_KEYS } = require('../dist/main/platform/specs')
const { toRemotePlatform, fromRemotePlatform, remotePlatformIds } = require('../dist/main/platform/remote-keys')
const { isArticleUrl, canonicalArticleUrl } = require('../dist/main/platform/article-url')
const { publicContentUrl, CONTENT_PLATFORMS } = require('../dist/shared/published-content-policy')

// 1. Spec & platform registration
assert.ok(PLATFORM_KEYS.includes('netease'), 'netease should be registered in PLATFORM_KEYS')
assert.equal(SPECS.netease.name, '网易号')
assert.equal(SPECS.netease.editorKind, 'contenteditable')
assert.equal(SPECS.netease.loginUrl, 'https://mp.163.com/')
assert.equal(SPECS.netease.editorUrl, 'https://mp.163.com/#/article-publish')

// 2. Remote key mapping
assert.equal(toRemotePlatform('netease'), 'netease')
assert.equal(fromRemotePlatform('netease'), 'netease')
assert.ok(remotePlatformIds().includes('netease'))

// 3. Public URL validation & canonicalization
assert.equal(isArticleUrl('netease', 'https://www.163.com/dy/article/J1234567890ABCD1.html'), true)
assert.equal(isArticleUrl('netease', 'https://c.m.163.com/news/a/J1234567890ABCD1.html'), true)
assert.equal(isArticleUrl('netease', 'https://mp.163.com/#/article-publish'), false)
assert.equal(
  canonicalArticleUrl('netease', 'https://c.m.163.com/news/a/J1234567890ABCD1.html?spss=newsapp'),
  'https://www.163.com/dy/article/J1234567890ABCD1.html',
)
assert.equal(
  canonicalArticleUrl('netease', 'https://www.163.com/dy/article/J1234567890ABCD1.html?f=post'),
  'https://www.163.com/dy/article/J1234567890ABCD1.html',
)
assert.ok(CONTENT_PLATFORMS.includes('netease'))
assert.equal(
  publicContentUrl('https://www.163.com/dy/article/J1234567890ABCD1.html', 'netease'),
  'https://www.163.com/dy/article/J1234567890ABCD1.html',
)
assert.equal(publicContentUrl('https://mp.163.com/#/article-manage', 'netease'), null)

console.log('smoke-netease OK')
