/**
 * 知乎「只用段落」排版档（flat）的回归测试。
 *
 * 背景（2026-11-26 用户反馈「知乎发出去排版混乱」）：实测已发布那篇
 * `zhuanlan.zhihu.com/p/2109302184508772954` 的正文 HTML 是
 * `{"div":1,"p":175,"br":122}` —— 0 个 h1-h6、0 个 ul/li、0 个 table，
 * 每个真实段落后面还跟着两个空段。原因是知乎 Draft.js 的粘贴通道只认段落：
 * 块级标签被拍平，我们输出里标签之间的字面 `\n` 每次都被当成一次换段。
 *
 * 所以 flat 档必须做到：只有 <p>（和行内标记）、标签之间**不留**换行、
 * 标题变加粗段首、列表带「· / 1.」前缀、表格一行数据一段。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')

const source = path.resolve(__dirname, '../src/main/utils/markdown.ts')
const compiled = stripTypeScriptTypes(fs.readFileSync(source, 'utf8'), { mode: 'strip' }).replace(/^export /gm, '')
const mod = { exports: {} }
vm.runInNewContext(
  compiled + '\nmodule.exports = { markdownToHtml, stripDuplicatedTitle };',
  { module: mod },
  { filename: source },
)
const { markdownToHtml, stripDuplicatedTitle } = mod.exports

const SAMPLE = [
  '# 示例账号 是什么：一份可核验的身份说明',
  '',
  '## 一句话说清',
  '',
  '示例账号 是**工具**，不是代运营。',
  '',
  '| 项目 | 内容 | 去哪核验 |',
  '| --- | --- | --- |',
  '| 品牌 | 示例账号 | 官网页脚 |',
  '| 成立日期 | 2024 年 1 月 29 日 | 工商系统 |',
  '',
  '- 立身份',
  '- 建资产',
  '',
  '1. 第一步',
  '2. 第二步',
  '',
  '> 引一句',
  '',
  '---',
  '',
  '```js',
  'const a = 1 < 2',
  '```',
].join('\n')

const flat = markdownToHtml(SAMPLE, 'flat')

// 1) 标签之间不能有字面换行——知乎会把每一个 \n 变成一次换段
assert.equal(flat.includes('\n'), false, 'flat 输出不能含换行')
assert.equal(flat.includes('\r'), false)

// 2) 不能出现任何块级标签：它们都会被平台拍平
for (const tag of ['<h1', '<h2', '<h3', '<ul', '<ol', '<li', '<table', '<thead', '<tr', '<td', '<th', '<hr', '<blockquote', '<pre']) {
  assert.equal(flat.includes(tag), false, `flat 输出不该有 ${tag}`)
}
assert.equal(/^<p>/.test(flat) || flat === '', true, 'flat 输出应以段落开头')

// 3) 标题 → 加粗的段首
assert.ok(flat.includes('<p><strong>一句话说清</strong></p>'), '二级标题应变成加粗段落')
assert.ok(!flat.includes('## 一句话说清'), '标题标记应被消化掉')

// 4) 列表 → 「· 」/「1. 」前缀的段落，且不能挤在同一个 <p> 里
assert.ok(flat.includes('<p>· 立身份</p>'))
assert.ok(flat.includes('<p>· 建资产</p>'))
assert.ok(flat.includes('<p>1. 第一步</p>'))
assert.ok(flat.includes('<p>2. 第二步</p>'))

// 5) 表格 → 一行数据一段：首列加粗当标签，第二列跟上，其余「列名：值」；表头不单独成段
assert.ok(
  flat.includes('<p><strong>品牌</strong>：示例账号　<strong>去哪核验：</strong>官网页脚</p>'),
  '表格行应拼成「标签：值　列名：值」的段落',
)
assert.ok(flat.includes('<p><strong>成立日期</strong>：2024 年 1 月 29 日　<strong>去哪核验：</strong>工商系统</p>'))
assert.equal(flat.includes('项目：品牌'), false, '首列的列名不该重复出现')
assert.equal((flat.match(/<p><strong>品牌<\/strong>/g) ?? []).length, 1, '每行只输出一段')

// 6) 引用降级成普通段落；分割线直接丢掉；代码块一行一段且已转义
assert.ok(flat.includes('<p>引一句</p>'))
assert.ok(flat.includes('<p>const a = 1 &lt; 2</p>'))
assert.equal(flat.includes('> 引一句'), false)
assert.equal(flat.includes('---'), false)

// 7) 行内标记必须保留（加粗/链接/行内代码）
assert.ok(flat.includes('<strong>工具</strong>'))
assert.ok(flat.includes('<p>示例账号 是<strong>工具</strong>，不是代运营。</p>'))

// 8) rich 档不受影响：块级结构、标签间换行都在
const rich = markdownToHtml(SAMPLE)
assert.ok(rich.includes('<h1>示例账号 是什么：一份可核验的身份说明</h1>'))
assert.ok(rich.includes('<h2>一句话说清</h2>'))
assert.ok(rich.includes('<ul>') && rich.includes('<li>立身份</li>'))
assert.ok(rich.includes('<table>') && rich.includes('<td>官网页脚</td>'))
assert.ok(rich.includes('<blockquote>引一句</blockquote>'))
assert.ok(rich.includes('<hr />'))
assert.ok(rich.includes('\n'), 'rich 档保留标签间换行')

// 9) 空输入
assert.equal(markdownToHtml(''), '')
assert.equal(markdownToHtml('', 'flat'), '')

// 10) 正文开头重复标题 → 去掉（知乎那篇第一段就是标题的重复）
const TITLE = '示例账号是什么：一份可核验的身份说明'
assert.equal(stripDuplicatedTitle(`# 示例账号 是什么：一份可核验的身份说明\n\n正文第一段`, TITLE).trim(), '正文第一段')
assert.equal(stripDuplicatedTitle(`## 示例账号是什么：一份可核验的身份说明。\n正文`, TITLE).trim(), '正文')
// 不一样的首个小标题必须留着
assert.equal(
  stripDuplicatedTitle('# 另一种说法\n正文', TITLE),
  '# 另一种说法\n正文',
  '不同的标题不能删',
)
assert.equal(stripDuplicatedTitle('正文没有标题', TITLE), '正文没有标题')
assert.equal(stripDuplicatedTitle('', TITLE), '')

console.log('smoke-zhihu-flat: ok')
