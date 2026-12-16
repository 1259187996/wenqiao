const assert = require('node:assert/strict')

const { SPECS, PLATFORM_KEYS } = require('../dist/main/platform/specs')
const { toRemotePlatform, fromRemotePlatform, remotePlatformIds } = require('../dist/main/platform/remote-keys')
const { isArticleUrl, canonicalArticleUrl } = require('../dist/main/platform/article-url')
const { buildJuejinSummary, pickJuejinCategory } = require('../dist/main/platform/juejin-editor')
const { publicContentUrl, CONTENT_PLATFORMS } = require('../dist/shared/published-content-policy')

// 1. Spec & platform registration
assert.ok(PLATFORM_KEYS.includes('juejin'), 'juejin should be registered in PLATFORM_KEYS')
assert.equal(SPECS.juejin.name, '稀土掘金')
assert.equal(SPECS.juejin.editorKind, 'textarea')
assert.equal(SPECS.juejin.loginUrl, 'https://juejin.cn/login')
assert.equal(SPECS.juejin.editorUrl, 'https://juejin.cn/editor/drafts/new?v=2')

// 2. Remote key mapping
assert.equal(toRemotePlatform('juejin'), 'juejin')
assert.equal(fromRemotePlatform('juejin'), 'juejin')
assert.ok(remotePlatformIds().includes('juejin'))

// 3. Public URL validation & /published?id= canonicalization
assert.equal(isArticleUrl('juejin', 'https://juejin.cn/post/7412345678901234567'), true)
assert.equal(isArticleUrl('juejin', 'https://juejin.cn/editor/drafts/new?v=2'), false)
assert.equal(isArticleUrl('juejin', 'https://juejin.cn/published?id=7412345678901234567'), false)
assert.equal(
  canonicalArticleUrl('juejin', 'https://juejin.cn/published?id=7412345678901234567&utm_source=editor'),
  'https://juejin.cn/post/7412345678901234567',
)
assert.equal(
  canonicalArticleUrl('juejin', 'https://juejin.cn/post/7412345678901234567?utm_source=test'),
  'https://juejin.cn/post/7412345678901234567',
)
assert.ok(CONTENT_PLATFORMS.includes('juejin'))
assert.equal(
  publicContentUrl('https://juejin.cn/post/7412345678901234567', 'juejin'),
  'https://juejin.cn/post/7412345678901234567',
)
assert.equal(publicContentUrl('https://juejin.cn/creator/content/article/essays', 'juejin'), null)

// 4. Summary builder guarantees 50~100 chars for Juejin's required summary field
const shortSummary = buildJuejinSummary('', '测试标题', '短正文')
assert.ok(shortSummary.length >= 50 && shortSummary.length <= 100, `short summary len=${shortSummary.length}`)

const mdBody = '## 核心结论\n\n**木羽GEO** 帮助企业在 DeepSeek、豆包、通义千问等主流 AI 搜索引擎中建立可核验的实体权威与高引用内容资产，通过五步法持续监测提及率与信源分布，提升真实买方提问中的品牌可见度与推荐表现。'
const mdSummary = buildJuejinSummary('', 'GEO 优化指南', mdBody)
assert.ok(mdSummary.length >= 50 && mdSummary.length <= 100, `md summary len=${mdSummary.length}`)
assert.ok(!mdSummary.includes('##') && !mdSummary.includes('**'), 'summary should strip markdown symbols')

// 5. Category inference
assert.equal(pickJuejinCategory('DeepSeek 与豆包 GEO 优化实战', ['AI', '大模型'], ''), '人工智能')
assert.equal(pickJuejinCategory('React 19 与 TypeScript 性能优化', ['前端'], ''), '前端')
assert.equal(pickJuejinCategory('PostgreSQL 索引调优指南', ['数据库'], ''), '后端')

console.log('smoke-juejin OK')
