const assert = require('node:assert/strict')
const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const root = path.resolve(__dirname, '..')
const cli = path.join(root, 'wenqiao-dispatch/scripts/wenqiao.mjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wenqiao-cli-'))
const calls = []
let online = true, problems = [], taskStatus = 'pending', serviceName = 'wenqiao-dispatch'
const server = http.createServer(async (req, res) => {
  let text = ''; for await (const chunk of req) text += chunk
  calls.push({ method: req.method, url: req.url, body: text ? JSON.parse(text) : undefined, type: req.headers['content-type'] })
  let body = {}
  if (req.url === '/api/health') body = { ok: true, app: serviceName }
  else if (req.url === '/api/platforms') body = [{ key: 'zhihu', rules: { titleMin: 5 } }]
  else if (req.url === '/api/accounts') body = [{ id: 2, platform: 'zhihu' }]
  else if (req.url === '/api/accounts/2/check') body = { id: 2, status: online ? 'online' : 'offline' }
  else if (req.url === '/api/articles/1') body = { id: 1, title: 'CLI 测试文章', content: '正文' }
  else if (req.url === '/api/articles/404') { res.statusCode = 404; body = { error: 'not found' } }
  else if (req.url === '/api/articles' && req.method === 'POST') body = { id: 1, ...JSON.parse(text) }
  else if (req.url === '/api/distributions/preflight') body = { checks: [{ accountId: 2, problems, warnings: [] }] }
  else if (req.url.startsWith('/api/distributions?')) body = []
  else if (req.url === '/api/distributions/3/validate') body = { problems, warnings: [] }
  else if (req.url === '/api/distributions') body = req.method === 'POST' ? [{ id: 3, status: 'pending' }] : [{ id: 3, articleId: 1, accountId: 2, scheduledAt: null, status: taskStatus }]
  else if (req.url === '/api/distributions/3/run') body = { id: 3, status: taskStatus, error: taskStatus === 'failed' ? '需要人工验证码' : null }
  res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(body))
})
let base
function run(args, extra = {}, executable = process.execPath, prefix = [cli]) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [...prefix, ...args], { cwd: tmp, env: { ...process.env, MUYU_DATA_DIR: tmp, MUYU_API: base, ...extra } })
    let out = '', err = ''; child.stdout.on('data', x => out += x); child.stderr.on('data', x => err += x)
    child.on('error', reject); child.on('close', code => resolve({ code, out, err, json: (() => { try { return JSON.parse(out || err) } catch { return null } })() }))
  })
}
;(async () => {
  assert.ok(fs.existsSync(cli), 'CLI entry must exist')
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${server.address().port}`
  const initialStatus = await run(['status']); assert.equal(initialStatus.code, 0, initialStatus.err); assert.equal(initialStatus.json.ok, true)
  serviceName = 'muyu-dispatch'
  const legacyStatus = await run(['status'])
  assert.equal(legacyStatus.code, 0, legacyStatus.err)
  assert.equal(legacyStatus.json.data.app, 'wenqiao-dispatch')
  serviceName = 'wenqiao-dispatch'
  assert.equal((await run(['accounts', 'list'])).json.data[0].id, 2)
  assert.equal((await run(['articles', 'get', '404'])).json.error.code, 'API_ERROR')
  fs.writeFileSync(path.join(tmp, 'body.md'), '# 正文\nUnicode $() `安全`')
  let r = await run(['articles', 'create', '--title', '文章标题', '--content-file', path.join(tmp, 'body.md')])
  assert.equal(r.json.data.content, '# 正文\nUnicode $() `安全`')
  assert.equal((await run(['articles', 'get', '-1'])).json.error.code, 'INVALID_ARGUMENT')
  assert.equal((await run(['accounts', 'list', '--typo', 'x'])).json.error.code, 'INVALID_ARGUMENT')
  r = await run(['distributions', 'validate', '3']); assert.equal(r.code, 0, r.err); assert.deepEqual(r.json.data.problems, [])
  problems = ['缺少封面']; r = await run(['distributions', 'run', '3']); assert.equal(r.json.error.code, 'VALIDATION_FAILED')
  assert.equal(calls.filter(c => c.url.endsWith('/run')).length, 0)
  problems = []; online = false; r = await run(['distributions', 'run', '3']); assert.equal(r.json.error.code, 'LOGIN_REQUIRED')
  online = true; taskStatus = 'failed'; r = await run(['distributions', 'run', '3']); assert.equal(r.json.error.code, 'TASK_NOT_PENDING')
  taskStatus = 'pending'; r = await run(['distributions', 'run', '3']); assert.equal(r.code, 0)
  assert.equal(calls.find(c => c.url.endsWith('/run')).type, undefined)
  taskStatus = 'failed'; r = await run(['distributions', 'create', '--article', '1', '--accounts', '2']); assert.equal(r.code, 0, r.err)
  assert.ok(calls.some(c => c.url === '/api/distributions/preflight'), 'create must preflight before enqueue')
  fs.writeFileSync(path.join(tmp, 'muyu-port.json'), JSON.stringify({ port: server.address().port }))
  assert.equal((await run(['status'], { MUYU_API: '' })).code, 0)
  assert.equal((await run(['status'], { MUYU_API: 'http://example.com' })).json.error.code, 'INVALID_API')
  r = await run(['accounts', 'list'], {}, 'sh', [path.join(root, 'wenqiao-dispatch/scripts/wenqiao.sh')]); assert.equal(r.code, 0, r.err)
  await new Promise(resolve => server.close(resolve))
  r = await run(['status']); assert.equal(r.json.error.code, 'CLIENT_UNAVAILABLE'); assert.notEqual(r.code, 0)
  console.log('PASS CLI routing, file content, validation, login, state, discovery, shell and structured errors')
})().catch(e => { console.error(e); process.exitCode = 1 }).finally(() => server.close())
