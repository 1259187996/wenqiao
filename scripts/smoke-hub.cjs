/**
 * 网页 ↔ 本地客户端通道（`/api/hub/*`）冒烟。
 *
 * 用本地假「工作台」验证契约，不依赖真实服务端、不依赖 Electron：
 *   1. 端口发现（`/api/hub/health` 不需要令牌，但仍受 Origin 白名单约束）
 *   2. 令牌校验（服务端签发的 EdDSA JWT，客户端用 JWKS 离线验签）
 *   3. 命令入口（`POST /api/hub/command`）
 *   4. SSE 长连接（`GET /api/hub/events`）
 *   5. 旧的出站协议路由确实已经消失
 *
 * 用法：node scripts/smoke-hub.cjs
 */
const fs = require('node:fs')
const http = require('node:http')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')

const ROOT = path.join(__dirname, '..')
const APP_PORT = 17898
const ISSUER_PORT = 17897
const ISSUER = `http://127.0.0.1:${ISSUER_PORT}`
const ORIGIN = 'https://ai.rumudeyi.com'
const BASE = `http://127.0.0.1:${APP_PORT}/api/hub`

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'muyu-smoke-hub-'))
process.env.MUYU_DATA_DIR = TMP

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log(`  PASS  ${name}`)
  } else {
    fail++
    console.log(`  FAIL  ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''}`)
  }
}

// ── 假工作台的签名密钥 ──────────────────────────────────────────────
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519')
const publicJwk = publicKey.export({ format: 'jwk' })
const KID = 'smoke-key-1'

function b64url(input) {
  return Buffer.from(input).toString('base64url')
}

/** 签一个和 better-auth 同形状的 JWT（EdDSA + kid）。 */
function signJwt(overrides = {}, { badSignature = false } = {}) {
  const now = Math.floor(Date.now() / 1000)
  const payload = {
    sub: 'user-smoke',
    email: 'smoke@example.test',
    name: '冒烟用户',
    iss: ISSUER,
    aud: ISSUER,
    iat: now,
    exp: now + 900,
    ...overrides,
  }
  const head = b64url(JSON.stringify({ alg: 'EdDSA', kid: KID, typ: 'JWT' }))
  const body = b64url(JSON.stringify(payload))
  const data = Buffer.from(`${head}.${body}`)
  const key = badSignature ? crypto.generateKeyPairSync('ed25519').privateKey : privateKey
  return `${head}.${body}.${crypto.sign(null, data, key).toString('base64url')}`
}

/** 1x1 的 PNG，只用来验证「封面下载」这条路径真的落成了本地文件。 */
const PNG_1PX = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489' +
    '0000000d4944415478da63f8ffff3f0005fe02fea735b2f00000000049454e44ae426082',
  'hex',
)

async function startFakeIssuer() {
  const server = http.createServer((req, res) => {
    if (req.url === '/api/auth/jwks') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ keys: [{ ...publicJwk, kid: KID, alg: 'EdDSA', use: 'sig' }] }))
      return
    }
    // 假工作台的图床：/cover.png 给图，其余 404，用来覆盖下载失败分支
    if (req.url === '/cover.png') {
      res.writeHead(200, { 'content-type': 'image/png' })
      res.end(PNG_1PX)
      return
    }
    res.writeHead(404).end()
  })
  await new Promise((resolve) => server.listen(ISSUER_PORT, '127.0.0.1', resolve))
  return server
}

async function call(method, url, { token, origin = ORIGIN, body } = {}) {
  const headers = {}
  if (origin) headers.origin = origin
  if (token) headers.authorization = `Bearer ${token}`
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await fetch(BASE + url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = text
  }
  return { status: res.status, json, headers: res.headers }
}

async function waitUp(retry = 60) {
  for (let i = 0; i < retry; i++) {
    try {
      const r = await fetch(`${BASE}/health`)
      if (r.ok) return true
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

/** 读 SSE 流直到收到指定事件名，或超时。 */
async function readSse(url, token, wantType, timeoutMs = 8000) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      headers: { origin: ORIGIN, authorization: `Bearer ${token}` },
      signal: controller.signal,
    })
    if (!res.ok) return { ok: false, status: res.status }
    const allowOrigin = res.headers.get('access-control-allow-origin')
    const reader = res.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ''
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      const frames = buffer.split('\n\n')
      buffer = frames.pop() ?? ''
      for (const frame of frames) {
        const type = /^event: (.+)$/m.exec(frame)?.[1]
        if (type === wantType) {
          controller.abort()
          return { ok: true, status: res.status, frame, allowOrigin }
        }
      }
    }
    return { ok: false, reason: 'stream ended' }
  } catch (e) {
    if (e?.name === 'AbortError') return { ok: false, reason: 'timeout' }
    return { ok: false, reason: e instanceof Error ? e.message : String(e) }
  } finally {
    clearTimeout(timer)
  }
}

async function main() {
  const issuer = await startFakeIssuer()
  console.log(`假工作台 JWKS: ${ISSUER}/api/auth/jwks`)

  const child = spawn(process.execPath, [path.join(ROOT, 'dist/main/server/standalone.js')], {
    env: {
      ...process.env,
      MUYU_PORT: String(APP_PORT),
      MUYU_DISABLE_SCHEDULER: '1',
      HUB_ISSUER: ISSUER,
      HUB_ALLOWED_ORIGINS: ORIGIN,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logs = []
  child.stdout.on('data', (d) => logs.push(d.toString()))
  child.stderr.on('data', (d) => logs.push(d.toString()))

  try {
    if (!(await waitUp())) {
      console.error('客户端本地服务没起来：\n' + logs.join(''))
      process.exitCode = 1
      return
    }

    console.log('\n[1] 端口发现（无令牌）')
    const health = await call('GET', '/health')
    ok('health 不需要令牌', health.status === 200, health.status)
    ok('health 报告 app 名', health.json?.app === 'wenqiao-dispatch', health.json?.app)
    ok('health 报告 hub 版本', health.json?.hub === 1, health.json?.hub)
    ok('health 回报端口', health.json?.port === APP_PORT, health.json?.port)
    ok('health 回报 issuer', health.json?.issuer === ISSUER, health.json?.issuer)

    console.log('\n[2] Origin 白名单')
    const evil = await call('GET', '/health', { origin: 'https://evil.example' })
    ok('陌生来源被拒', evil.status === 403, evil.status)
    ok('拒绝理由是 origin_forbidden', evil.json?.error?.code === 'origin_forbidden', evil.json?.error)
    const noOrigin = await call('GET', '/health', { origin: null })
    ok('无 Origin 的探测可用（本机 cli）', noOrigin.status === 200, noOrigin.status)
    const pre = await call('OPTIONS', '/command')
    ok('预检返回 204', pre.status === 204, pre.status)
    ok('预检回具体来源而非 *', pre.headers.get('access-control-allow-origin') === ORIGIN, pre.headers.get('access-control-allow-origin'))
    // https 页面调 127.0.0.1 属 Private Network Access：缺这个头，Chrome 在预检阶段就拦掉
    ok(
      '预检允许访问私有网络',
      pre.headers.get('access-control-allow-private-network') === 'true',
      pre.headers.get('access-control-allow-private-network'),
    )

    console.log('\n[3] 令牌校验')
    const noToken = await call('GET', '/snapshot')
    ok('无令牌回 401', noToken.status === 401, noToken.status)
    ok('缺令牌码是 missing_token', noToken.json?.error?.code === 'missing_token', noToken.json?.error)
    ok('错误码也走 x-hub-code 头', noToken.headers.get('x-hub-code') === 'missing_token', noToken.headers.get('x-hub-code'))

    const garbage = await call('GET', '/snapshot', { token: 'not-a-jwt' })
    ok('畸形令牌回 401', garbage.status === 401, garbage.status)
    ok('畸形令牌码是 malformed', garbage.json?.error?.code === 'malformed', garbage.json?.error)

    const forged = await call('GET', '/snapshot', { token: signJwt({}, { badSignature: true }) })
    ok('签名不匹配被拒', forged.status === 401, forged.status)
    ok('签名错误码是 bad_signature', forged.json?.error?.code === 'bad_signature', forged.json?.error)

    const expired = await call('GET', '/snapshot', { token: signJwt({ exp: Math.floor(Date.now() / 1000) - 3600 }) })
    ok('过期令牌被拒', expired.status === 401, expired.status)
    ok('过期错误码是 expired', expired.json?.error?.code === 'expired', expired.json?.error)

    const badIssuer = await call('GET', '/snapshot', { token: signJwt({ iss: 'https://evil.example' }) })
    ok('签发者不符被拒', badIssuer.status === 401, badIssuer.status)
    ok('签发者错误码是 bad_issuer', badIssuer.json?.error?.code === 'bad_issuer', badIssuer.json?.error)

    console.log('\n[4] 有效令牌')
    const token = signJwt()
    const session = await call('GET', '/session', { token })
    ok('会话可读', session.status === 200, session.status)
    ok('会话带 sub', session.json?.data?.subject === 'user-smoke', session.json?.data?.subject)
    ok('会话带 email', session.json?.data?.email === 'smoke@example.test', session.json?.data?.email)
    ok('会话列出可用命令', Array.isArray(session.json?.data?.commands) && session.json.data.commands.includes('snapshot'), session.json?.data?.commands)

    const snap = await call('GET', '/snapshot', { token })
    ok('快照可读', snap.status === 200, snap.status)
    const snapData = snap.json?.data
    ok('快照含账号数组', Array.isArray(snapData?.accounts), typeof snapData?.accounts)
    ok('快照含文章数组', Array.isArray(snapData?.articles), typeof snapData?.articles)
    ok('快照含分发数组', Array.isArray(snapData?.distributions), typeof snapData?.distributions)
    ok('快照含平台目录', Array.isArray(snapData?.platforms) && snapData.platforms.length === 10, snapData?.platforms?.length)
    ok('快照带服务器时间', typeof snapData?.serverTime === 'number', typeof snapData?.serverTime)

    // 分发记录的形状：网页靠 safeToRetry 判断能不能直接让用户点重试。
    // 用「排到明天」建一条待执行记录——定时任务不会在这里被执行，不会开浏览器。
    const acc = await call('POST', '/command', {
      token,
      body: { command: 'account.add', payload: { platform: 'baijiahao', note: '冒烟账号' } },
    })
    const art = await call('POST', '/command', {
      token,
      body: { command: 'article.save', payload: { title: '待排期的文章', content: '正文' } },
    })
    const sched = await call('POST', '/command', {
      token,
      body: {
        command: 'publish.start',
        payload: {
          articleId: art.json?.data?.article?.id,
          accountIds: [acc.json?.data?.account?.id],
          scheduledAt: Date.now() + 86_400_000,
        },
      },
    })
    ok('可以排一条定时发布', sched.status === 200 && sched.json?.ok === true, sched.json)
    const distRow = sched.json?.data?.distributions?.[0]
    ok('分发记录带 needsReview', typeof distRow?.needsReview === 'boolean', distRow?.needsReview)
    ok('分发记录带 safeToRetry', typeof distRow?.safeToRetry === 'boolean', distRow?.safeToRetry)
    ok('分发记录带 errorKind 字段', distRow !== undefined && 'errorKind' in distRow, distRow && Object.keys(distRow))

    /**
     * 网页对账要求「任务 id + 这一轮」都对上：`matchesAttempt` 里 `remoteAttemptId` 必须
     * 等于服务端 `submitted_at`。客户端早先从不回这个字段，导致快照里每一行都被过滤掉、
     * 任务永远停在「发布中」。这里守住回传链路。
     */
    ok('本地发起的任务没有轮次', distRow !== undefined && 'remoteAttemptId' in distRow && distRow.remoteAttemptId === null, distRow?.remoteAttemptId)

    /*
      * 用博客园而不是百家号：`publish.dispatch` 现在会先跑一遍 `validateFor`，百家号要求
      * 正文 300 字且必须有封面，这条只验字段的用例会被当场拦下（拦得对，但不是这里要测的）。
      */
    const roundAccount = await call('POST', '/command', {
      token,
      body: {
        command: 'account.add',
        payload: { platform: 'cnblogs', note: '轮次账号', platformAccountId: 'smoke-round-' + Date.now() },
      },
    })
    const attemptId = '2026-11-25T22:00:00.000Z'
    const dispatched = await call('POST', '/command', {
      token,
      body: {
        command: 'publish.dispatch',
        payload: {
          taskId: 'smoke-task-' + Date.now(),
          attemptId,
          assetId: 'smoke-asset-' + Date.now(),
          platformAccountId: roundAccount.json?.data?.account?.platformAccountId,
          title: '轮次回传的文章',
          content: '正文',
          // 排到明天：只验字段，不在这里开浏览器真发。
          scheduledAt: Date.now() + 86_400_000,
        },
      },
    })
    ok('publish.dispatch 接受排期', dispatched.status === 200 && dispatched.json?.ok === true, dispatched.json)
    ok(
      '原样回传网页那一轮的令牌',
      dispatched.json?.data?.distribution?.remoteAttemptId === attemptId,
      dispatched.json?.data?.distribution?.remoteAttemptId,
    )
    const roundSnapshot = await call('POST', '/command', { token, body: { command: 'snapshot' } })
    ok(
      '快照里也带同一令牌',
      roundSnapshot.json?.data?.distributions?.some((row) => row.remoteAttemptId === attemptId) === true,
      attemptId,
    )

    // 网页只能拿到服务端任务 id（uuid），拿不到本机自增 id，所以取消必须认 `taskId`。
    const canceled = await call('POST', '/command', {
      token,
      body: { command: 'publish.cancel', payload: { taskId: dispatched.json?.data?.distribution?.remoteTaskId } },
    })
    ok('按网页任务 id 取消成功', canceled.status === 200 && canceled.json?.ok === true, canceled.json)
    ok('取消后状态是 canceled', canceled.json?.data?.distribution?.status === 'canceled', canceled.json?.data?.distribution)
    const cancelAgain = await call('POST', '/command', {
      token,
      body: { command: 'publish.cancel', payload: { taskId: dispatched.json?.data?.distribution?.remoteTaskId } },
    })
    ok('已结束的任务不再可取消', cancelAgain.status !== 200 && cancelAgain.json?.code === 'not_found', cancelAgain.json)

    /**
     * 网页要能看出「这条为什么还没开始」。
     *
     * 以前挡住它的那条只写在客户端日志里，网页上就是一块不动的「发布中」。
     * 现在快照的每一行都带 `blockedBy`（没人挡的时候是 null）。
     */
    ok('快照行带 blockedBy 字段', distRow !== undefined && 'blockedBy' in distRow, distRow && Object.keys(distRow))

    /**
     * 「催一下」：立刻扫一遍队列，而不是等下一轮 60 秒。
     *
     * 它不改任何判定，只把「马上看看有没有该跑的」暴露给网页。排到明天的任务不该被它
     * 拉起来，所以这里只验证命令可用、回话里带回这条任务。
     */
    const nudged = await call('POST', '/command', {
      token,
      body: { command: 'dispatch.runDue', payload: { taskId: dispatched.json?.data?.distribution?.remoteTaskId } },
    })
    ok('dispatch.runDue 可用', nudged.status === 200 && nudged.json?.ok === true, nudged.json)
    ok('催一下不改动已排期的任务', nudged.json?.data?.distribution?.status === 'canceled', nudged.json?.data?.distribution?.status)

    /**
     * 网页直接确认结果时，必须回传它拿到的那一轮令牌。
     *
     * 不认令牌的话，一次迟到的确认会把上一轮的结果写到这一轮上；这里用一条不存在的
     * 任务验证它会明确拒绝，而不是抛栈。
     */
    const staleConfirm = await call('POST', '/command', {
      token,
      body: {
        command: 'publish.confirm',
        payload: { taskId: 'no-such-task', attemptId: 'no-such-attempt', outcome: 'success' },
      },
    })
    ok('确认不认识的任务被拒绝', staleConfirm.status !== 200 && staleConfirm.json?.code === 'not_found', staleConfirm.json)

    // 同一个网页 uuid 调两次 account.add：网页的「去登录 / 重新登录」走的都是这条，
    // 每次都新建会在本机堆出好几个空壳，真正拿着登录态那条反而被晾在一边。
    const uuid = 'smoke-shared-' + Date.now()
    const add = (payload) => call('POST', '/command', { token, body: { command: 'account.add', payload } })
    const first = await add({ platform: 'baijiahao', note: '幂等账号', platformAccountId: uuid })
    const second = await add({ platform: 'baijiahao', note: '幂等账号', platformAccountId: uuid })
    ok('同一个网页账号只建一次', first.json?.data?.account?.id === second.json?.data?.account?.id, [
      first.json?.data?.account?.id,
      second.json?.data?.account?.id,
    ])
    ok('第二次回报 existing=true', second.json?.data?.existing === true, second.json?.data)

    /**
     * 换绑：网页删掉旧行、重新添加会下发**新的 uuid**。
     *
     * 客户端不去猜「哪个旧 uuid 已经失效」——它没有这个信息，瞎认领会把另一个
     * 正在用的号抢走。所以这里只锁两件事：
     *   1. 新 uuid 会建/复用到一条记录，并且 uuid 确实被写上；
     *   2. 如果那条记录原本绑着**别的** uuid，登录态要打回 offline，
     *      旧昵称头像不能挂在新行上（否则网页显示已登录，一点发布就失败）。
     */
    const oldUuid = uuid
    const newUuid = uuid + '-rebuilt'
    const beforeId = first.json?.data?.account?.id
    const rebound = await add({ platform: 'baijiahao', note: '幂等账号', platformAccountId: newUuid })
    /**
     * 新 uuid 会落到**新的一条**记录上。
     *
     * 这是刻意的：客户端手里只有 uuid，无法判断旧的哪个 uuid 在服务端已失效，
     * 任何「按平台认领旧绑定」的实现都可能把另一个正在用的号抢走（实测会）。
     * 孤儿记录改由网页端的 orphanAccounts 暴露给用户手动清理。
     */
    ok('新 uuid 新建独立记录、不抢旧绑定', rebound.json?.data?.account?.id !== beforeId, [
      beforeId,
      rebound.json?.data?.account?.id,
    ])
    ok('旧记录仍保留原 uuid', (await call('POST', '/command', { token, body: { command: 'snapshot' } }))
      .json?.data?.accounts?.some((a) => a.platformAccountId === oldUuid) === true, oldUuid)
    ok('换绑后本地 uuid 更新', rebound.json?.data?.account?.platformAccountId === newUuid, rebound.json?.data?.account)
    ok('换绑后登录态回到 offline', rebound.json?.data?.account?.loginState === 'offline', rebound.json?.data?.account)

    // 空 uuid 不会写坏已有绑定。
    const keepUuid = 'smoke-keep-' + Date.now()
    const kept1 = await add({ platform: 'zhihu', note: 'keep', platformAccountId: keepUuid })
    const kept2 = await add({ platform: 'zhihu', note: 'keep' })
    ok('不带 uuid 的 add 不会清掉已有绑定', kept2.json?.data?.account?.platformAccountId === keepUuid, [
      kept1.json?.data?.account?.platformAccountId,
      kept2.json?.data?.account?.platformAccountId,
    ])

    console.log('\n[5] 命令入口')
    const cmdSnap = await call('POST', '/command', { token, body: { command: 'snapshot' } })
    ok('命令通道可执行 snapshot', cmdSnap.status === 200 && cmdSnap.json?.ok === true, cmdSnap.json)
    ok('命令结果带 data', !!cmdSnap.json?.data, Object.keys(cmdSnap.json ?? {}))

    const unknown = await call('POST', '/command', { token, body: { command: 'nope.not_a_command' } })
    ok('未知命令回 400', unknown.status === 400, unknown.status)
    ok('未知命令码是 unknown_command', unknown.json?.code === 'unknown_command', unknown.json)
    ok('未知命令不泄露内部细节', !JSON.stringify(unknown.json).includes('at '), unknown.json)

    const noCmd = await call('POST', '/command', { token, body: {} })
    ok('缺命令名被拒', noCmd.status === 400, noCmd.status)

    console.log('\n[6] 文章与封面')
    const saved = await call('POST', '/command', {
      token,
      body: {
        command: 'article.save',
        payload: { title: '带封面的文章', content: '正文', coverUrl: `${ISSUER}/cover.png` },
      },
    })
    ok('带封面保存成功', saved.status === 200 && saved.json?.ok === true, saved.json)
    ok('封面落成本地文件', saved.json?.data?.article?.hasCover === true, saved.json?.data?.article)
    ok('封面不回传本机路径', !JSON.stringify(saved.json ?? {}).includes(TMP), saved.json)

    const broken = await call('POST', '/command', {
      token,
      body: {
        command: 'article.save',
        payload: { title: '封面坏掉的文章', content: '正文', coverUrl: `${ISSUER}/missing.png` },
      },
    })
    ok('封面下载失败仍保存成功', broken.status === 200 && broken.json?.ok === true, broken.json)
    ok('封面失败时不写封面', broken.json?.data?.article?.hasCover === false, broken.json?.data?.article)
    ok('封面失败时给出可操作提示', typeof broken.json?.data?.coverError === 'string', broken.json?.data?.coverError)

    console.log('\n[7] SSE 长连接')
    const events = await readSse(`${BASE}/events`, token, 'connected')
    ok('SSE 建立并收到 connected', events.ok === true, events)
    ok('connected 帧可解析', typeof events.frame === 'string' && events.frame.includes('event: connected'), events.frame)
    // 事件流自己 writeHead，reply.headers() 记的 CORS 到不了浏览器——这条守住它。
    ok('事件流带 CORS 头', events.allowOrigin === ORIGIN, events.allowOrigin)

    // 连上之后订阅数应为 1（连接可能已关，这里只验证 health 报了字段）
    const afterSse = await call('GET', '/health')
    ok('health 暴露 subscribers 字段', typeof afterSse.json?.subscribers === 'number', afterSse.json?.subscribers)

    console.log('\n[8] 旧出站协议已移除')
    for (const legacy of ['/api/publishing/agent', '/api/publishing/agent/register', '/api/publishing/agent/sync']) {
      const res = await fetch(`http://127.0.0.1:${APP_PORT}${legacy}`, { method: 'GET' })
      ok(`${legacy} 已消失`, res.status === 404, res.status)
    }

    console.log('\n[9] 既有 /api/* 行为未变')
    const plainHealth = await fetch(`http://127.0.0.1:${APP_PORT}/api/health`)
    ok('/api/health 不需要令牌', plainHealth.status === 200, plainHealth.status)
    const plainAccounts = await fetch(`http://127.0.0.1:${APP_PORT}/api/accounts`)
    ok('/api/accounts 不需要令牌', plainAccounts.status === 200, plainAccounts.status)
    const withOrigin = await fetch(`http://127.0.0.1:${APP_PORT}/api/accounts`, { headers: { origin: ORIGIN } })
    ok('/api/accounts 不受 Origin 白名单影响', withOrigin.status === 200, withOrigin.status)
  } finally {
    child.kill()
    issuer.close()
    // SQLite 的 WAL 句柄在子进程退出后才释放（Windows 上尤其如此），删不掉不算失败
    for (let i = 0; i < 10; i++) {
      try {
        fs.rmSync(TMP, { recursive: true, force: true })
        break
      } catch {
        await new Promise((r) => setTimeout(r, 200))
      }
    }
  }

  console.log(`\n===== 结果：${pass} 通过 / ${fail} 失败 =====`)
  if (fail > 0) process.exitCode = 1
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
