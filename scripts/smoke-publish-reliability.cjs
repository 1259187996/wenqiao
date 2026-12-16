/**
 * 回归测试：覆盖 2026-12-01 修复的三类核心问题
 *   1. 头条号假成功（publishedGoneHint 抢跑 / 退回编辑页 / 接口报错 / realClick 双重 stringify）
 *   2. 审核平台链接提取与持久化补链（30 字截断标题匹配 / 微信 http 升级 / 抖音图文长文链接 / backfillMissingUrls）
 *   3. 微信公众号半自动发布（默认进入 awaiting_manual 待扫码发表 + 扫码完成后自动识别并回填微信链接）
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const Module = require('node:module')

const ROOT = path.resolve(__dirname, '..')
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'wenqiao-pub-rel-'))
process.env.MUYU_DATA_DIR = TMP

// ── 1. 验证 realClick 无双重 JSON.stringify Bug ───────────────────────────
const execSrc = fs.readFileSync(path.join(ROOT, 'src/main/platform/executor.ts'), 'utf8')
assert.equal(
  execSrc.includes('__find(${JSON.stringify(list)})'),
  false,
  'realClick must not double-stringify selectors list',
)
console.log('PASS realClick 无双重 JSON.stringify Bug')

// ── 2. 头条号假成功回归（4 个场景） ──────────────────────────────────────
const { publish } = require(path.join(ROOT, 'dist/main/platform/executor.js'))
const { SPECS } = require(path.join(ROOT, 'dist/main/platform/specs.js'))
const { isArticleUrl } = require(path.join(ROOT, 'dist/main/platform/article-url.js'))
const { publicContentUrl } = require(path.join(ROOT, 'dist/shared/published-content-policy.js'))
const { normalizeWechatContentPage } = require(path.join(ROOT, 'dist/main/platform/published-content-social.js'))
const { normalizePublishedPage } = require(path.join(ROOT, 'dist/main/platform/published-content.js'))

const TOUTIAO_URL = 'https://mp.toutiao.com/profile_v4/graphic/publish'

function mockToutiao(scenario) {
  let stage = 'editor' // editor | preview | bounced | published
  const probeLog = []

  const extractSels = (code) => {
    const out = []
    for (const m of code.matchAll(/__find(?:In)?\((?:[^,()[\]]+,\s*)?(\[.*?\])\)/gs)) {
      try { out.push(...JSON.parse(m[1])) } catch { /* ignore */ }
    }
    return out
  }

  const presentFor = () => {
    if (stage === 'editor') {
      return [
        'textarea[placeholder*="文章标题"]',
        '.ProseMirror',
        '.garr-footer-publish-content .byte-btn-primary',
        '.publish-footer .byte-btn-primary',
        '.publish-btn-last',
        'text:预览并发布',
      ]
    }
    if (stage === 'preview') {
      return ['.publish-btn-last', '.publish-btn', 'text:确认发布']
    }
    if (stage === 'bounced') {
      // 点确认发布后被退回编辑态：「确认发布」消失，但「预览并发布」（同样带 .publish-btn-last）重新出现
      return [
        'textarea[placeholder*="文章标题"]',
        '.ProseMirror',
        '.garr-footer-publish-content .byte-btn-primary',
        '.publish-btn-last',
        'text:预览并发布',
      ]
    }
    // published: 预览按钮和编辑页发布按钮都已消失
    return []
  }

  const frame = {
    get url() { return TOUTIAO_URL },
    frames: [],
    executeJavaScript: async (code) => {
      const helper = code.indexOf('function __fillEditable')
      if (helper !== -1) code = code.slice(code.indexOf('\n}\n', helper) + 3)

      // 探针初始化 / 重置
      if (code.includes('window.__wqSubmitProbe = log')) return 'installed'
      // 探针读取拒绝
      if (code.includes('const errNo = typeof parsed.err_no') && code.includes('parsed.err_tips')) {
        for (let i = probeLog.length - 1; i >= 0; i--) {
          const p = JSON.parse(probeLog[i].body)
          if (p.err_no && p.err_no !== 0) return p.err_tips || `err_no=${p.err_no}`
        }
        return ''
      }
      // 探针读取公开文章 URL
      if (code.includes('d.pgc_id || d.item_id')) {
        for (let i = probeLog.length - 1; i >= 0; i--) {
          const p = JSON.parse(probeLog[i].body)
          if (!p.err_no && p.data?.pgc_id) return `https://www.toutiao.com/article/${p.data.pgc_id}/`
        }
        return ''
      }
      // 验证码探测
      if (code.includes('百度安全验证')) return ''
      // 标题/正文/按钮状态
      if (code.includes('aria-disabled') && code.includes('const el = __find(')) return 'ok'
      if (code.includes('const got = String(String(v')) return '头条回归测试标题'
      if (code.includes('el.focus();')) return '0'
      if (code.includes('return String(((el.innerText')) return '500'
      if (code.includes('return String((el.innerText')) return '500'
      // 必填单选项跳过（已选）
      if (code.includes('byte-radio')) return true

      const sels = extractSels(code)
      const present = presentFor()
      const hit = sels.some((s) => present.includes(s))

      if (code.includes('.click()') || code.includes('el.dispatchEvent(new PointerEvent')) {
        if (!hit) return false
        if (stage === 'editor' && sels.some((s) => s.includes('byte-btn-primary') || s.includes('预览并发布'))) {
          if (scenario !== 'stuck_in_editor') stage = 'preview'
          return true
        }
        if (stage === 'preview' && sels.some((s) => s.includes('publish-btn') || s.includes('确认发布'))) {
          if (scenario === 'bounced_to_editor') {
            stage = 'bounced'
          } else if (scenario === 'api_rejected') {
            stage = 'published'
            probeLog.push({ status: 200, body: JSON.stringify({ err_no: 20105, err_tips: '请上传展示封面' }) })
          } else if (scenario === 'real_success') {
            stage = 'published'
            probeLog.push({ status: 200, body: JSON.stringify({ err_no: 0, data: { pgc_id: '7712377325874102822' } }) })
          }
          return true
        }
        return true
      }

      if (code.includes('getBoundingClientRect') && code.includes('onSelf')) {
        return hit ? { x: 100, y: 100, w: 80, h: 32, onSelf: false, hitTag: '', hitCls: '' } : null
      }
      return hit
    },
  }

  return {
    win: {
      isVisible: () => true,
      show: () => {},
      focus: () => {},
      loadURL: async () => {},
      webContents: { mainFrame: frame, getURL: () => TOUTIAO_URL, sendInputEvent: () => {}, focus: () => {} },
    },
    stage: () => stage,
  }
}

async function testToutiao() {
  const spec = JSON.parse(JSON.stringify(SPECS.toutiaohao))
  // 去掉 pasteContent 以便离线 mock 走标准填充路径，聚焦测试发布确认判定逻辑
  spec.selectors.pasteContent = false
  spec.selectors.publishOptions = []
  const payload = { title: '头条回归测试标题', content: '正'.repeat(400), tags: [] }

  // 场景 A：点「预览并发布」后根本没进入预览页 → 绝不能触发 publishedGoneHint 报假成功
  await assert.rejects(
    () => publish(mockToutiao('stuck_in_editor').win, spec, payload, { stepTimeoutMs: 600, confirmTimeoutMs: 800, softCover: true }),
    /确认弹窗未出现/,
    '头条未进入预览页时必须报错，绝不能假成功',
  )
  console.log('PASS 头条未进入预览页：不再被 publishedGoneHint 误判成功')

  // 场景 B：点「确认发布」后被退回编辑态 → 绝不能判成功
  await assert.rejects(
    () => publish(mockToutiao('bounced_to_editor').win, spec, payload, { stepTimeoutMs: 600, confirmTimeoutMs: 1200, softCover: true }),
    /草稿|未真正发布/,
    '头条点确认后退回编辑态时必须报错',
  )
  console.log('PASS 头条点确认后退回编辑态：不再误判成功')

  // 场景 C：点「确认发布」后接口报错 → 绝不能判成功
  await assert.rejects(
    () => publish(mockToutiao('api_rejected').win, spec, payload, { stepTimeoutMs: 600, confirmTimeoutMs: 1200, softCover: true }),
    /请上传展示封面/,
    '头条提交接口报错时必须拒判成功并带上原因',
  )
  console.log('PASS 头条提交接口报错：拦截假成功并透出平台拒绝原因')

  // 场景 D：正常确认发布 → 判成功，并从接口应答直接拿到公开文章链接
  const okRes = await publish(mockToutiao('real_success').win, spec, payload, { stepTimeoutMs: 600, confirmTimeoutMs: 2500, softCover: true })
  assert.equal(okRes.url, 'https://www.toutiao.com/article/7712377325874102822/')
  console.log('PASS 头条正常确认发布：判成功并从提交接口直接提取公开链接')
}

// ── 3. 审核平台链接规则（抖音 / 微信 / 头条） ───────────────────────────
function testAuditLinks() {
  for (const u of [
    'https://www.iesdouyin.com/share/note/7701200334680493312/',
    'https://www.iesdouyin.com/share/video/7691641312919800758/',
    'https://www.iesdouyin.com/share/article/7701200334680493312/',
    'https://www.douyin.com/note/7701200334680493312',
    'https://www.douyin.com/article/7701200334680493312',
  ]) {
    assert.equal(isArticleUrl('douyin', u), true, `isArticleUrl 应认可抖音链接：${u}`)
    assert.equal(publicContentUrl(u, 'douyin'), u, `publicContentUrl 应认可抖音链接：${u}`)
  }

  // 微信后台常返回 http://mp.weixin.qq.com/s?...，同步层需自动升 https 不丢链
  const httpWechat = {
    base_resp: { ret: 0 },
    publish_page: JSON.stringify({
      total_count: 1,
      publish_list: [{
        publish_info: JSON.stringify({
          sent_info: { time: 1793093043 },
          appmsgex: [{ aid: '100_1', title: '微信审核测试', link: 'http://mp.weixin.qq.com/s?__biz=MzA=&mid=100&idx=1&sn=abc' }],
        }),
      }],
    }),
    visible: [{ url: 'https://mp.weixin.qq.com/s?__biz=MzA=&mid=100&idx=1&sn=abc', status: '已发表', contentType: '图文' }],
  }
  const wxPage = normalizeWechatContentPage(httpWechat, '0:0')
  assert.equal(wxPage.items[0].url, 'https://mp.weixin.qq.com/s?__biz=MzA=&mid=100&idx=1&sn=abc')

  // 头条已发布但 Share 缺失时，用 Gid 兜底公开链接
  const ttPage = normalizePublishedPage('toutiaohao', {
    errno: 0,
    message: 'success',
    login_status: 1,
    data: [{
      assembleCell: {
        itemCell: {
          extra: {
            origin_content: JSON.stringify({
              ArticleAttr: { Gid: '7712377325874102822', Title: '头条无Share测试', TypeDesc: '文章', StatusDesc: '已发布', ShowTime: 1700000000, ActionUrls: {} },
            }),
          },
        },
      },
    }],
    has_more: false,
  }, '0')
  assert.equal(ttPage.items[0].url, 'https://www.toutiao.com/article/7712377325874102822/')
  console.log('PASS 抖音/微信/头条审核平台链接提取与协议归一化通过')
}

// ── 4. 截断标题匹配 + 持久化补链 + 公众号半自动扫码完结 ───────────────────
async function testBackfillAndWechatSemiAuto() {
  const load = Module._load
  let currentWin = null
  let wxUrl = 'https://mp.weixin.qq.com/cgi-bin/appmsg?t=media/appmsg_edit&action=edit&type=77&token=999'
  let wxBodyText = '编辑器草稿'
  let fillCalls = 0
  let publishCalls = 0

  const sessions = {
    createAttemptWindow(_a, token) {
      const handlers = {}
      const win = {
        token,
        dead: false,
        shown: false,
        title: '',
        setTitle(t) { this.title = t },
        isDestroyed() { return this.dead },
        destroy() { this.dead = true; handlers.closed?.() },
        on(ev, cb) { handlers[ev] = cb },
        show() { this.shown = true },
        focus() {},
        loadURL: async () => {},
        webContents: {
          getURL: () => wxUrl,
          stop() {},
          isDestroyed: () => false,
          executeJavaScript: async (code) => {
            if (code.includes('document.body.innerText.length > 200')) return true
            if (code.includes('发表成功|群发成功')) {
              return /发表成功|群发成功/.test(wxBodyText) ? 'success_text' : ''
            }
            return ''
          },
        },
      }
      currentWin = win
      return win
    },
    closeAttemptWindow(token, win) { if (win.token === token) win.destroy() },
    revealAttemptWindow(token, win) { if (win?.token !== token || win.dead) return false; win.show(); return true },
    openLogin() { throw Error('not used') },
  }

  Module._load = function (request, ...args) {
    if (request.endsWith('/platform/session-manager')) return { sessionManager: sessions }
    if (request.endsWith('/platform/executor')) {
      return {
        prepareCover: () => ({ ok: true }),
        prepareVideo: () => ({ ok: true }),
        resolveEditorUrl: async () => wxUrl,
        checkLogin: async () => ({ online: true }),
        publish: async () => { publishCalls++; return {} },
        fillEditor: async () => { fillCalls++ },
        probePublish: async () => ({ editor: '', afterClick: '', clicked: false, url: '', scenes: {} }),
      }
    }
    return load.call(this, request, ...args)
  }

  // 清理缓存以加载带 mock 的 service
  for (const key of Object.keys(require.cache)) {
    if (key.includes('dist/main/services/') || key.includes('dist/main/db')) delete require.cache[key]
  }

  const db = require(path.join(ROOT, 'dist/main/db'))
  const { accounts, distributions, publishedContents } = db.schema
  const { articleService } = require(path.join(ROOT, 'dist/main/services/article-service'))
  const { publishedContentService, titlesMatchForPlatform } = require(path.join(ROOT, 'dist/main/services/published-content-service'))
  const { dispatchService } = require(path.join(ROOT, 'dist/main/services/dispatch-lifecycle-service'))

  // 4a. 超过 30 字标题在头条号/抖音的匹配
  const longTitle = '人工智能生成引擎优化实战指南：企业品牌如何在主流大模型中提升可见度与权威度'
  const truncated30 = longTitle.slice(0, 30)
  assert.equal(titlesMatchForPlatform(truncated30, longTitle, 'toutiaohao'), true)
  assert.equal(titlesMatchForPlatform(truncated30 + '...', longTitle, 'douyin'), true)
  assert.equal(titlesMatchForPlatform('完全无关的另一篇文章标题', longTitle, 'toutiaohao'), false)
  console.log('PASS 30 字截断标题在头条号/抖音正常匹配')

  // 4b. 持久化补链巡检（重启后也能从 DB 扫出 status=success & url=null 并按截断标题回填）
  const ttAcct = db.getDb().insert(accounts).values({
    platform: 'toutiaohao',
    nickname: '头条测试号',
    status: 'online',
    partition: 'persist:tt1',
    createdAt: Date.now(),
  }).returning().get()
  const longArticle = articleService.create({ title: longTitle, content: '正'.repeat(400) })
  const pendingBackfill = db.getDb().insert(distributions).values({
    articleId: longArticle.id,
    accountId: ttAcct.id,
    platform: 'toutiaohao',
    mode: 'auto',
    status: 'success',
    url: null,
    startedAt: Date.now() - 60_000,
    publishedAt: Date.now() - 30_000,
    finishedAt: Date.now() - 30_000,
    createdAt: Date.now() - 60_000,
    retryCount: 0,
  }).returning().get()

  const originalSync = publishedContentService.sync
  publishedContentService.sync = async (accountId) => {
    const now = Date.now()
    if (accountId === ttAcct.id) {
      db.getDb().insert(publishedContents).values({
        accountId: ttAcct.id,
        platform: 'toutiaohao',
        externalId: '7712377325874102899',
        title: truncated30,
        url: 'https://www.toutiao.com/article/7712377325874102899/',
        coverUrl: null,
        publishedAt: now,
        contentType: '文章',
        platformStatus: '已发布',
        lastSeenAt: now,
      }).onConflictDoNothing().run()
    } else {
      db.getDb().insert(publishedContents).values({
        accountId,
        platform: 'gongzhonghao',
        externalId: '2247483699_1',
        title: '公众号半自动发表测试文章',
        url: 'https://mp.weixin.qq.com/s/auto_detected_wx_link',
        coverUrl: null,
        publishedAt: now,
        contentType: '图文',
        platformStatus: '已发表',
        lastSeenAt: now,
      }).onConflictDoNothing().run()
    }
    return publishedContentService.list(accountId)
  }

  const filled = await dispatchService.backfillMissingUrls()
  assert.equal(filled, 1, '持久化补链巡检应补回 1 条审核通过的头条链接')
  assert.equal(dispatchService.get(pendingBackfill.id).url, 'https://www.toutiao.com/article/7712377325874102899/')
  console.log('PASS 持久化补链巡检（backfillMissingUrls）成功回填截断标题的头条链接')

  // 4c. 微信公众号默认半自动交接 + 扫码发表后自动侦测完结与回填链接
  const wxAcct = db.getDb().insert(accounts).values({
    platform: 'gongzhonghao',
    nickname: '测试公众号',
    status: 'online',
    partition: 'persist:wx1',
    createdAt: Date.now(),
  }).returning().get()
  const wxArticle = articleService.create({ title: '公众号半自动发表测试文章', content: '正'.repeat(200) })
  const wxTask = dispatchService.create(wxArticle.id, [wxAcct.id])[0]
  const handed = await dispatchService.runOne(wxTask.id)
  assert.equal(publishCalls, 0, '公众号半自动不得硬走全自动 publish() 撞超时')
  assert.equal(fillCalls, 1, '公众号半自动应调用 fillEditor 填好标题正文摘要并关浮层')
  assert.equal(handed.status, 'awaiting_manual', '公众号填完应平滑进入 awaiting_manual')
  assert.equal(handed.phase, '待扫码发表')
  assert.equal(currentWin.shown, true, '公众号窗口应自动置顶展示给用户扫码')
  assert.match(currentWin.title, /扫码/)

  // 模拟用户扫码发表成功，页面展示发表成功提示
  wxBodyText = '发表成功，已发送给关注者'
  let settled = null
  const waitDeadline = Date.now() + 8000
  while (Date.now() < waitDeadline) {
    const row = dispatchService.get(wxTask.id)
    if (row.status === 'success') { settled = row; break }
    await new Promise((r) => setTimeout(r, 250))
  }
  assert.ok(settled, '侦测到微信发表成功后应自动将任务完结为 success')
  assert.equal(settled.url, 'https://mp.weixin.qq.com/s/auto_detected_wx_link', '应自动回填微信公开文章链接')
  assert.equal(settled.phase, '扫码发表完成')
  console.log('PASS 微信公众号半自动交接与扫码发表自动侦测完结 + 回填链接通过')

  publishedContentService.sync = originalSync
  db.closeDb()
  Module._load = load
}

;(async () => {
  await testToutiao()
  testAuditLinks()
  await testBackfillAndWechatSemiAuto()
  console.log('\n===== 全部三项修复回归验证通过 =====')
})().catch((e) => {
  console.error(e)
  process.exitCode = 1
}).finally(() => {
  try { fs.rmSync(TMP, { recursive: true, force: true }) } catch { /* ignore */ }
})
