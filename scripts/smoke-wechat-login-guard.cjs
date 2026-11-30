/* 离线用例：锁住「只拦微信登录页的本机探测」这个判据，不启动 Electron。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')

const root = path.resolve(__dirname, '..')

function load(relative) {
  const file = path.resolve(root, relative)
  const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'transform' })
  const names = [...source.matchAll(/export\s+(?:async\s+)?(?:function|class|const)\s+(\w+)/g)].map((m) => m[1])
  const code = source.replace(/export\s+(?=async function|function|class|const)/g, '') + `\nmodule.exports={${names.join(',')}};`
  const mod = { exports: {} }
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require, console, process, URL, WeakSet }, { filename: file })
  return mod.exports
}

const guard = load('src/main/platform/wechat-login-guard.ts')

// 真实要拦的：微信登录页探测本机客户端的 6 个端口。
for (const port of [13013, 13014, 13015, 14013, 14014, 14015]) {
  assert.equal(
    guard.isWechatLocalClientProbe(`https://localhost.weixin.qq.com:${port}/api/check-login`),
    true,
    `应拦下 localhost.weixin.qq.com:${port}`,
  )
}

// 本机地址上的同路径也要拦（有些版本直接用 127.0.0.1）。
assert.equal(guard.isWechatLocalClientProbe('http://127.0.0.1:14013/api/check-login'), true)
assert.equal(guard.isWechatLocalClientProbe('http://localhost:13013/api/check-login'), true)

// 不能误伤：登录页本身、扫码轮询、其它本机服务、本站接口。
const mustPass = [
  'https://mp.weixin.qq.com/',
  'https://mp.weixin.qq.com/cgi-bin/scanloginqrcode?action=getqrcode&random=123',
  'https://mp.weixin.qq.com/cgi-bin/scanloginqrcode?action=ask&fingerprint=abc',
  'https://open.weixin.qq.com/connect/qrconnect?appid=wx16f47d3640058686',
  'https://lp.open.weixin.qq.com/connect/l/qrconnect?uuid=091rOXH91ILl100D',
  'https://res.wx.qq.com/connect/zh_CN/htmledition/js/wxLogin.js',
  'http://127.0.0.1:17890/hub/events',
  'http://localhost:1515/api/health',
  'https://ai.rumudeyi.com/api/platform-accounts',
  'not-a-url',
]
for (const url of mustPass) {
  assert.equal(guard.isWechatLocalClientProbe(url), false, `不该拦 ${url}`)
}

// 装到会话上：命中才 cancel，且同一个 session 只装一次。
const calls = []
const ses = {
  webRequest: {
    handlers: [],
    onBeforeRequest(handler) {
      if (handler) this.handlers.push(handler)
      calls.push('register')
    },
  },
}
const logs = []
const detach = guard.blockWechatLocalClientProbe(ses, (m) => logs.push(m))
guard.blockWechatLocalClientProbe(ses, (m) => logs.push(m))
assert.equal(ses.webRequest.handlers.length, 1, '同一个 session 只应装一次拦截')

const decide = (url) => {
  let response = null
  ses.webRequest.handlers[0]({ url }, (r) => {
    response = r
  })
  return response
}
assert.equal(decide('https://localhost.weixin.qq.com:14013/api/check-login').cancel, true)
assert.equal(decide('https://mp.weixin.qq.com/').cancel, undefined)
assert.equal(logs.length, 1, '只提示一次')
assert.match(logs[0], /二维码/)
assert.equal(typeof detach, 'function')

console.log('PASS wechat login guard blocks only the local client probe and leaves the login page alone')
