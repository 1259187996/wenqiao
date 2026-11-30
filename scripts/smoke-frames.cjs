/**
 * 验证 executor 的 frame 收集逻辑：主 frame 必须参与 selector 查找。
 *
 * 背景：webContents.mainFrame.frames 只返回子 frame。若候选列表不含主 frame，
 * 知乎这类无 iframe 的站点会一次都不查找，干等到超时报「标题输入框未出现」。
 *
 * 这里用 mock 窗口模拟「无 iframe 的普通页面」：修复前会超时，修复后应立即命中。
 *
 * 只跑 fillEditor（不跑 publish）：本用例只关心「主 frame 有没有被查」，
 * 跑完整发布会引入点击/等待/判定等无关耗时，容易把阈值撑破。
 */
const path = require('node:path')
const { fillEditor } = require(path.join(__dirname, '..', 'dist', 'main', 'platform', 'executor.js'))

function mockWindow({ withIframe }) {
  let calls = 0
  const mk = (url, children = []) => ({
    url,
    frames: children,
    executeJavaScript: async () => {
      calls++
      return true // 模拟 selector 命中
    },
  })
  // 用中性域名：真实知乎 URL 会被「草稿态兜底规则」识别，干扰本用例
  const main = mk('https://example.com/write', withIframe ? [mk('https://x/frame')] : [])
  return {
    win: { webContents: { mainFrame: main, getURL: () => main.url, sendInputEvent: () => {}, focus: () => {} } },
    stats: () => calls,
  }
}

async function run(label, withIframe) {
  const { win, stats } = mockWindow({ withIframe })
  const spec = {
    key: 'zhihu',
    name: '知乎',
    loginUrl: '',
    editorUrl: '',
    rules: { titleMax: 100, titleMin: 1, contentMin: 0, tagMax: 5, requireCover: false, needSummary: false },
    editorKind: 'contenteditable',
    selectors: {
      loggedIn: ['text:写文章'],
      qrcode: [],
      title: ['textarea[placeholder*="标题"]'],
      content: ['div[contenteditable="true"]'],
      publishButton: ['text:发布'],
      successHint: ['url:/p/'],
    },
  }
  const t0 = Date.now()
  try {
    await fillEditor(win, spec, { title: '标题', content: '正文', tags: [] }, { stepTimeoutMs: 3000 })
    const ms = Date.now() - t0
    // 命中即可，不需要等满 3 秒超时——那说明主 frame 根本没被查
    const ok = stats() > 0 && ms < 2500
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${label}：执行JS ${stats()} 次，耗时 ${ms}ms`)
    return ok
  } catch (e) {
    const ms = Date.now() - t0
    console.log(`  FAIL  ${label}：${e.message.slice(0, 120)}（耗时 ${ms}ms）`)
    return false
  }
}

async function main() {
  console.log('frame 收集逻辑验证')
  const a = await run('无 iframe 页面（知乎场景）', false)
  const b = await run('含 iframe 页面（公众号场景）', true)
  const ok = a && b
  console.log(`\n===== ${ok ? '通过' : '失败'} =====`)
  process.exit(ok ? 0 : 1)
}

main()
