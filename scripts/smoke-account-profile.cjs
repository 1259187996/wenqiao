const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const vm = require('node:vm')
const Database = require('better-sqlite3')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-profile-'))
process.env.MUYU_DATA_DIR = dir
const { closeDb } = require('../dist/main/db')
const { accountService } = require('../dist/main/services/account-service')
const { sessionManager } = require('../dist/main/platform/session-manager')
const readAccountProfile = async (...args) => require('../dist/main/platform/profile').readAccountProfile(...args)
const { SPECS } = require('../dist/main/platform/specs')

const node = (text, src, bg = '') => ({
    textContent: text,
    currentSrc: src,
    style: { backgroundImage: bg },
    getAttribute: (key) => key === 'src' ? src : key === 'alt' ? '' : null,
    getBoundingClientRect: () => ({ width: 40, height: 40 }),
  })

function windowFixture(profile, url = SPECS.zhihu.editorUrl) {
  let destroyed = false
  let reads = 0
  const win = {
    closeCount: 0,
    isDestroyed: () => destroyed,
    close() { this.closeCount++; destroyed = true },
    loadURL: async () => {},
    webContents: {
      getURL: () => url, getTitle: () => 'creator', isLoading: () => false,
      mainFrame: { frames: [], executeJavaScript: async (code) => {
        const value = typeof profile === 'function' ? profile(++reads) : profile
        const document = { body: { innerText: value?.loginText || '' }, querySelector: (selector) => value?.nodes?.[selector]?.[0], querySelectorAll: (selector) => value?.nodes?.[selector] || [] }
        return JSON.parse(JSON.stringify(await vm.runInNewContext(code, {
          document, window: value?.window ?? {}, location: { href: url, hostname: new URL(url).hostname }, URL, AbortController, setTimeout, clearTimeout,
          fetch: async (resource, options) => {
            const expectedEndpoint = url.includes('zhihu.com') ? 'https://www.zhihu.com/api/v4/me?include=email%2Caccount_status%2Cis_bind_phone%2Cis_destroy_waiting' : url.includes('toutiao.com') ? '/mp/agw/creator_center/user_info?app_id=1231' : url.includes('douyin.com') ? '/web/api/media/user/info/' : '/api/user'
            assert.equal(resource, expectedEndpoint)
            assert.equal(options.credentials, url.includes('zhihu.com') ? 'include' : 'same-origin')
            return { ok: true, json: async () => value?.user ?? {} }
          },
          getComputedStyle: (el) => ({ display: 'block', visibility: 'visible', backgroundImage: el.style.backgroundImage }),
        })))
      } },
    },
  }
  return win
}

async function main() {
  const legacy = new Database(path.join(dir, 'muyu-dispatch.db'))
  legacy.exec(`CREATE TABLE accounts (id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, nickname TEXT, partition TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'offline', last_checked_at INTEGER, note TEXT, tags TEXT, created_at INTEGER NOT NULL); INSERT INTO accounts VALUES (7,'zhihu','old','persist:acct_7','online',123,NULL,NULL,456)`)
  legacy.close()
  assert.equal(accountService.get(7).avatarUrl, null)
  assert.equal(accountService.get(7).partition, 'persist:acct_7')
  const full = { nickname: '真实昵称', avatarUrl: 'https://pic.example.com/avatar.jpg' }
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: {
    '.AppHeader-profile .Avatar': [node('', full.avatarUrl)],
    '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)],
  } }), SPECS.zhihu), full)
  assert.equal(await readAccountProfile(windowFixture({ nodes: {
    '.AppHeader-profile .Avatar': [node('', full.avatarUrl)],
    '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)],
  } }, 'https://www.zhihu.com/signin?next=/creator'), SPECS.zhihu), null, 'logout guard precedes stale profile DOM')
  const subframeLoading = windowFixture({ nodes: {
    '.AppHeader-profile .Avatar': [node('', full.avatarUrl)],
    '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)],
  } })
  subframeLoading.webContents.isLoading = () => true
  subframeLoading.webContents.isLoadingMainFrame = () => false
  assert.deepEqual(await readAccountProfile(subframeLoading, SPECS.zhihu), full, 'subframe loading does not block a ready main-frame identity')
  subframeLoading.webContents.isLoadingMainFrame = () => true
  assert.equal(await readAccountProfile(subframeLoading, SPECS.zhihu), null, 'main-frame navigation still blocks identity extraction')
  const altAvatar = node('', full.avatarUrl)
  altAvatar.getAttribute = (key) => key === 'alt' ? '点击打开示例账号的主页' : key === 'src' ? full.avatarUrl : null
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: {
    '.AppHeader-profile img.Avatar[alt]': [altAvatar],
    '.AppHeader-profile .Avatar': [altAvatar],
  } }), SPECS.zhihu), { nickname: '示例账号', avatarUrl: full.avatarUrl }, 'Zhihu avatar alt is a UI instruction around the nickname')
  assert.equal(await readAccountProfile(windowFixture({ nodes: {
    '.AppHeader-profile .Avatar': [node('', full.avatarUrl)],
    '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)],
  } }, 'https://example.com/creator'), SPECS.zhihu), null, 'untrusted host is rejected')
  assert.equal(await readAccountProfile(windowFixture({ nodes: {
    'img': [node('', full.avatarUrl)], '.name': [node('Feed author')],
  } }), SPECS.zhihu), null, 'feed images and unscoped names never form an account identity')
  assert.equal(await readAccountProfile(windowFixture({ nodes: {
    '.user-info-wrap .user-name': [node('示例账号')],
    '.user-info-wrap img.user-pic': [node('', 'https://img.sohu.com/avatar.png')],
  } }, SPECS.sohu.editorUrl), SPECS.sohu).then((p) => p?.nickname), '示例账号', 'Sohu uses the verified account header')
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: {
    '.user-info': [node('示例账号退出登录')],
    '.user-info .name-box': [node('示例账号')],
    '.user-info img.user_avatar': [node('', 'https://sns-avatar.xhs.com/avatar.jpg')],
  } }, SPECS.xiaohongshu.editorUrl), SPECS.xiaohongshu), { nickname: '示例账号', avatarUrl: 'https://sns-avatar.xhs.com/avatar.jpg' })
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: {
    '#header-avatar [class^="name-"]': [node('示例账号')],
    '#header-avatar [class^="avatar-"]': [node('', '', 'url("https://p3.douyinpic.com/avatar.jpg")')],
  } }, SPECS.douyin.editorUrl), SPECS.douyin), { nickname: '示例账号', avatarUrl: 'https://p3.douyinpic.com/avatar.jpg' })
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: {
    '.mp-header-user [class*="-name"]': [node('中国制造2030')],
    '.mp-header-user img[class*="portrait"]': [node('', 'https://pic.rmb.bdstatic.com/avatar.jpg')],
  } }, 'https://baijiahao.baidu.com/builder/rc/home'), SPECS.baijiahao), { nickname: '中国制造2030', avatarUrl: 'https://pic.rmb.bdstatic.com/avatar.jpg' })
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: {
    '.appmsg_account_name': [node('示例账号')],
    '.appmsg_account_img': [node('', 'https://wx.qlogo.cn/avatar/64')],
  } }, SPECS.gongzhonghao.editorUrl), SPECS.gongzhonghao), { nickname: '示例账号', avatarUrl: 'https://wx.qlogo.cn/avatar/64' })
  /**
   * 2026-11-27 真机：公众号扫码成功后页面停在首页 /cgi-bin/home，昵称在
   * `span.acount_box-nickname`（站方自己的拼写，少个 c）；老的那三个选择器在首页
   * 一个都不存在。昵称读不到，readAccountProfile 就整对返回 null，头像被一起丢掉，
   * 新扫的账号只能等下次巡检——中途掉线就永远只有一个首字母占位头像。
   */
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: {
    '.acount_box-nickname': [node('皮小裤')],
    'img.weui-desktop-account__thumb': [node('', 'https://wx.qlogo.cn/mmopen/abc/64')],
  } }, 'https://mp.weixin.qq.com/cgi-bin/home?t=home/index&lang=zh_CN&token=1870435074'), SPECS.gongzhonghao), { nickname: '皮小裤', avatarUrl: 'https://wx.qlogo.cn/mmopen/abc/64' }, 'WeChat MP home page supplies both nickname and avatar')
  assert.equal(await readAccountProfile(windowFixture({ nodes: {
    '#csdn-toolbar-profile-new .csdn-profile-nickName': [node('--')],
    '#csdn-toolbar-profile-new .csdn-profile-avatar img': [node('', 'https://profile-avatar.csdnimg.cn/avatar.jpg')],
    '.hasAvatar img': [node('', 'https://profile-avatar.csdnimg.cn/avatar.jpg')],
  } }, SPECS.csdn.editorUrl), SPECS.csdn), null, 'placeholder name is not an identity')
  assert.deepEqual(await readAccountProfile(windowFixture({ user: { displayName: 'yangyuyu', avatarName: '//pic.cnblogs.com/avatar/simple_avatar.gif' } }, SPECS.cnblogs.editorUrl), SPECS.cnblogs), { nickname: 'yangyuyu', avatarUrl: 'https://pic.cnblogs.com/avatar/simple_avatar.gif' }, 'CNBlogs uses observed same-origin user response including official default avatar')
  assert.equal(await readAccountProfile(windowFixture({ user: { displayName: 'yangyuyu', avatarName: 'https://evil.example/avatar.jpg' } }, SPECS.cnblogs.editorUrl), SPECS.cnblogs), null, 'CNBlogs avatar must come from official identity CDN')
  assert.equal(await readAccountProfile(windowFixture({ user: { displayName: 123, avatarName: '//pic.cnblogs.com/avatar.jpg' } }, SPECS.cnblogs.editorUrl), SPECS.cnblogs), null, 'malformed identity fields are rejected')
  assert.equal(await readAccountProfile(windowFixture({ nodes: {
    '.user-info': [node('示例账号退出登录')], '.user-info img.user_avatar': [node('', 'https://sns-avatar.xhs.com/avatar.jpg')],
  } }, SPECS.xiaohongshu.editorUrl), SPECS.xiaohongshu), null, 'XHS wrapper including hidden logout is never accepted as nickname')
  const douyinUser = { status_code: 0, user: { nickname: '示例账号', avatar_larger: { url_list: ['https://p11.douyinpic.com/aweme/avatar.jpeg?x=1'] } } }
  assert.deepEqual(await readAccountProfile(windowFixture({ user: douyinUser }, SPECS.douyin.editorUrl), SPECS.douyin), { nickname: '示例账号', avatarUrl: douyinUser.user.avatar_larger.url_list[0] }, 'Douyin media user info supplies identity absent from header')
  assert.equal(await readAccountProfile(windowFixture({ user: { ...douyinUser, status_code: 1 } }, SPECS.douyin.editorUrl), SPECS.douyin), null, 'Douyin nonzero status rejects stale data')
  assert.equal(await readAccountProfile(windowFixture({ user: { status_code: 0, user: { nickname: 'Fake', avatar_larger: { url_list: ['https://evil.example/avatar.jpg'] } } } }, SPECS.douyin.editorUrl), SPECS.douyin), null, 'Douyin identity requires official avatar CDN')
  const endpointCases = [
    [SPECS.zhihu, { name: '示例账号', avatar_url: 'https://pic1.zhimg.com/account.jpg' }],
    [SPECS.toutiaohao, { code: 0, name: '茹木得易科技', avatar_url: 'https://sf1-cdn-tos.toutiaostatic.com/account.jpg' }],
  ]
  for (const [spec, user] of endpointCases) {
    assert.deepEqual(await readAccountProfile(windowFixture({ user }, spec.editorUrl), spec), { nickname: user.name, avatarUrl: user.avatar_url }, `${spec.key} observed identity endpoint supplies a complete pair`)
    assert.equal(await readAccountProfile(windowFixture({ user: { ...user, avatar_url: 'https://evil.example/avatar.jpg' } }, spec.editorUrl), spec), null, 'identity endpoint avatar must use official CDN')
  }
  assert.equal(await readAccountProfile(windowFixture({ user: { code: 1, name: 'stale', avatar_url: 'https://sf1-cdn-tos.toutiaostatic.com/a.jpg' } }, SPECS.toutiaohao.editorUrl), SPECS.toutiaohao), null, 'Toutiao nonzero response code cannot authenticate a stale identity')
  const bjhUser = { name: '示例账号', avatar: '//pic.rmb.bdstatic.com/bjh/portrait/account.jpeg' }
  const bjhAuthor = { __reactFiberTest: { return: { memoizedProps: { user: bjhUser } } } }
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: { '.mp-header-user [class*="-author"]': [bjhAuthor] } }, SPECS.baijiahao.editorUrl), SPECS.baijiahao), { nickname: bjhUser.name, avatarUrl: 'https:' + bjhUser.avatar }, 'Baijiahao current header React props supply hidden dropdown identity')
  const csdnUser = { nickName: '世间哪有真情在丶', avatar: 'https://profile-avatar.csdnimg.cn/example.jpg!1' }
  const csdnState = { __vue_app__: { config: { globalProperties: { $pinia: { state: { value: { user: { userInfo: csdnUser } } } } } } } }
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: { '#appMain': [csdnState] } }, SPECS.csdn.editorUrl), SPECS.csdn), { nickname: csdnUser.nickName, avatarUrl: csdnUser.avatar }, 'CSDN current account Pinia state supplies identity when toolbar is a placeholder')
  const finder = { nickname: '示例账号', headImgUrl: 'https://wx.qlogo.cn/finderhead/example/0' }
  const channelState = { _store: { userStore: { finder, isExpired: false } } }
  assert.deepEqual(await readAccountProfile(windowFixture({ window: channelState }, SPECS.weixin_channels.editorUrl), SPECS.weixin_channels), { nickname: finder.nickname, avatarUrl: finder.headImgUrl }, 'Channels uses current finder identity instead of admin user nickname')
  assert.equal(await readAccountProfile(windowFixture({ window: { _store: { userStore: { finder, isExpired: true } } } }, SPECS.weixin_channels.editorUrl), SPECS.weixin_channels), null, 'expired channel state never supplies stale identity')
  assert.equal(await readAccountProfile(windowFixture({ window: { _store: { userStore: { finder: { nickname: 'Fake', headImgUrl: 'javascript:alert(1)' } } } } }, SPECS.weixin_channels.editorUrl), SPECS.weixin_channels), null, 'state avatars use validated HTTP official hosts')
  assert.equal(await readAccountProfile(windowFixture({ nodes: { '.AppHeader-profile .AppHeader-profileEntry': [node('登录')] } }), SPECS.zhihu), null)
  assert.equal(await readAccountProfile(windowFixture({ nodes: { '.AppHeader-profile .Avatar': [node('', 'javascript:alert(1)')] } }), SPECS.zhihu), null)
  // 行为变更（2026-11-20）：昵称读到就认，不再要求头像同时就绪。
  // 头像普遍懒加载，抖音/公众号经常「昵称有了、头像还没来」，旧规则把整个结果丢弃，
  // 账号名就只能落到备注上。头像留空由调用方 profilePatch 过滤，不会覆盖已有头像。
  const nicknameOnly = await readAccountProfile(windowFixture({ nodes: { '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)] } }), SPECS.zhihu)
  assert.equal(nicknameOnly && nicknameOnly.nickname, full.nickname, 'nickname alone is a usable identity')
  assert.equal(nicknameOnly && nicknameOnly.avatarUrl, '', 'missing avatar stays empty instead of inventing one')
  const unknownUrl = 'https://www.zhihu.com/settings/profile'
  assert.deepEqual(await readAccountProfile(windowFixture({ nodes: {
    '.AppHeader-profile .Avatar': [node('', full.avatarUrl)],
    '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)],
  } }, unknownUrl), SPECS.zhihu), full)
  const guardedSpec = { ...SPECS.zhihu, selectors: { ...SPECS.zhihu.selectors, loginHint: ['text:扫码登录'] } }
  assert.equal(await readAccountProfile(windowFixture({ loginText: '扫码登录', nodes: {
    '.AppHeader-profile .Avatar': [node('', full.avatarUrl)],
    '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)],
  } }), guardedSpec), null, 'visible login text overrides header')
  sessionManager.flushCookies = async () => {}
  sessionManager.cookieCount = async () => 1
  let current
  sessionManager.openLogin = () => current
  sessionManager.ensureWorker = () => current
  sessionManager.closeLogin = (_id, expected) => { if (expected === current && !current.isDestroyed()) current.close() }
  sessionManager.destroy = () => { current?.close() }
  const create = () => accountService.create('zhihu')
  let acc = create()
  current = windowFixture((read) => read === 1 ? null : { nodes: {
    '.AppHeader-profile .Avatar': [node('', full.avatarUrl)],
    '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)],
  } }, unknownUrl)
  current.webContents.isLoading = () => true
  current.webContents.isLoadingMainFrame = () => false
  const first = accountService.waitForLogin(acc.id, 5000)
  const second = accountService.waitForLogin(acc.id, 5000)
  const result = await first
  assert.equal((await second).ok, true)
  assert.equal(result.account.nickname, full.nickname)
  assert.equal(accountService.get(acc.id).avatarUrl, full.avatarUrl)
  assert.equal(current.closeCount, 1, 'concurrent waits close exactly once after asynchronous profile appears')
  closeDb()
  assert.equal(accountService.get(acc.id).avatarUrl, full.avatarUrl)
  acc = create()
  accountService.update(acc.id, { nickname: full.nickname, avatarUrl: full.avatarUrl })
  current = windowFixture({ nodes: { '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)] } })
  const partial = await accountService.waitForLogin(acc.id, 20)
  assert.equal(partial.ok, true, 'checkLogin online fallback remains')
  // 行为变更（2026-11-20）：登录一旦确认，登录窗就必须关掉，哪怕昵称/头像还没读到。
  // 旧断言要求「资料不全就保持窗口打开」，实际表现是用户扫完码、窗口永远挂着不关。
  // 资料缺失留给下一次巡检补齐，登录态本身不受影响。
  assert.equal(current.closeCount, 1, 'confirmed login closes the window even without a full profile')
  acc = create()
  current = windowFixture(null)
  const missing = await accountService.waitForLogin(acc.id, 20)
  assert.equal(missing.ok, true)
  assert.equal(accountService.get(acc.id).nickname, null)
  assert.equal(current.closeCount, 1, 'confirmed login closes the window when no profile is readable')
  current = windowFixture({ nodes: {
    '.AppHeader-profile .Avatar': [node('', full.avatarUrl)],
    '.AppHeader-profile .AppHeader-profileEntry': [node(full.nickname)],
  } })
  const refreshed = await accountService.checkStatus(acc.id)
  assert.equal(refreshed.account.avatarUrl, full.avatarUrl)
  assert.equal(current.closeCount, 0, 'background checks do not close arbitrary windows')
  acc = create()
  current = windowFixture(null)
  const pending = accountService.waitForLogin(acc.id, 5000)
  accountService.remove(acc.id)
  assert.equal((await pending).ok, false)
  assert.equal(accountService.get(acc.id), undefined)
  acc = create()
  current = windowFixture(null)
  const closed = accountService.waitForLogin(acc.id, 5000)
  current.close()
  assert.equal((await closed).ok, false)
  console.log('PASS migration, actual account-header selectors, avatar backgrounds, logout validation, async completion, concurrent waits, partial/stale profiles, refresh, removal and manual closure')
}
main().catch((error) => { console.error(error); process.exitCode = 1 }).finally(() => {
  closeDb()
  assert.ok(dir.startsWith(path.join(os.tmpdir(), 'muyu-profile-')))
  fs.rmSync(dir, { recursive: true, force: true })
})
