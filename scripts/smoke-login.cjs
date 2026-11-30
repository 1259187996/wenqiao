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

function mockWindow(url) {
  const frame = {
    url,
    frames: [],
    // 页面里没有任何已登录 DOM 特征，逼迫判定只能依赖 URL
    executeJavaScript: async () => false,
  }
  return { webContents: { mainFrame: frame, getURL: () => url } }
}

async function main() {
  console.log('登录态判定验证（知乎）')
  const spec = SPECS.zhihu
  const cases = [
    {
      label: '登录页（next 参数含创作页域名）—— 事故场景',
      url: 'https://www.zhihu.com/signin?next=http%3A%2F%2Fzhuanlan.zhihu.com%2Fwrite',
      expect: false,
    },
    {
      label: '登录页（无参数）',
      url: 'https://www.zhihu.com/signin',
      expect: false,
    },
    {
      label: '创作页（已登录）',
      url: 'https://zhuanlan.zhihu.com/write',
      expect: true,
    },
    {
      label: '创作者中心（已登录）',
      url: 'https://www.zhihu.com/creator',
      expect: true,
    },
  ]

  let ok = true
  for (const c of cases) {
    const r = await checkLogin(mockWindow(c.url), spec)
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
