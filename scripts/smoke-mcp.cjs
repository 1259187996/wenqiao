/**
 * MCP 端到端冒烟：起本地 API → 以 stdio 客户端连 MCP 桥 → 真实调用若干工具。
 * 用法：node scripts/smoke-mcp.cjs
 */
const { spawn } = require('node:child_process')
const os = require('node:os')
const path = require('node:path')
const { Client } = require('@modelcontextprotocol/sdk/client/index.js')
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js')

const PORT = 17898
const ROOT = path.join(__dirname, '..')

// 同 smoke-api：测试数据必须在独立目录，不能污染生产库
if (!process.env.MUYU_DATA_DIR) {
  process.env.MUYU_DATA_DIR = path.join(os.tmpdir(), `muyu-smoke-mcp-${process.pid}`)
}

let pass = 0
let fail = 0
function ok(name, cond, extra) {
  if (cond) {
    pass++
    console.log(`  PASS  ${name}`)
  } else {
    fail++
    console.log(`  FAIL  ${name}${extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 300) : ''}`)
  }
}

async function waitUp(retry = 40) {
  for (let i = 0; i < retry; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/api/health`)
      if (r.ok) return true
    } catch {}
    await new Promise((r) => setTimeout(r, 250))
  }
  return false
}

/** 从 MCP 返回体里取文本并尝试解析 JSON */
function parse(result) {
  const text = (result?.content || []).map((c) => c.text).join('')
  try {
    return { raw: text, json: JSON.parse(text) }
  } catch {
    return { raw: text, json: null }
  }
}

async function main() {
  console.log('启动本地 API...')
  const apiProc = spawn(process.execPath, [path.join(ROOT, 'dist/main/server/standalone.js')], {
    env: { ...process.env, MUYU_PORT: String(PORT), MUYU_DISABLE_SCHEDULER: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const apiLogs = []
  apiProc.stdout.on('data', (d) => apiLogs.push(d.toString()))
  apiProc.stderr.on('data', (d) => apiLogs.push(d.toString()))

  let client
  try {
    if (!(await waitUp())) {
      console.error('API 未起来：\n' + apiLogs.join(''))
      process.exit(1)
    }

    console.log('连接 MCP 桥...')
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [path.join(ROOT, 'mcp/server.mjs')],
      env: { ...process.env, MUYU_API: `http://127.0.0.1:${PORT}` },
    })
    client = new Client({ name: 'smoke', version: '1.0.0' })
    await client.connect(transport)

    console.log('\n[1] 工具清单')
    const tools = await client.listTools()
    const names = tools.tools.map((t) => t.name).sort()
    console.log('  tools:', names.join(', '))
    ok('工具数 >= 14', names.length >= 14, names.length)
    for (const need of [
      'list_platforms',
      'create_article',
      'dispatch_article',
      'list_distributions',
      'run_distribution',
      'add_account',
    ]) {
      ok(`存在 ${need}`, names.includes(need))
    }

    console.log('\n[2] 通过 MCP 读写文章')
    const created = parse(await client.callTool({ name: 'create_article', arguments: {
      title: 'MCP冒烟文章',
      content: '# 正文\n来自 WorkBuddy',
      tags: 'GEO',
    } }))
    ok('MCP 创建文章', created.json?.id > 0, created.raw.slice(0, 200))
    const aid = created.json?.id

    const listed = parse(await client.callTool({ name: 'list_articles', arguments: {} }))
    ok('MCP 文章列表', Array.isArray(listed.json) && listed.json.some((a) => a.id === aid))

    const got = parse(await client.callTool({ name: 'get_article', arguments: { id: aid } }))
    ok('MCP 读取文章', got.json?.title === 'MCP冒烟文章', got.raw.slice(0, 200))

    const cov = parse(
      await client.callTool({ name: 'update_article', arguments: { id: aid, coverPath: null } }),
    )
    ok('MCP 支持 coverPath 字段', cov.json?.coverPath === null, cov.raw.slice(0, 200))

    console.log('\n[3] 通过 MCP 管账号 + 分发')
    const acc = parse(await client.callTool({ name: 'add_account', arguments: { platform: 'csdn', note: '冒烟' } }))
    ok('MCP 建账号', acc.json?.id > 0, acc.raw.slice(0, 200))
    const acid = acc.json?.id

    const disp = parse(await client.callTool({ name: 'dispatch_article', arguments: {
      articleId: aid,
      accountIds: [acid],
    } }))
    ok('MCP 建分发任务', Array.isArray(disp.json) && disp.json[0]?.status === 'pending', disp.raw.slice(0, 200))
    const did = disp.json?.[0]?.id

    const ran = parse(await client.callTool({ name: 'run_distribution', arguments: { id: did } }))
    ok('MCP 执行任务(无GUI应友好报错)', ran.json?.status === 'failed' && String(ran.json?.error).includes('Electron'), ran.raw.slice(0, 300))

    const dlist = parse(await client.callTool({ name: 'list_distributions', arguments: {} }))
    ok('MCP 任务列表', Array.isArray(dlist.json) && dlist.json.length >= 1)

    console.log('\n[4] 错误处理')
    const bad = parse(await client.callTool({ name: 'get_article', arguments: { id: 999999 } }))
    ok('不存在的文章返回错误', String(bad.raw).length > 0 && !bad.json?.id, bad.raw.slice(0, 150))

    console.log('\n[5] 清理')
    await client.callTool({ name: 'delete_article', arguments: { id: aid } })
    const after = parse(await client.callTool({ name: 'get_article', arguments: { id: aid } }))
    ok('删除生效', !after.json?.id, after.raw.slice(0, 150))
  } finally {
    if (client) await client.close().catch(() => {})
    apiProc.kill('SIGTERM')
  }

  console.log(`\n===== MCP 结果：${pass} 通过 / ${fail} 失败 =====`)
  process.exit(fail === 0 ? 0 : 1)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})
