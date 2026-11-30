/**
 * 封面能力 + 文章状态回写冒烟。
 *
 * 覆盖三块纯逻辑（不需要 Electron / 不需要真机登录）：
 *   1. prepareCover：封面文件校验（不存在 / 空文件 / 格式 / 超限 / 正常）
 *   2. validateFor / warnFor：封面必填拦截、摘要软提醒
 *   3. 发布成功后的文章状态回写（draft → published，只升不降）
 *
 * 另外用 mock 窗口验证「必填平台封面失败 → 中止」与「人工通道 softCover → 继续」的接线。
 *
 * ⚠️ 全程用 MUYU_DATA_DIR 指向临时目录，绝不写生产库（%APPDATA%\muyu-dispatch）。
 * 用法：node scripts/smoke-cover.cjs
 */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

// 必须在 require 业务模块之前设置：paths.ts 在 getDb() 时才解析目录，
// 但提前设置能保证所有模块读到同一个临时目录。
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-cover-'))
process.env.MUYU_DATA_DIR = TMP

const ROOT = path.join(__dirname, '..')
const { prepareCover, uploadCover, fillEditor } = require(path.join(ROOT, 'dist/main/platform/executor.js'))
const { SPECS } = require(path.join(ROOT, 'dist/main/platform/specs.js'))
const { validateFor, warnFor } = require(path.join(ROOT, 'dist/main/services/dispatch-service.js'))
const { articleService } = require(path.join(ROOT, 'dist/main/services/article-service.js'))

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log(`  PASS  ${name}`)
  } else {
    fail++
    console.log(`  FAIL  ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 240) : ''}`)
  }
}
const has = (arr, kw) => Array.isArray(arr) && arr.some((s) => String(s).includes(kw))

/** 1x1 PNG，用于「合法封面」用例 */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

function tmpFile(name, content) {
  const p = path.join(TMP, name)
  fs.writeFileSync(p, content)
  return p
}

async function main() {
  const png = tmpFile('cover.png', Buffer.from(PNG_BASE64, 'base64'))
  const gif = tmpFile('cover.gif', Buffer.from('GIF89a', 'ascii'))
  const txt = tmpFile('cover.txt', 'not an image')
  const empty = tmpFile('empty.png', '')
  const big = path.join(TMP, 'big.png')
  fs.writeFileSync(big, Buffer.alloc(11 * 1024 * 1024, 1))

  console.log('封面文件校验（prepareCover）')
  ok('未设置封面 → 失败', prepareCover(undefined).ok === false)
  ok('空路径 → 失败', prepareCover('   ').ok === false)
  ok('文件不存在 → 失败', has([prepareCover(path.join(TMP, 'nope.png')).error], '不存在'))
  ok('空文件 → 失败', has([prepareCover(empty).error], '空的'))
  ok('不支持格式 → 失败', has([prepareCover(txt).error], '格式'))
  ok('超过 10MB → 失败', has([prepareCover(big).error], '10MB'))
  const good = prepareCover(png)
  ok('合法 png → 成功', good.ok && good.mime === 'image/png' && String(good.name) === 'cover.png')
  ok('png 读到 base64', typeof good.base64 === 'string' && good.base64.length > 0)
  ok('gif 识别为 image/gif', prepareCover(gif).mime === 'image/gif')

  console.log('\n发布前置校验（validateFor / warnFor）')
  const longText = '正'.repeat(320)
  const bb = (over = {}) => ({ title: '封面测试标题', content: longText, ...over })
  ok(
    '百家号缺封面 → 拦截',
    has(validateFor(bb(), 'baijiahao'), '封面'),
    validateFor(bb(), 'baijiahao'),
  )
  ok(
    '百家号封面路径不可用 → 拦截',
    has(validateFor(bb({ coverPath: path.join(TMP, 'nope.png') }), 'baijiahao'), '封面'),
  )
  ok('百家号有合法封面 → 通过', validateFor(bb({ coverPath: png }), 'baijiahao').length === 0)
  ok(
    '百家号短标题仍被拦（原有规则没被破坏）',
    has(validateFor(bb({ title: '短', coverPath: png }), 'baijiahao'), '标题'),
  )
  ok(
    '百家号正文不足 300 字仍被拦',
    has(validateFor(bb({ content: '短正文', coverPath: png }), 'baijiahao'), '正文'),
  )
  ok('公众号缺封面 → 拦截', has(validateFor(bb(), 'gongzhonghao'), '封面'))
  ok('知乎不要求封面 → 不拦', validateFor(bb({ content: '正文' }), 'zhihu').length === 0)
  ok(
    '非必填平台给了坏封面 → 提示但不放过',
    has(validateFor({ title: '标题够长', content: '正文', coverPath: txt }, 'zhihu'), '封面'),
  )
  ok(
    '公众号缺摘要 → 只是警告',
    warnFor({ summary: '' }, 'gongzhonghao').length === 1 &&
      has(warnFor({ summary: '' }, 'gongzhonghao'), '摘要'),
  )
  ok('公众号有摘要 → 无警告', warnFor({ summary: '摘要' }, 'gongzhonghao').length === 0)
  ok('知乎无摘要警告', warnFor({ summary: '' }, 'zhihu').length === 0)

  console.log('\n封面 selector 配置')
  ok('百家号已配置封面上传', (SPECS.baijiahao.selectors.cover ?? []).length > 0)
  ok('百家号封面入口按钮已配置', (SPECS.baijiahao.selectors.coverButton ?? []).length > 0)
  ok(
    '公众号未校准 → 不配 selector（避免把封面灌进正文图）',
    (SPECS.gongzhonghao.selectors.cover ?? []).length === 0,
  )

  console.log('\n封面上传接线（mock 窗口，无 file input）')
  const spec = {
    key: 'zhihu',
    name: '测试平台',
    loginUrl: '',
    editorUrl: '',
    rules: { titleMax: 100, titleMin: 1, contentMin: 0, tagMax: 5, requireCover: true, needSummary: false },
    editorKind: 'contenteditable',
    selectors: {
      loggedIn: ['text:写文章'],
      title: ['textarea[placeholder*="标题"]'],
      content: ['div[contenteditable="true"]'],
      cover: ['input[type="file"]'],
      coverButton: ['text:设置封面'],
      publishButton: ['text:发布'],
      successHint: ['url:/p/'],
    },
  }
  function mockWindow() {
    const frame = {
      url: 'https://example.com/write',
      frames: [],
      executeJavaScript: async (code) => {
        // 页面里只有标题/正文/发布按钮，没有 file input → 封面上传必然失败
        const present = ['textarea[placeholder*="标题"]', 'div[contenteditable="true"]', 'text:发布']
        // ⚠️ 不能用 code.includes('__findAny') 判断：FIND_FN 每次都会注入 __findAny 定义
        if (code.includes('DataTransfer')) return false
        if (code.includes('.click()')) return true
        const sels = [...code.matchAll(/__find(?:In)?\((?:[^,()[\]]+,\s*)?(\[.*?\])\)/gs)]
          .map((m) => JSON.parse(m[1]))
          .flat()
        return sels.some((s) => present.includes(s))
      },
    }
    return {
      webContents: { mainFrame: frame, getURL: () => frame.url, sendInputEvent: () => {}, focus: () => {} },
    }
  }
  const r = await uploadCover(mockWindow(), spec, png, () => {})
  ok('找不到封面控件 → 返回失败而不是跳过', r.ok === false && !r.skipped)
  ok('失败原因提到封面控件', has([r.error], '封面'), r.error)

  let aborted = ''
  try {
    await fillEditor(mockWindow(), spec, { title: '标题', content: '正文', coverPath: png }, {
      stepTimeoutMs: 1500,
    })
    aborted = 'NO_ERROR'
  } catch (e) {
    aborted = e.message
  }
  ok('必填平台封面失败 → 自动发布中止', has([aborted], '封面'), aborted)

  const soft = await fillEditor(mockWindow(), spec, { title: '标题', content: '正文', coverPath: png }, {
    stepTimeoutMs: 1500,
    softCover: true,
  })
  ok('人工通道 softCover → 不中止', !!soft)

  console.log('\n文章状态回写（markPublished）')
  const a1 = articleService.create({ title: '状态回写测试', content: '正文' })
  ok('新文章默认草稿', a1.status === 'draft')
  ok('首次分发成功 → 提升为已发布', articleService.markPublished(a1.id) === true)
  ok('文章状态已变 published', articleService.get(a1.id).status === 'published')
  ok('重复调用不再变更（幂等）', articleService.markPublished(a1.id) === false)
  const a2 = articleService.create({ title: '已归档文章', content: '正文', status: 'archived' })
  ok('已归档文章不被提升', articleService.markPublished(a2.id) === false)
  ok('已归档状态保持 archived', articleService.get(a2.id).status === 'archived')
  const updatedBefore = articleService.get(a1.id).updatedAt
  articleService.markPublished(a1.id)
  ok('回写不改 updatedAt（不打乱排序）', articleService.get(a1.id).updatedAt === updatedBefore)

  console.log(`\n===== 结果：${pass} 通过 / ${fail} 失败 =====`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
