/**
 * 剪贴板写入 + HTML→纯文本的回归测试。
 *
 * 背景（2026-11-26 用户反馈「知乎经常发布失败，偶尔发出去排版也是乱的」）：
 * Electron 45 把剪贴板换成了 W3C 异步 API，同步的 `clipboard.writeHTML()` 已经不存在。
 * 旧代码 `cb.writeHTML?.(html)` 上的可选链把这次 API 变更**静默吞掉**了——HTML 从未
 * 进过剪贴板，粘进编辑器的其实是 `writeText(html.replace(/<[^>]+>/g,'\n'))` 的纯文本，
 * 而且连 await 都没有，于是粘到的常常是上一条残留内容。
 *
 * 本测试钉住三件事：
 *   ① 纯文本兜底不再每个标签换一行（段间不会多出空行）；
 *   ② 剪贴板写入必须回读校验，写不进去要返回 null（上层据此放弃粘贴，而不是粘脏内容）；
 *   ③ 没有 text/html 通道时退回纯文本，但同样要等到写完。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')

const source = path.resolve(__dirname, '../src/main/platform/clipboard-html.ts')
const compiled = stripTypeScriptTypes(fs.readFileSync(source, 'utf8'), { mode: 'strip' })
  .replace(/^import .*\r?\n/gm, '')
  .replace(/^export /gm, '')

/** 造一个假剪贴板：记录写入内容，readText 按需返回 Promise */
function makeClipboard({ html = true, fail = false, async = true } = {}) {
  const state = { text: '', html: '', writes: 0 }
  const cb = {
    async write(items) {
      if (fail || !html) throw new Error('no text/html support')
      state.writes += 1
      // 从 ClipboardItem 里取出 payload 存起来（真实实现会落到系统剪贴板）
      const item = items[0]
      state.html = await (await item.getType('text/html')).text()
      state.text = await (await item.getType('text/plain')).text()
    },
    async writeText(s) {
      if (fail) throw new Error('clipboard busy')
      state.writes += 1
      state.text = s
    },
    readText() {
      return async ? Promise.resolve(state.text) : state.text
    },
  }
  return { cb, state }
}

/** 假 ClipboardItem：与 Electron 45 一致，支持 getType(mime) → Blob */
class FakeClipboardItem {
  constructor(items) {
    this._items = items
    this.types = Object.keys(items)
  }
  async getType(type) {
    const v = this._items[type]
    if (!v) throw new Error(`no ${type}`)
    return v
  }
}

function load(cb) {
  const mod = { exports: {} }
  vm.runInNewContext(
    compiled + '\nmodule.exports = { htmlToPlainText, writeClipboardHtml, readClipboardText };',
    {
      module: mod,
      exports: mod.exports,
      clipboard: cb,
      ClipboardItem: FakeClipboardItem,
      Blob,
      console,
    },
    { filename: source },
  )
  return mod.exports
}

async function main() {
  const { cb } = makeClipboard()
  const { htmlToPlainText, writeClipboardHtml, readClipboardText } = load(cb)

  // ① 纯文本兜底：块级边界只换一行，段间不留空行
  assert.equal(
    htmlToPlainText('<p>第一段</p><p>第二段</p><p>第三段</p>'),
    '第一段\n第二段\n第三段',
    '每个 <p> 只应该产生一个换行（旧实现会变成两段之间两个空行）',
  )
  assert.equal(htmlToPlainText('<p>一段<br>换行</p>'), '一段\n换行')
  assert.equal(htmlToPlainText('<ul><li>甲</li><li>乙</li></ul>'), '甲\n乙')
  assert.equal(
    htmlToPlainText('<p><strong>品牌</strong>：示例账号</p>'),
    '品牌：示例账号',
    '行内标记不能留空行',
  )
  assert.equal(htmlToPlainText('<p>a&amp;b &lt;c&gt; &quot;d&quot;</p>'), 'a&b <c> "d"')
  assert.equal(htmlToPlainText(''), '')
  assert.equal(htmlToPlainText('<p>&nbsp;</p>'), '', '纯占位段落不该产生内容')

  // ② 带 text/html 的写入：回读校验通过，返回纯文本
  {
    const c = makeClipboard()
    const m = load(c.cb)
    const plain = '第一段\n第二段'
    const got = await m.writeClipboardHtml('<p>第一段</p><p>第二段</p>', plain)
    assert.equal(got, plain)
    assert.equal(c.state.writes, 1, '应该走 ClipboardItem 通道一次写成功')
    assert.equal(c.state.html, '<p>第一段</p><p>第二段</p>', 'HTML 必须真的写进剪贴板')
    assert.equal(await m.readClipboardText(), plain)
  }

  // ③ 平台不支持 text/html（今天的 Electron 就是这种退路）：退回纯文本，仍要返回内容
  {
    const c = makeClipboard({ html: false })
    const m = load(c.cb)
    const got = await m.writeClipboardHtml('<p>甲</p><p>乙</p>', '甲\n乙')
    assert.equal(got, '甲\n乙', '退回纯文本也必须写入成功并返回，不能当成失败')
    assert.equal(c.state.writes, 1)
  }

  // ④ 完全写不进去：必须返回 null，让上层放弃粘贴（否则会粘上一条残留内容）
  {
    const c = makeClipboard({ fail: true })
    const m = load(c.cb)
    assert.equal(await m.writeClipboardHtml('<p>甲</p>', '甲'), null)
    assert.equal(c.state.writes, 0)
  }

  // ⑤ readText 是同步实现时也不能炸（Electron 老版本 / 伪实现）
  {
    const c = makeClipboard({ async: false })
    const m = load(c.cb)
    assert.equal(await m.writeClipboardHtml('<p>甲</p>', '甲'), '甲')
    assert.equal(await m.readClipboardText(), '甲')
  }

  console.log('smoke-clipboard-html: ok')
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e)
  process.exitCode = 1
})
