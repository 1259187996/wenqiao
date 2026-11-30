const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-refresh-'))
process.env.MUYU_DATA_DIR = dir
const profileModule = require('../dist/main/platform/profile')
const executor = require('../dist/main/platform/executor')
const { sessionManager } = require('../dist/main/platform/session-manager')
const { accountService } = require('../dist/main/services/account-service')
const { closeDb } = require('../dist/main/db')
const full = { nickname: '异步加载的账号', avatarUrl: 'https://example.com/real-avatar.jpg' }
let reads = 0
let currentUrl = 'https://zhuanlan.zhihu.com/write'
const win = { isDestroyed: () => false, loadURL: async (url) => { currentUrl = url }, webContents: { getURL: () => currentUrl, getTitle: () => currentUrl.includes('/signin') ? '登录页' : '创作页', isLoading: () => false } }
sessionManager.ensureWorker = () => win
sessionManager.cookieCount = async () => 1
executor.resolveEditorUrl = async () => currentUrl
executor.checkLogin = async () => currentUrl.includes('/signin') ? { online: false, reason: 'login-page' } : { online: true }
profileModule.readAccountProfile = async () => ++reads === 1 ? null : full
async function main() {
  const account = accountService.create('zhihu')
  const result = await accountService.checkStatus(account.id)
  assert.equal(result.account.nickname, full.nickname, 'wait for asynchronous account header after loadURL resolves')
  assert.equal(result.account.avatarUrl, full.avatarUrl)
  assert.ok(reads >= 2)
  reads = 0
  profileModule.readAccountProfile = async () => { reads++; currentUrl = 'https://www.zhihu.com/signin'; return null }
  const redirected = await accountService.checkStatus(account.id)
  assert.equal(reads, 1, 'do not continue profile retries after redirect')
  assert.equal(redirected.account.nickname, full.nickname, 'missing fresh profile preserves saved identity')
  const fallbackAccount = accountService.create('baijiahao')
  executor.resolveEditorUrl = async () => 'https://baijiahao.baidu.com/builder/rc/edit'
  profileModule.readAccountProfile = async () => currentUrl === 'https://baijiahao.baidu.com/builder/rc/home' ? full : null
  const fallback = await accountService.checkStatus(fallbackAccount.id)
  assert.equal(fallback.account.nickname, full.nickname, 'use authenticated creator home when editor omits identity')
  assert.equal(fallback.account.avatarUrl, full.avatarUrl)
  currentUrl = 'https://baijiahao.baidu.com/builder/rc/edit'
  const loginAccount = accountService.create('baijiahao')
  sessionManager.openLogin = () => win
  sessionManager.flushCookies = async () => {}
  let closed = false
  sessionManager.closeLogin = (_id, expected) => { assert.equal(expected, win); closed = true }
  const login = await accountService.waitForLogin(loginAccount.id, 1800)
  assert.equal(login.account.nickname, full.nickname, 'login monitor also reads creator-home identity')
  assert.equal(closed, true, 'complete fresh creator-home identity closes matching login browser')
  const redirectedAccount = accountService.create('baijiahao')
  accountService.update(redirectedAccount.id, full)
  const loginUrl = 'https://baijiahao.baidu.com/signin'
  const stale = { nickname: '过期资料', avatarUrl: 'https://example.com/stale-avatar.jpg' }
  const originalLoadURL = win.loadURL
  win.loadURL = async (url) => { currentUrl = url.endsWith('/home') ? loginUrl : url }
  profileModule.readAccountProfile = async () => currentUrl === loginUrl ? stale : null
  executor.pageSnippet = async () => '请登录'
  executor.dumpScene = async () => ({ url: currentUrl, buttons: [] })
  const fallbackRedirected = await accountService.checkStatus(redirectedAccount.id)
  assert.equal(fallbackRedirected.ok, false, 'fallback login redirect overrides the earlier editor online state')
  assert.equal(fallbackRedirected.status, 'offline')
  assert.equal(fallbackRedirected.account.status, 'offline')
  assert.equal(fallbackRedirected.url, loginUrl, 'return actual fallback destination')
  assert.equal(fallbackRedirected.title, '登录页', 'return actual fallback page title')
  assert.equal(fallbackRedirected.account.nickname, full.nickname, 'login redirect must not save stale profile')
  assert.equal(fallbackRedirected.account.avatarUrl, full.avatarUrl)
  win.loadURL = originalLoadURL
  console.log('PASS async hydration, redirect cancellation, identity preservation, creator-home refresh/login fallback and fallback login rejection')
}
main().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => {
  closeDb()
  assert.ok(dir.startsWith(path.join(os.tmpdir(), 'muyu-refresh-')))
  fs.rmSync(dir, { recursive: true, force: true })
})
