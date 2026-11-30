/**
 * 验证发布流程不会被「只存草稿」蒙混过关。
 *
 * 背景（真实事故）：知乎任务报 success，但文章只进了草稿箱。根因有三层：
 *   1. successHint 里的 `url:/p/` 同时匹配草稿 URL `/p/<id>/edit` → 误判成功
 *   2. 知乎是**两段式发布**：点第 1 次「发布」只建草稿并跳到 /p/<id>/edit、
 *      原地展开「发布设置」面板；必须再点第 2 次才真正发表（publishClicks: 2）
 *   3. 知乎已发布文章的编辑视图 URL 同样带 /edit，光看 URL 会把「已发布」
 *      误判成「还在草稿」，得补一条 DOM 判据：编辑器消失了才算发出去
 *
 * 这里按**实测状态机**模拟知乎页面：
 *   editor(/write) --点发布--> prepared(/p/<id>/edit，编辑器还在) --点发布--> published(/p/<id>)
 *   editor --点发布--> prepared --点发布--> publishedEdit(/p/<id>/edit，但编辑器已消失)
 *   editor --点发布--> prepared --点发布--> prepared（失败：永远停在草稿）
 */
const path = require('node:path')
const { publish } = require(path.join(__dirname, '..', 'dist', 'main', 'platform', 'executor.js'))
const { SPECS } = require(path.join(__dirname, '..', 'dist', 'main', 'platform', 'specs.js'))

const WRITE = 'https://zhuanlan.zhihu.com/write'
const PUB = 'https://zhuanlan.zhihu.com/p/2098089134904627242'
const DRAFT = PUB + '/edit'

/** 各阶段页面上真实存在的元素（用 selector 字符串表示） */
const STAGE_ELEMENTS = {
  // 写文章页：标题框、正文编辑器、发布按钮
  editor: ['textarea[placeholder*="标题"]', 'div[contenteditable="true"]', 'text:发布'],
  // 第 1 次点发布后：跳到 /p/<id>/edit 并展开设置面板，编辑器**仍在**
  prepared: ['textarea[placeholder*="标题"]', 'div[contenteditable="true"]', 'text:发布'],
  // 第 2 次点发布后：跳到文章详情页，编辑器消失
  published: [],
  // 已发布，但 URL 仍停在 /p/<id>/edit（知乎的编辑视图）——最容易误判的一种
  publishedEdit: [],
}

/** mode: draft（点两次都不发）| publish（正常）| publishEdit（发了但 URL 带 /edit） */
function mockZhihu(mode) {
  let stage = 'editor'
  let url = WRITE
  const events = []

  const frame = {
    get url() {
      return url
    },
    frames: [],
    executeJavaScript: async (code) => {
      const sels = [...code.matchAll(/__find(?:In)?\((?:[^,()[\]]+,\s*)?(\[.*?\])\)/gs)]
        .map((m) => JSON.parse(m[1]))
        .flat()
      const click = code.includes('.click()')
      const present = STAGE_ELEMENTS[stage] || []

      if (click) {
        if (stage === 'editor') {
          stage = 'prepared'
          url = DRAFT
          events.push('点发布①→建草稿/展面板')
          return true
        }
        if (stage === 'prepared') {
          if (mode === 'draft') {
            events.push('点发布②→仍停在草稿')
            return true
          }
          if (mode === 'publishEdit') {
            stage = 'publishedEdit'
            events.push('点发布②→已发布(URL仍带/edit)')
            return true
          }
          stage = 'published'
          url = PUB
          events.push('点发布②→已发布')
          return true
        }
        return false
      }

      // __find 存在性判定
      return sels.some((s) => present.includes(s))
    },
  }

  return {
    win: { webContents: { mainFrame: frame, getURL: () => url } },
    events,
    stage: () => stage,
    url: () => url,
  }
}

function spec() {
  // 直接用线上配置跑，避免测试与真实 spec 脱节
  return JSON.parse(JSON.stringify(SPECS.zhihu))
}

async function scenarioDraft() {
  const sim = mockZhihu('draft')
  try {
    await publish(sim.win, spec(), { title: '标题够长', content: '正文', tags: [] }, {
      stepTimeoutMs: 2000,
      confirmTimeoutMs: 2000,
    })
    console.log('  FAIL  只存草稿场景：竟然返回成功（旧 bug 复现）')
    return false
  } catch (e) {
    const ok = /草稿/.test(e.message)
    console.log(`  ${ok ? 'PASS' : 'FAIL'}  只存草稿场景：${e.message.slice(0, 90)}`)
    return ok
  }
}

async function scenarioPublished() {
  const sim = mockZhihu('publish')
  try {
    const r = await publish(sim.win, spec(), { title: '标题够长', content: '正文', tags: [] }, {
      stepTimeoutMs: 3000,
      confirmTimeoutMs: 4000,
    })
    const ok = sim.stage() === 'published' && r.url === PUB && sim.events.length === 2
    console.log(
      `  ${ok ? 'PASS' : 'FAIL'}  真发布场景：stage=${sim.stage()} url=${r.url} 事件=[${sim.events.join(' → ')}]`,
    )
    return ok
  } catch (e) {
    console.log(`  FAIL  真发布场景：${e.message.slice(0, 120)}`)
    return false
  }
}

async function scenarioPublishedButEditUrl() {
  // 知乎已发布文章的编辑视图 URL 也是 /p/<id>/edit，最容易误判成草稿
  const sim = mockZhihu('publishEdit')
  try {
    const r = await publish(sim.win, spec(), { title: '标题够长', content: '正文', tags: [] }, {
      stepTimeoutMs: 3000,
      confirmTimeoutMs: 3000,
    })
    const ok = sim.stage() === 'publishedEdit' && !!r.url
    console.log(
      `  ${ok ? 'PASS' : 'FAIL'}  已发布但 URL 带 /edit：判成功 url=${r.url} 事件=[${sim.events.join(' → ')}]`,
    )
    return ok
  } catch (e) {
    console.log(`  FAIL  已发布但 URL 带 /edit：${e.message.slice(0, 120)}`)
    return false
  }
}

/**
 * 人机验证场景：点发布后被「百度安全验证」滑块拦住。
 *
 * 背景（2026-10-26 真机）：百家号点发布后弹出百度安全验证遮罩
 * （.passMod_dialog-mask），所有点击都打在遮罩上，
 * 旧逻辑会等满 15 秒再报「确认弹窗未出现」——把风控问题伪装成选择器问题。
 * 现在必须立刻中止并给出「人工完成验证后重试」的指令。
 */
function mockCaptchaWindow() {
  const url = WRITE
  const frame = {
    url,
    frames: [],
    executeJavaScript: async (code) => {
      if (code.includes('百度安全验证')) return '百度安全验证'
      const sels = [...code.matchAll(/__find(?:In)?\((?:[^,()[\]]+,\s*)?(\[.*?\])\)/gs)]
        .map((m) => JSON.parse(m[1]))
        .flat()
      if (code.includes('.click()')) return true
      const present = ['textarea[placeholder*="标题"]', 'div[contenteditable="true"]', 'text:发布']
      return sels.some((s) => present.includes(s))
    },
  }
  return { webContents: { mainFrame: frame, getURL: () => url, sendInputEvent: () => {}, focus: () => {} } }
}

async function scenarioCaptcha() {
  const t0 = Date.now()
  try {
    await publish(mockCaptchaWindow(), spec(), { title: '标题够长', content: '正文', tags: [] }, {
      stepTimeoutMs: 2000,
      confirmTimeoutMs: 20000,
    })
    console.log('  FAIL  人机验证场景：竟然没中止')
    return false
  } catch (e) {
    const ms = Date.now() - t0
    // 必须命中「人机验证」而不是「确认弹窗未出现」，且不能等满 confirmTimeout
    const ok = /人机验证|安全验证/.test(e.message) && ms < 8000
    console.log(
      `  ${ok ? 'PASS' : 'FAIL'}  人机验证场景：${ok ? '立刻中止' : '中止过慢/原因不对'} 耗时 ${ms}ms：${e.message.slice(0, 90)}`,
    )
    return ok
  }
}

async function main() {
  console.log('发布流程：草稿误判 + 人机验证终止')
  const a = await scenarioDraft()
  const b = await scenarioPublished()
  const c = await scenarioPublishedButEditUrl()
  const d = await scenarioCaptcha()
  const ok = a && b && c && d
  console.log(`\n===== ${ok ? '通过' : '失败'} =====`)
  process.exit(ok ? 0 : 1)
}

main()
