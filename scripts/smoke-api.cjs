/**
 * 本地 API 端到端冒烟：起独立服务 → 跑完整业务链路 → 关服务。
 * 用法：node scripts/smoke-api.cjs
 */
const { spawn } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')

const PORT = 17899
const BASE = `http://127.0.0.1:${PORT}/api`
const ROOT = path.join(__dirname, '..')

// ⚠️ 冒烟必须用独立数据目录：否则测试账号/文章会写进 %APPDATA%\muyu-dispatch
//    的生产库（历史事故：库里留下「冒烟」账号和孤儿分发记录）。
if (!process.env.MUYU_DATA_DIR) {
  process.env.MUYU_DATA_DIR = path.join(os.tmpdir(), `muyu-smoke-api-${process.pid}`)
}

let pass = 0
let fail = 0

function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log(`  PASS  ${name}`)
  } else {
    fail++
    console.log(`  FAIL  ${name}${extra ? ' -> ' + JSON.stringify(extra) : ''}`)
  }
}

async function api(method, url, body) {
  const res = await fetch(BASE + url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json
  try {
    json = JSON.parse(text)
  } catch {
    json = text
  }
  return { status: res.status, json }
}

async function waitUp(retry = 40) {
  for (let i = 0; i < retry; i++) {
    try {
      const r = await fetch(`${BASE}/health`)
      if (r.ok) return true
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

async function main() {
  console.log('启动独立服务...')
  const child = spawn(process.execPath, [path.join(ROOT, 'dist/main/server/standalone.js')], {
    env: { ...process.env, MUYU_PORT: String(PORT), MUYU_DISABLE_SCHEDULER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const logs = []
  child.stdout.on('data', (d) => logs.push(d.toString()))
  child.stderr.on('data', (d) => logs.push(d.toString()))

  try {
    if (!(await waitUp())) {
      console.error('服务未起来：\n' + logs.join(''))
      process.exit(1)
    }

    console.log('\n[1] 元信息')
    const health = await api('GET', '/health')
    ok('health', health.json?.ok === true, health.json)
    const plats = await api('GET', '/platforms')
    ok('平台数=10', Array.isArray(plats.json) && plats.json.length === 10, plats.json?.length)

    console.log('\n[2] 文章 CRUD')
    const a1 = await api('POST', '/articles', {
      title: '冒烟：GEO 优化入门',
      content: '# 标题\n正文',
      summary: '摘要',
      tags: 'GEO,AI搜索',
    })
    ok('创建文章', a1.json?.id > 0, a1.json)
    const id = a1.json?.id

    const a2 = await api('GET', `/articles/${id}`)
    ok('读取文章', a2.json?.title === '冒烟：GEO 优化入门', a2.json)

    const a3 = await api('PATCH', `/articles/${id}`, { title: '冒烟：已改标题' })
    ok('更新文章', a3.json?.title === '冒烟：已改标题', a3.json)

    const a4 = await api('GET', '/articles')
    ok('文章列表非空', Array.isArray(a4.json) && a4.json.length >= 1)

    console.log('\n[3] 平台账号')
    const c1 = await api('POST', '/accounts', { platform: 'zhihu', note: '冒烟主号' })
    ok('创建账号', c1.json?.id > 0 && c1.json?.partition === `persist:acct_${c1.json.id}`, c1.json)
    const aid = c1.json?.id

    const c2 = await api('GET', '/accounts')
    ok('账号列表', Array.isArray(c2.json) && c2.json.length >= 1)

    const c3 = await api('POST', '/accounts', { platform: 'not_a_platform' })
    ok('非法平台被拒', c3.status === 400, c3.status)

    console.log('\n[4] 分发任务')
    const d1 = await api('POST', '/distributions', { articleId: id, accountIds: [aid] })
    ok('创建分发任务', Array.isArray(d1.json) && d1.json[0]?.status === 'pending', d1.json)
    const did = d1.json?.[0]?.id

    const d2 = await api('GET', '/distributions')
    ok('任务列表', Array.isArray(d2.json) && d2.json.length >= 1)

    const d3 = await api('POST', `/distributions/${did}/run`)
    // 无 GUI 环境：必须优雅失败并给出可读提示，而不是崩溃
    ok(
      '无GUI时优雅失败',
      d3.json?.status === 'failed' && String(d3.json?.error || '').includes('Electron'),
      d3.json,
    )

    console.log('\n[4b] 封面体检')
    // 百家号要求封面：缺封面必须在开浏览器之前被拦下来，且 warnings 字段单独返回
    const b1 = await api('POST', '/accounts', { platform: 'baijiahao', note: '冒烟封面' })
    const bid = b1.json?.id
    const a5 = await api('POST', '/articles', {
      title: '冒烟：封面校验文章',
      content: '这是用于校验封面规则的正文。'.repeat(30),
    })
    const aid2 = a5.json?.id
    const d5 = await api('POST', '/distributions', { articleId: aid2, accountIds: [bid] })
    const v5 = await api('GET', `/distributions/${d5.json?.[0]?.id}/validate`)
    ok('缺封面被体检拦下', String(JSON.stringify(v5.json?.problems ?? '')).includes('封面'), v5.json)
    ok('validate 返回 warnings 数组', Array.isArray(v5.json?.warnings), v5.json)
    ok(
      '硬性问题与软性提醒分离（warnings 不含封面）',
      !String(JSON.stringify(v5.json?.warnings ?? '')).includes('封面'),
      v5.json?.warnings,
    )

    console.log('\n[5] 清理')
    const x1 = await api('DELETE', `/articles/${id}`)
    ok('删除文章', x1.json?.ok === true, x1.json)
    const x2 = await api('DELETE', `/accounts/${aid}`)
    ok('删除账号', x2.json?.ok === true, x2.json)
    await api('DELETE', `/articles/${aid2}`)
    await api('DELETE', `/accounts/${bid}`)

    console.log('\n[6] 服务稳定性')
    ok('进程存活', child.exitCode === null, child.exitCode)
  } finally {
    child.kill('SIGTERM')
  }

  console.log(`\n===== 结果：${pass} 通过 / ${fail} 失败 =====`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
