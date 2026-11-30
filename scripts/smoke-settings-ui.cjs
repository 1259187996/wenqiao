const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '..')
const read = p => fs.readFileSync(path.join(root, p), 'utf8')

/**
 * 设置页只剩「本地服务状态」。
 *
 * 原来的断言围绕配对表单（配对码 / type="password"），那套已经随
 * 出站协议一起删掉：网页不再向客户端「配对」，它自己找到本地服务并带服务端签发的令牌。
 * 现在要守的是两件事——页面不再有配对输入，也不再有任何凭据落盘。
 */
async function main() {
  const app = read('src/renderer/src/App.tsx')
  const component = read('src/renderer/src/pages/Settings.tsx')
  const api = read('src/renderer/src/lib/api.ts')

  assert.match(app, /<Settings\s*\/>/)
  assert.match(app, /settings/)

  // 本地服务状态来自 /api/hub/health，页面上不再有命令通道
  assert.match(component, /\/api\/hub\/health/)
  assert.doesNotMatch(component, /pairingCode|配对码|type="password"/)

  // 配对通道在 api.ts 里也必须彻底消失，否则预览模式会打到已删除的路由
  assert.doesNotMatch(api, /publishing\/agent/)

  // 任何凭据都不许进浏览器存储
  assert.doesNotMatch(component, /localStorage|sessionStorage/)
  assert.doesNotMatch(api, /localStorage|sessionStorage/)

  console.log('PASS settings page shows local service state and keeps no pairing credential')
}

main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
