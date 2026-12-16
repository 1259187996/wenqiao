/**
 * 验证登录态判定不会被「登录页的 next 参数」骗过。
 *
 * 背景（真实事故）：账号页点「校验」显示已登录，但点「执行」却卡在登录页。
 * 根因：知乎登录页 https://www.zhihu.com/signin?next=http%3A%2F%2Fzhuanlan.zhihu.com%2Fwrite
 *      的 next 参数里带着创作页域名 zhuanlan.zhihu.com，
 *      而 checkLogin 用 url.includes('zhuanlan.zhihu.com') 判定 → 假阳性「已登录」。
 *
 * 修复两道保险：URL 片段匹配前先去掉 query；loginHint（登录页特征）优先级最高。
 */
const path = require('node:path')
const { checkLogin } = require(path.join(__dirname, '..', 'dist', 'main', 'platform', 'executor.js'))
const { SPECS } = require(path.join(__dirname, '..', 'dist', 'main', 'platform', 'specs.js'))

function mockWindow(url, domMatcher = () => false) {
  const frame = {
    url,
    frames: [],
    executeJavaScript: async (code) => domMatcher(code),
  }
  return { webContents: { mainFrame: frame, getURL: () => url } }
}

async function main() {
  console.log('登录态判定验证（知乎 + 抖音）')
  const zhihuSpec = SPECS.zhihu
  const douyinSpec = SPECS.douyin
  const cases = [
    {
      spec: zhihuSpec,
      label: '知乎登录页（next 参数含创作页域名）—— 事故场景',
      url: 'https://www.zhihu.com/signin?next=http%3A%2F%2Fzhuanlan.zhihu.com%2Fwrite',
      expect: false,
    },
    {
      spec: zhihuSpec,
      label: '知乎登录页（无参数）',
      url: 'https://www.zhihu.com/signin',
      expect: false,
    },
    {
      spec: zhihuSpec,
      label: '知乎创作页（已登录）',
      url: 'https://zhuanlan.zhihu.com/write',
      expect: true,
    },
    {
      spec: zhihuSpec,
      label: '知乎创作者中心（已登录）',
      url: 'https://www.zhihu.com/creator',
      expect: true,
    },
    {
      spec: douyinSpec,
      label: '抖音未登录首页（出现验证码/扫码登录弹窗）—— 防 8 秒误关窗',
      url: 'https://creator.douyin.com/',
      domMatcher: (code) => code.includes('验证码登录') || code.includes('扫码登录'),
      expect: false,
    },
    {
      spec: douyinSpec,
      label: '抖音未登录首页（无登录态标记）',
      url: 'https://creator.douyin.com/',
      expect: false,
    },
    {
      spec: douyinSpec,
      label: '抖音创作者中心首页（已登录）',
      url: 'https://creator.douyin.com/creator-micro/home',
      expect: true,
    },
  ]

  let ok = true
  for (const c of cases) {
    const r = await checkLogin(mockWindow(c.url, c.domMatcher), c.spec)
    const pass = r.online === c.expect
    if (!pass) ok = false
    console.log(
      `  ${pass ? 'PASS' : 'FAIL'}  ${c.label}\n        url=${c.url}\n        → online=${r.online} reason=${r.reason ?? '-'}（期望 ${c.expect}）`,
    )
  }

  console.log(`\n===== ${ok ? '通过' : '失败'} =====`)
  process.exit(ok ? 0 : 1)
}

main()
