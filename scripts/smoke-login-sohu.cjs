/**
 * 搜狐号扫码后停在首页时的登录态判定。
 *
 * 背景（真实事故 2026-11-20）：扫码完成、cookie 已落盘、curl 也能看到 20 个 cookie，
 * 但网页一直是「未登录」，内置浏览器也不关。
 *
 * 根因两条：
 *   1. 搜狐扫码完停在 https://mp.sohu.com/（首页），而 loggedIn 只有
 *      `url:mp.sohu.com/mpfe` 和各种「发布文章」文案——首页一条都不命中，
 *      于是被判定 offline，一直空转到 3 分钟超时。
 *   2. 即便判成 online，昵称/头像读不到时 monitorLogin 以前走 `continue` 空转，
 *      最后按超时记成 offline，且从不调用 closeLogin，登录窗留在屏幕上。
 *
 * 本测试锁住第 1 条：首页已登录必须判 online，登录页必须判 offline。
 */
const path = require('node:path')
const { checkLogin } = require(path.join(__dirname, '..', 'dist', 'main', 'platform', 'executor.js'))
const { SPECS } = require(path.join(__dirname, '..', 'dist', 'main', 'platform', 'specs.js'))

/**
 * 造一个假窗口。
 * @param url   当前地址
 * @param texts 页面上「可见」的文案片段，用来模拟 DOM 命中
 */
function mockWindow(url, texts) {
  const bodyText = texts.join('|')
  const frame = {
    url,
    frames: [],
    executeJavaScript: async (code) => {
      // checkLogin 走 __find 时把 selector 列表序列化进脚本。
      // 这里只处理 `text:` 形式：文案出现在模拟页面里就算命中。
      const m = code.match(/__find\((\[.*?\])\)/s)
      if (!m) return false
      let list = []
      try {
        list = JSON.parse(m[1])
      } catch {
        return false
      }
      return list.some((s) => {
        if (!s.startsWith('text:')) return false
        return bodyText.includes(s.slice(5))
      })
    },
  }
  return { webContents: { mainFrame: frame, getURL: () => url } }
}

const cases = [
  {
    label: '扫码完成停在首页（创作中心可见）—— 事故场景',
    url: 'https://mp.sohu.com/',
    texts: ['发布内容', '任务中心', '互动管理', '数据分析', '创作中心', '问题反馈'],
    expect: true,
  },
  {
    label: '扫码完成停在首页（只有发布内容）',
    url: 'https://mp.sohu.com/',
    texts: ['发布内容'],
    expect: true,
  },
  {
    label: '仍在登录页（手机号登录）',
    url: 'https://mp.sohu.com/static/login',
    texts: ['手机号登录', '扫码登录'],
    expect: false,
  },
  {
    label: '搜狐通行证登录页',
    url: 'https://passport.sohu.com/',
    texts: ['手机号登录'],
    expect: false,
  },
  {
    label: '未登录的首页（没有创作入口）',
    url: 'https://mp.sohu.com/',
    texts: ['精选', '我的订阅', '平台公告'],
    expect: false,
  },
  {
    label: '创作页（/mpfe 路径特征）',
    url: 'https://mp.sohu.com/mpfe/v4/contentManagement/news/addarticle',
    texts: [],
    expect: true,
  },
]

async function main() {
  const spec = SPECS.sohu
  let failed = 0
  console.log('搜狐号登录态判定（首页兜底）')
  for (const c of cases) {
    const result = await checkLogin(mockWindow(c.url, c.texts), spec)
    const ok = result.online === c.expect
    if (!ok) failed++
    console.log(`${ok ? '  PASS' : '  FAIL'}  ${c.label}`)
    console.log(`        url=${c.url}`)
    console.log(`        → online=${result.online} reason=${result.reason ?? '-'}（期望 ${c.expect}）`)
  }
  console.log(failed === 0 ? '\n===== 通过 =====' : `\n===== 失败 ${failed} 项 =====`)
  process.exit(failed === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
