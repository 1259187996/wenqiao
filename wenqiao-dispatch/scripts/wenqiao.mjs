#!/usr/bin/env node
// Zero dependencies: runs under Node >=18 or the client's Electron Node runtime.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

class CliError extends Error {
  constructor(code, message, details) { super(message); this.code = code; this.details = details }
}
const fail = (code, message, details) => { throw new CliError(code, message, details) }
const integer = (value, name) => {
  if (!/^[1-9]\d*$/.test(String(value)) || !Number.isSafeInteger(Number(value))) fail('INVALID_ARGUMENT', `${name} 必须是正整数`)
  return Number(value)
}
function dataDir() {
  if (process.env.MUYU_DATA_DIR) return process.env.MUYU_DATA_DIR
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library/Application Support/muyu-dispatch')
  if (process.platform === 'win32') return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData/Roaming'), 'muyu-dispatch')
  return path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local/share'), 'muyu-dispatch')
}
function localBase(value) {
  try {
    const u = new URL(value)
    if (u.protocol !== 'http:' || u.hostname !== '127.0.0.1' || u.username || u.password || u.pathname !== '/' || u.search || u.hash) throw new Error()
    return u.origin
  } catch { fail('INVALID_API', 'MUYU_API 必须是 http://127.0.0.1:<端口>') }
}
async function discover() {
  const candidates = []
  if (process.env.MUYU_API) candidates.push(localBase(process.env.MUYU_API))
  else {
    try {
      const { port } = JSON.parse(fs.readFileSync(path.join(dataDir(), 'muyu-port.json'), 'utf8'))
      if (Number.isInteger(port) && port > 0 && port < 65536) candidates.push(`http://127.0.0.1:${port}`)
    } catch {}
    // An explicitly isolated directory must never fall through to a production client.
    if (!process.env.MUYU_DATA_DIR) {
      const port = integer(process.env.MUYU_PORT || 17890, 'MUYU_PORT')
      for (let i = 0; i < 20 && port + i < 65536; i++) candidates.push(`http://127.0.0.1:${port + i}`)
    }
  }
  for (const base of new Set(candidates)) {
    try {
      const r = await fetch(`${base}/api/health`, { redirect: 'error', signal: AbortSignal.timeout(3000) })
      const h = await r.json()
      if (r.ok && h.ok === true && ['wenqiao-dispatch', 'muyu-dispatch'].includes(h.app)) return base
    } catch {}
  }
  fail('CLIENT_UNAVAILABLE', '未找到文桥桌面客户端。请启动或更新文桥后重试；不会自动启动独立服务或自动重试发布。')
}
function parse(argv) {
  const positional = [], flags = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--')) {
      if (arg === '--help') { positional.push('help'); continue }
      if (flags[arg] !== undefined || !argv[i + 1] || argv[i + 1].startsWith('--')) fail('INVALID_ARGUMENT', `参数 ${arg} 缺少值或重复`)
      flags[arg] = argv[++i]
    } else positional.push(arg)
  }
  return { positional, flags }
}
function command(argv) {
  const { positional: p, flags: f } = parse(argv)
  const [group, action, id] = p
  const spec = (method, endpoint, allowed = [], body) => {
    for (const key of Object.keys(f)) if (!allowed.includes(key)) fail('INVALID_ARGUMENT', `未知参数 ${key}`)
    return { method, endpoint, body, group, action, id }
  }
  const exact = n => { if (p.length !== n) fail('INVALID_ARGUMENT', '命令参数不匹配；运行 help 查看用法') }
  const key = name => { if (!f[name]) fail('INVALID_ARGUMENT', `缺少 ${name}`); return f[name] }
  const rid = () => integer(id, 'ID')
  if (!group || group === 'help') return { help: true }
  if (group === 'status' || group === 'platforms') { exact(1); return spec('GET', group === 'status' ? '/api/health' : '/api/platforms') }
  if (group === 'accounts') {
    if (action === 'list') { exact(2); return spec('GET', '/api/accounts') }
    if (action === 'add') { exact(2); return spec('POST', '/api/accounts', ['--platform', '--note'], { platform: key('--platform'), ...(f['--note'] ? { note: f['--note'] } : {}) }) }
    if (['check', 'wait-login', 'inspect'].includes(action)) {
      exact(3)
      const body = action === 'wait-login' ? { timeoutMs: integer(f['--timeout-ms'] || 180000, 'timeoutMs') } : action === 'inspect' ? { ...(f['--url'] ? { url: f['--url'] } : {}) } : undefined
      return spec('POST', `/api/accounts/${rid()}/${action}`, action === 'wait-login' ? ['--timeout-ms'] : action === 'inspect' ? ['--url'] : [], body)
    }
  }
  if (group === 'articles') {
    if (action === 'list') { exact(2); return spec('GET', `/api/articles${f['--status'] ? `?status=${encodeURIComponent(f['--status'])}` : ''}`, ['--status']) }
    if (action === 'get' || action === 'delete') { exact(3); return spec(action === 'get' ? 'GET' : 'DELETE', `/api/articles/${rid()}`) }
    if (action === 'create' || action === 'update') {
      exact(action === 'create' ? 2 : 3)
      const body = {}
      for (const name of ['title', 'content', 'summary', 'tags', 'status']) if (f[`--${name}`] !== undefined) body[name] = f[`--${name}`]
      if (f['--content-file']) {
        if (f['--content'] !== undefined) fail('INVALID_ARGUMENT', 'content 与 content-file 不能同时指定')
        body.content = fs.readFileSync(f['--content-file'], 'utf8')
      }
      if (f['--cover']) body.coverPath = path.resolve(f['--cover'])
      if (action === 'create' && !body.title?.trim()) fail('INVALID_ARGUMENT', '创建文章需要 --title')
      if (!Object.keys(body).length) fail('INVALID_ARGUMENT', '更新文章至少指定一个字段')
      return spec(action === 'create' ? 'POST' : 'PATCH', action === 'create' ? '/api/articles' : `/api/articles/${rid()}`, ['--title', '--content', '--content-file', '--summary', '--tags', '--cover', '--status'], body)
    }
  }
  if (group === 'distributions') {
    if (action === 'list') {
      exact(2); const q = new URLSearchParams()
      if (f['--article']) q.set('articleId', String(integer(f['--article'], 'articleId')))
      if (f['--status']) q.set('status', f['--status'])
      return spec('GET', `/api/distributions${q.size ? `?${q}` : ''}`, ['--article', '--status'])
    }
    if (action === 'create') {
      exact(2)
      const accountIds = key('--accounts').split(',').map(x => integer(x, 'accountId'))
      if (new Set(accountIds).size !== accountIds.length) fail('INVALID_ARGUMENT', '账号 ID 不得重复')
      const body = { articleId: integer(key('--article'), 'articleId'), accountIds }
      if (f['--scheduled-at']) { body.scheduledAt = integer(f['--scheduled-at'], 'scheduledAt'); if (body.scheduledAt <= Date.now()) fail('INVALID_ARGUMENT', '定时时间必须在未来，单位毫秒') }
      return spec('POST', '/api/distributions', ['--article', '--accounts', '--scheduled-at'], body)
    }
    if (['validate', 'run', 'retry', 'cancel', 'fill'].includes(action)) { exact(3); return spec(action === 'validate' ? 'GET' : 'POST', `/api/distributions/${rid()}/${action}`) }
  }
  fail('INVALID_ARGUMENT', '未知命令；运行 help 查看用法')
}
const HELP = {
  commands: ['status', 'platforms', 'accounts list', 'accounts add --platform KEY [--note TEXT]', 'accounts check ID', 'accounts wait-login ID [--timeout-ms 180000]', 'accounts inspect ID [--url URL]', 'articles list [--status draft|published|archived]', 'articles get ID', 'articles create --title TITLE [--content-file FILE | --content TEXT] [--cover PATH] [--summary TEXT] [--tags CSV]', 'articles update ID [--title TITLE] [--content-file FILE] [--cover PATH] [--summary TEXT] [--tags CSV] [--status STATUS]', 'articles delete ID', 'distributions list [--article ID] [--status STATUS]', 'distributions create --article ID --accounts ID,ID [--scheduled-at MILLISECONDS]', 'distributions validate ID', 'distributions run ID', 'distributions retry ID', 'distributions cancel ID', 'distributions fill ID'],
  notes: ['文桥桌面客户端须先启动。create 会入队，客户端每分钟自动执行到期任务。', 'retry 会重新入队，也可能被调度器执行。超时后查状态，禁止自动重放写请求。', '退出码 0 表示命令执行成功，不代表文章公开发布；检查 data.status 和真实链接。'],
}
async function main() {
  const c = command(process.argv.slice(2))
  if (c.help) return HELP
  const base = await discover()
  const api = async (endpoint, method = 'GET', body) => {
    let r
    try { r = await fetch(base + endpoint, { method, redirect: 'error', ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(600000) }) }
    catch { fail('REQUEST_UNCERTAIN', '连接中断或请求超时。写操作可能已执行，请先查看任务状态，勿直接重试。') }
    let data
    try { data = await r.json() } catch { fail('API_ERROR', '客户端返回非 JSON 数据', { status: r.status }) }
    if (!r.ok || data?.error && !data?.id) fail('API_ERROR', data?.error || `HTTP ${r.status}`, { status: r.status, data })
    return data
  }
  const readyAccount = async id => {
    const account = await api(`/api/accounts/${id}/check`, 'POST')
    if (account.status !== 'online') fail('LOGIN_REQUIRED', '账号未登录，请在文桥窗口扫码后重新检测', account)
  }
  const task = async () => {
    const rows = await api('/api/distributions'); const d = rows.find(x => x.id === Number(c.id))
    if (!d) fail('TASK_NOT_FOUND', '任务不存在')
    return d
  }
  if (c.group === 'distributions' && ['run', 'retry'].includes(c.action)) {
    const d = await task()
    if (c.action === 'run' && d.status !== 'pending') fail('TASK_NOT_PENDING', '只有 pending 任务可执行', d)
    if (c.action === 'retry' && !['failed', 'canceled'].includes(d.status)) fail('TASK_NOT_RETRYABLE', '只有 failed/canceled 任务可重置', d)
    if (c.action === 'run' && d.scheduledAt > Date.now()) fail('NOT_DUE', '定时任务尚未到期', d)
    const check = await api(`/api/distributions/${c.id}/validate`)
    if (!Array.isArray(check.problems) || check.problems.length) fail('VALIDATION_FAILED', '发布前校验未通过', check)
    await readyAccount(d.accountId)
  }
  if (c.group === 'distributions' && c.action === 'create') {
    const preflight = await api('/api/distributions/preflight', 'POST', c.body)
    if (!Array.isArray(preflight.checks) || preflight.checks.some(x => !Array.isArray(x.problems) || x.problems.length)) fail('VALIDATION_FAILED', '入队前校验失败', preflight)
    const warnings = preflight.checks.flatMap(x => (x.warnings || []).map(message => ({ accountId: x.accountId, message })))
    const existing = await api(`/api/distributions?articleId=${c.body.articleId}`)
    for (const id of c.body.accountIds) {
      if (existing.some(x => x.accountId === id && ['pending', 'running', 'success'].includes(x.status))) fail('DUPLICATE_TASK', '已有待执行、执行中或成功任务，请核对后处理', { id })
      await readyAccount(id)
    }
    const data = await api(c.endpoint, c.method, c.body)
    return { tasks: data, warnings, notice: '任务已入队，客户端会自动执行到期任务。' }
  }
  const data = await api(c.endpoint, c.method, c.body)
  if (c.group === 'status') return { ...data, app: 'wenqiao-dispatch' }
  if (c.action === 'run' && data.status === 'failed') fail('TASK_FAILED', data.error || '任务失败，请核对现场后处理', data)
  return data
}
try { console.log(JSON.stringify({ ok: true, data: await main() })) }
catch (e) { console.error(JSON.stringify({ ok: false, error: { code: e.code || 'CLI_ERROR', message: e.message, ...(e.details !== undefined ? { details: e.details } : {}) } })); process.exitCode = 1 }
