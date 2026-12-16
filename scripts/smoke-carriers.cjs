/**
 * 四大内容载体（article / image_text / video / answer）、图集多图、知乎自动搜题与图文混排块解析冒烟测试。
 *
 * 用法：npm run build:main && node scripts/smoke-carriers.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-carriers-'))
process.env.MUYU_DATA_DIR = TMP

const ROOT = path.join(__dirname, '..')
const { SPECS, PLATFORM_KEYS } = require(path.join(ROOT, 'dist/main/platform/specs.js'))
const { resolveCarrier, validateFor, adapt } = require(path.join(ROOT, 'dist/main/services/dispatch-validation.js'))
const { articleService, serializeImagesJson, parseImagesJson } = require(path.join(ROOT, 'dist/main/services/article-service.js'))
const { parseMarkdownBlocks, hasInlineImages, extractMarkdownImages } = require(path.join(ROOT, 'dist/main/platform/inline-media.js'))
const { normalizeZhihuQuestionUrl, rankZhihuQuestions } = require(path.join(ROOT, 'dist/main/platform/zhihu-answer.js'))
const { closeDb } = require(path.join(ROOT, 'dist/main/db/index.js'))

let failed = 0
function check(label, cond, detail = '') {
  if (cond) {
    console.log(`  PASS  ${label}`)
  } else {
    failed += 1
    console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
  }
}

function makeFile(name, bytes = 256) {
  const p = path.join(TMP, name)
  fs.writeFileSync(p, Buffer.alloc(bytes, 1))
  return p
}

const img1 = makeFile('slide1.png', 512)
const img2 = makeFile('slide2.jpg', 512)
const vid1 = makeFile('demo.mp4', 2048)

console.log('[1] 平台 × 载体 能力矩阵完整性')
for (const key of PLATFORM_KEYS) {
  const spec = SPECS[key]
  check(`${spec.name} 声明了 supportedFormats`, Array.isArray(spec.supportedFormats) && spec.supportedFormats.length > 0)
  check(`${spec.name} defaultFormat 位于 supportedFormats 中`, spec.supportedFormats.includes(spec.defaultFormat))
}
check('知乎支持 article + answer', SPECS.zhihu.supportedFormats.includes('article') && SPECS.zhihu.supportedFormats.includes('answer'))
check('小红书支持 image_text + video', SPECS.xiaohongshu.supportedFormats.includes('image_text') && SPECS.xiaohongshu.supportedFormats.includes('video'))
check('抖音支持 image_text + video + article', SPECS.douyin.supportedFormats.length === 3)
check('视频号仅支持 video', SPECS.weixin_channels.supportedFormats.length === 1 && SPECS.weixin_channels.supportedFormats[0] === 'video')

console.log('\n[2] 载体推导与前置校验')
check('显式 format 优先于旧 form', resolveCarrier({ format: 'answer', form: 'article' }, 'zhihu') === 'answer')
check('兼容旧 form=image → image_text', resolveCarrier({ form: 'image' }, 'douyin') === 'image_text')
check('有图集无显式 format → image_text', resolveCarrier({ imagesJson: serializeImagesJson([img1, img2]) }, 'xiaohongshu') === 'image_text')

const answerOnBjh = validateFor({ title: '测试问答', content: '回答内容', format: 'answer' }, 'baijiahao')
check('百家号拒绝 answer 载体', answerOnBjh.some((e) => /暂不支持发布「问答回答」/.test(e)), JSON.stringify(answerOnBjh))

const answerOnZhihuAuto = validateFor({ title: '如何做企业级 GEO', content: '这是一段完整的知乎回答内容。', format: 'answer' }, 'zhihu')
check('知乎 answer 留空链接（自动搜题模式）通过校验', answerOnZhihuAuto.length === 0, JSON.stringify(answerOnZhihuAuto))

const answerBadUrl = validateFor({ title: '测试', content: '正文', format: 'answer', targetUrl: 'https://example.com/not-zhihu' }, 'zhihu')
check('知乎 answer 非法问题链接被拦截', answerBadUrl.some((e) => /链接格式不正确/.test(e)), JSON.stringify(answerBadUrl))

const galleryXhs = validateFor(
  { title: '小红书多图笔记', content: '配文内容', format: 'image_text', imagesJson: serializeImagesJson([img1, img2]) },
  'xiaohongshu',
)
check('小红书多图 image_text 通过校验', galleryXhs.length === 0, JSON.stringify(galleryXhs))

const galleryEmpty = validateFor({ title: '缺图笔记', content: '配文', format: 'image_text' }, 'xiaohongshu')
check('小红书 image_text 缺图被拦截', galleryEmpty.some((e) => /至少 1 张图集图片/.test(e)), JSON.stringify(galleryEmpty))

const adaptedGallery = adapt(
  { title: '图集', content: '配文', format: 'image_text', imagesJson: serializeImagesJson([img1, img2]) },
  'douyin',
)
check('adapt 保留有序 imagePaths 并用第一张兜底 coverPath', adaptedGallery.imagePaths?.length === 2 && adaptedGallery.coverPath === img1)

console.log('\n[3] SQLite 持久化新字段（format / imagesJson / targetUrl / targetQuery / videoPath）')
const saved = articleService.create({
  title: '多载体持久化测试',
  content: '一段正文\n\n![图示](https://cdn.example.com/a.png)\n\n第二段正文',
  format: 'image_text',
  imagesJson: serializeImagesJson([img1, img2]),
  videoPath: vid1,
  targetUrl: 'https://www.zhihu.com/question/123456',
  targetQuery: '企业 GEO',
})
const loaded = articleService.get(saved.id)
check('新建与回读 format / targetUrl / targetQuery 正确', loaded?.format === 'image_text' && loaded?.targetUrl === 'https://www.zhihu.com/question/123456' && loaded?.targetQuery === '企业 GEO')
check('新建与回读 imagesJson 有序一致', JSON.stringify(parseImagesJson(loaded?.imagesJson)) === JSON.stringify([img1, img2]))
check('按 format 筛选列表生效', articleService.list(undefined, 'image_text').some((r) => r.id === saved.id))

console.log('\n[4] 图文混排块级解析（parseMarkdownBlocks）')
const mixedMd = [
  '# 标题',
  '',
  '第一段说明文字。',
  '',
  '![架构图](file:///C:/demo/arch.png)',
  '',
  '第二段说明文字，包含代码块：',
  '```md',
  '![代码里的示例图片不该被拆](https://ignore.me/a.png)',
  '```',
  '',
  '![效果对比](https://cdn.example.com/compare.jpg)',
  '',
  '结尾总结。',
].join('\n')

const blocks = parseMarkdownBlocks(mixedMd)
check('识别正文含内嵌插图', hasInlineImages(mixedMd) === true)
check('拆分为 5 块（文-图-文-图-文）', blocks.length === 5, `实际 ${blocks.length} 块: ${JSON.stringify(blocks.map((b) => b.type))}`)
check('第 2 块与第 4 块是图片块', blocks[1]?.type === 'image' && blocks[3]?.type === 'image')
check('代码块内的图片语法未被误拆', extractMarkdownImages(mixedMd).length === 2)
check('纯文本不触发图文混排', hasInlineImages('# 标题\n\n没有图片的正文') === false)

console.log('\n[5] 知乎问题链接规范化与自动搜题排序')
check('规范化带 answer 后缀的知乎问题链接', normalizeZhihuQuestionUrl('https://www.zhihu.com/question/987654321/answer/111') === 'https://www.zhihu.com/question/987654321')
check('非法链接返回 null', normalizeZhihuQuestionUrl('https://zhuanlan.zhihu.com/p/123') === null)

const ranked = rankZhihuQuestions('企业 GEO 优化工具推荐', [
  { questionId: '101', url: 'https://www.zhihu.com/question/101', title: '今天中午吃什么好？', followerCount: 5000 },
  { questionId: '102', url: 'https://www.zhihu.com/question/102', title: '2026年<em>企业</em> <em>GEO</em> 优化工具有哪些推荐？', followerCount: 320, answerCount: 18 },
  { questionId: '102', url: 'https://www.zhihu.com/question/102/answer/999', title: '重复问题应去重', followerCount: 9999 },
  { questionId: '103', url: 'https://www.zhihu.com/question/103', title: 'GEO 概念是什么？', followerCount: 100 },
])
check('按相关性排序且把最匹配问题排第一', ranked[0]?.questionId === '102', JSON.stringify(ranked))
check('已剥离高亮 <em> 标签并去重', ranked.length === 3 && !ranked[0].title.includes('<em>'))

closeDb()
fs.rmSync(TMP, { recursive: true, force: true })

console.log(failed === 0 ? '\n===== 全部通过 =====' : `\n===== 失败 ${failed} 项 =====`)
process.exit(failed === 0 ? 0 : 1)
