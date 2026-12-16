'use strict'
// Offline React + VM contract tests only. No live API, browser, Electron or database.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { test } = require('node:test')
const React = require('react')
const jsx = require('react/jsx-runtime')
const domino = require('@mixmark-io/domino')
const { createRoot } = require('react-dom/client')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8')
let compiled
async function code() {
  if (!compiled) {
    const { transformWithOxc } = await import('vite')
    compiled = (await transformWithOxc(read('src/renderer/src/pages/Dispatch.tsx'), 'Dispatch.tsx', { jsx: { runtime: 'automatic' } })).code
      .replace(/^import[\s\S]*?;\n/gm, '').replace(/export default function Dispatch/g, 'function Dispatch') + '\nglobalThis.DispatchUnderTest = Dispatch; globalThis.AppDispatchUnderTest = Dispatch;'
  }
  return compiled
}
const row = patch => ({ id: 5, articleId: 1, accountId: 9, platform: 'zhihu', status: 'pending', attemptId: 'exact-token-from-row', accountNickname: 'Snapshot account', accountNote: 'Snapshot note', mode: 'auto', phase: '正在填充', startedAt: Date.now() - 12000, finishedAt: null, deadlineAt: Date.now() + 60000, submissionDisposition: 'not_sent', resultSource: null, ...patch })
const deferred = () => { let resolve, reject; const promise = new Promise((a,b) => { resolve=a; reject=b }); return {promise,resolve,reject} }
async function mount(t, initial = row()) {
  const window = domino.createWindow('<div id="root"></div>')
  globalThis.window = window; globalThis.document = window.document
  const h = { calls: [], rows: [initial], override: () => undefined }
  const call = (channel, ...args) => {
    h.calls.push({ channel, args })
    const override = h.override(channel, ...args)
    if (override !== undefined) return override
    if (channel === 'articles:list') return Promise.resolve([{id: 1, title: 'Offline article'}])
    if (channel === 'accounts:list') return Promise.resolve([{id: 9, nickname: 'Live account', note: 'Live note'}])
    if (channel === 'meta:platforms') return Promise.resolve([{key: 'zhihu', name: '知乎'}])
    if (channel === 'dispatch:list') return Promise.resolve(h.rows)
    return Promise.resolve(h.rows[0])
  }
  const MockIcon = () => null
  const MockButton = ({ children, icon, suffix, loading, theme, variant, size, shape, ...props }) =>
    React.createElement('button', { type: 'button', ...props }, children)
  const MockTag = ({ children }) => React.createElement('span', null, children)
  const MockAlert = ({ title, message }) => React.createElement('div', null, title, message)
  const MockDialog = ({ visible, header, footer, children }) =>
    visible ? React.createElement('div', { role: 'dialog' }, React.createElement('h2', null, header), children, footer) : null
  const MockEmpty = ({ description, action }) => React.createElement('div', null, description, action)
  const MockSkeleton = () => React.createElement('div', null)
  const ContentPageHeader = ({ title, subtitle, actions, metrics }) =>
    React.createElement('header', null, React.createElement('h1', null, title), subtitle, actions, metrics?.map(m => React.createElement('span', { key: m.label }, m.label, m.value)))
  const ContentCard = ({ title, subtitle, extra, children }) =>
    React.createElement('section', null, title, subtitle, extra, children)
  const PlatformMark = () => null
  const context = vm.createContext({
    ...React,
    _jsx: jsx.jsx,
    _jsxs: jsx.jsxs,
    _Fragment: jsx.Fragment,
    call,
    setInterval: callback => { h.poll = callback; return 1 },
    clearInterval() {},
    console,
    URL,
    Alert: MockAlert,
    Button: MockButton,
    Dialog: MockDialog,
    Empty: MockEmpty,
    Skeleton: MockSkeleton,
    Tag: MockTag,
    ContentPageHeader,
    ContentCard,
    PlatformMark,
    IconArrowLeft: MockIcon,
    IconExternalLink: MockIcon,
    IconPlayerPlay: MockIcon,
    IconPlus: MockIcon,
    IconRefresh: MockIcon,
    IconSend: MockIcon,
  })
  vm.runInContext(await code(), context)
  const container = window.document.getElementById('root'), root = createRoot(container)
  await React.act(async () => root.render(React.createElement(context.DispatchUnderTest)))
  t.after(async () => { await React.act(async () => root.unmount()) })
  h.text = () => container.textContent
  h.buttons = label => Array.from(container.querySelectorAll('button')).filter(button => button.textContent === label)
  h.click = async label => {
    const button = h.buttons(label)[0]; assert.ok(button, `button exists: ${label}`); assert.equal(button.disabled, false, `button enabled: ${label}`)
    await React.act(async () => { const event = window.document.createEvent('MouseEvents'); event.initEvent('click', true, true); button.dispatchEvent(event) })
  }
  h.change = async (name, value, checked) => {
    const input = container.querySelector(`[name="${name}"]`); assert.ok(input, `input exists: ${name}`)
    const key = Object.keys(input).find(key => key.startsWith('__reactProps$'))
    await React.act(async () => input[key].onChange({ target: { value, checked } }))
  }
  h.pollNow = async () => { await React.act(async () => h.poll()) }
  h.complete = async (pending, value, reject = false) => { await React.act(async () => pending[reject ? 'reject' : 'resolve'](value)) }
  return h
}

test('history shows separate account snapshots, stable id, phase, duration and manual provenance', async t => {
  const h = await mount(t, row({status:'success', resultSource:'manual_confirmed'}))
  for (const text of ['账号', 'Snapshot account', 'Snapshot note', '#9', '正在填充', '开始', '耗时', '人工确认']) assert.ok(h.text().includes(text), text)
  assert.ok(!h.text().includes('Live account'))
})
test('deleted and legacy accounts remain identifiable', async t => {
  const h = await mount(t, row({accountId: 999, accountNickname: null, accountNote: null}))
  assert.ok(h.text().includes('#999')); assert.ok(h.text().includes('账号已删除'))
})
test('running stop remains usable while the run promise is pending', async t => {
  const h = await mount(t), pending = deferred()
  h.override = channel => channel === 'dispatch:run' ? pending.promise : undefined
  await h.click('执行')
  h.rows = [row({status: 'running'})]; await h.pollNow()
  await h.click('停止'); assert.ok(h.text().includes('不会撤回'))
  await h.click('确认停止')
  assert.equal(h.calls.filter(c => c.channel === 'dispatch:cancel').length, 1)
  await h.complete(pending, row({status:'canceled'}))
})
for (const status of ['awaiting_manual','needs_review']) test(`legacy ${status} can independently stop and close the existing handoff`, async t => {
  const h = await mount(t,row({status})), reopening = deferred()
  h.override = channel => {
    if (channel === 'dispatch:reopenManual') return reopening.promise
    if (channel === 'dispatch:cancel') { h.rows=[row({status:status==='awaiting_manual'?'needs_review':'canceled'})]; return Promise.resolve(h.rows[0]) }
  }
  await h.click('打开人工窗口')
  await h.click('停止'); assert.ok(h.text().includes('不会撤回'))
  await h.click('确认停止')
  assert.equal(h.calls.filter(c=>c.channel==='dispatch:cancel').length,1)
  assert.ok(h.text().includes(status==='awaiting_manual'?'结果待核对':'已取消'))
  await h.complete(reopening,h.rows[0])
})
test('default Dispatch is the global surface with every action available', async t => {
  const h = await mount(t)
  for (const label of ['发布新文章', '立即执行到期任务']) assert.equal(h.buttons(label).length, 1, label)
  assert.ok(h.text().includes('发布记录'))
})

test('needs_review retry requires a distinct explicit risk acknowledgment', async t => {
  const h = await mount(t, row({status:'needs_review', submissionDisposition:'possibly_sent'}))
  await h.click('重试')
  assert.equal(h.calls.filter(c => c.channel === 'dispatch:retry').length, 0)
  assert.equal(h.buttons('确认重试')[0].disabled, true)
  await h.change('duplicateRiskAcknowledged', '', true); await h.click('确认重试')
  const request = h.calls.find(c => c.channel === 'dispatch:retry')
  assert.equal(request.args[1].duplicateRiskAcknowledged, true)
})
test('possibly-sent failed rows cannot bypass retry risk via fill', async t => {
  const h = await mount(t, row({status:'failed', submissionDisposition:'possibly_sent'}))
  assert.equal(h.buttons('填充后人工发').length, 0)
  await h.click('重试'); assert.equal(h.buttons('确认重试')[0].disabled, true)
})
test('manual reopen uses exact token and never runs or fills', async t => {
  const h = await mount(t, row({status:'awaiting_manual'}))
  await h.click('打开人工窗口')
  assert.equal(h.calls.find(c => c.channel === 'dispatch:reopenManual').args[1], 'exact-token-from-row')
  assert.equal(h.calls.filter(c => ['dispatch:run','dispatch:fill','dispatch:confirmManual'].includes(c.channel)).length, 0)
})
test('manual confirmation is explicit and binds original token despite polling', async t => {
  const h = await mount(t, row({status:'needs_review'}))
  await h.click('确认结果')
  assert.equal(h.buttons('保存确认结果')[0].disabled, true)
  await h.change('outcome', 'success'); await h.change('publishedAt', '2026-01-02T10:30'); 
  h.rows = [row({status:'needs_review', attemptId:'new-token-after-dialog'})]; await h.pollNow()
  await h.click('保存确认结果')
  const request = h.calls.find(c => c.channel === 'dispatch:confirmManual')
  assert.equal(request.args[1].attemptId, 'exact-token-from-row'); assert.equal(request.args[1].confirmed, true)
  assert.equal(request.args[1].outcome, 'success'); assert.ok(request.args[1].publishedAt > 0)
})
test('verification offers a candidate without confirming publication', async t => {
  const h = await mount(t, row({status:'needs_review'}))
  const pending = deferred()
  h.override = channel => channel === 'dispatch:verifyManual' ? pending.promise : undefined
  await h.click('确认结果')
  await h.click('检查平台发布结果')
  await h.change('outcome', 'success')
  await h.change('url', 'https://example.com/manual')
  await h.complete(pending, {kind:'found', message:'请核对平台文章', url:'https://zhuanlan.zhihu.com/p/123'})
  assert.ok(h.text().includes('请核对平台文章'))
  assert.equal(document.querySelector('[name="url"]').value, 'https://example.com/manual')
  assert.equal(h.calls.filter(c => c.channel === 'dispatch:confirmManual').length, 0)
  assert.deepEqual(h.calls.find(c => c.channel === 'dispatch:verifyManual').args, [5, 'exact-token-from-row'])
})
test('manual handoff never claims successful publication before explicit confirmation', async t => {
  const h = await mount(t, row({status:'awaiting_manual', instruction:'请在平台核对并发布'}))
  assert.ok(h.text().includes('待人工完成')); assert.ok(h.text().includes('请在平台核对并发布'))
  assert.equal(h.calls.filter(c => c.channel === 'dispatch:confirmManual').length, 0)
})
test('row errors and polling errors are rendered and do not reject unhandled', async t => {
  const h = await mount(t, row({status:'awaiting_manual'}))
  h.override = channel => channel === 'dispatch:reopenManual' ? Promise.reject(new Error('original window lost')) : undefined
  await h.click('打开人工窗口'); assert.ok(h.text().includes('original window lost'))
  h.override = channel => channel === 'dispatch:list' ? Promise.reject(new Error('offline refresh failed')) : undefined
  await h.pollNow(); assert.ok(h.text().includes('offline refresh failed'))
})
test('global due action errors are caught', async t => {
  const h = await mount(t)
  h.override = channel => channel === 'dispatch:runDue' ? Promise.reject(new Error('offline due failed')) : undefined
  await h.click('立即执行到期任务'); assert.ok(h.text().includes('offline due failed'))
})

test('legacy rows fall back to live account nickname and note without losing stable id', async t => {
  const h = await mount(t, row({accountNickname:null, accountNote:null}))
  for (const text of ['Live account','Live note','#9']) assert.ok(h.text().includes(text), text)
})
test('row action disables duplicate execution but stop adopts authoritative needs_review', async t => {
  const h = await mount(t), pending = deferred()
  h.override = channel => {
    if (channel === 'dispatch:run') return pending.promise
    if (channel === 'dispatch:cancel') { h.rows = [row({status:'needs_review', submissionDisposition:'possibly_sent'})]; return Promise.resolve(h.rows[0]) }
  }
  await h.click('执行')
  assert.equal(h.buttons('执行')[0].disabled,true); assert.equal(h.buttons('填充后人工发')[0].disabled,true)
  h.rows = [row({status:'running'})]; await h.pollNow()
  await h.click('停止'); await h.click('确认停止')
  assert.ok(h.text().includes('结果待核对')); assert.ok(!h.text().includes('已取消'))
  await h.complete(pending, h.rows[0])
})
for (const outcome of ['failed','canceled']) test(`manual ${outcome} requires explicit outcome and does not invent a published URL or time`, async t => {
  const h = await mount(t, row({status:'awaiting_manual'}))
  await h.click('确认结果')
  // 还没选结果时不能提交
  assert.equal(h.buttons('保存确认结果')[0].disabled,true)
  await h.change('outcome',outcome)
  // 「我已在平台核对」复选框已经去掉：选了结果就能提交，confirmed 由组件固定为 true
  assert.equal(h.buttons('保存确认结果')[0].disabled,false)
  await h.click('保存确认结果')
  const confirmation=h.calls.find(c=>c.channel==='dispatch:confirmManual').args[1]
  assert.equal(confirmation.attemptId,'exact-token-from-row'); assert.equal(confirmation.confirmed,true)
  assert.equal(confirmation.outcome,outcome)
  assert.ok(!('url' in confirmation)); assert.ok(!('publishedAt' in confirmation))
})

test('HTTP consumer routes forward options, tokens, explicit confirmation and authoritative cancellation row', async () => {
  const { transformWithOxc } = await import('vite')
  const code = (await transformWithOxc(read('src/renderer/src/lib/api.ts'), 'api.ts')).code.replace(/export /g, '') + '\nglobalThis.invoke = call;'
  const requests = [], authoritative = row({status:'needs_review'})
  const context = vm.createContext({ window:{}, URLSearchParams, fetch:async (url,init) => { requests.push({url,...init}); return {ok:true,text:async()=>JSON.stringify({ok:true,...authoritative})} } })
  vm.runInContext(code, context)
  await context.invoke('dispatch:retry', 5, {duplicateRiskAcknowledged:true})
  await context.invoke('dispatch:confirmManual', 5, {attemptId:' token unchanged ',confirmed:true,outcome:'success'})
  await context.invoke('dispatch:reopenManual', 5, ' token unchanged ')
  const canceled = await context.invoke('dispatch:cancel', 5)
  assert.equal(canceled.status,'needs_review')
  assert.deepEqual(requests.slice(0,3).map(r=>[r.url,JSON.parse(r.body)]), [
    ['/api/distributions/5/retry',{duplicateRiskAcknowledged:true}],
    ['/api/distributions/5/confirm-manual',{attemptId:' token unchanged ',confirmed:true,outcome:'success'}],
    ['/api/distributions/5/reopen-manual',{attemptId:' token unchanged '}],
  ])
})

async function geoClassifier() {
  const { transformWithOxc } = await import('vite')
  const code = (await transformWithOxc(read('src/main/hub/errors.ts'), 'errors.ts')).code
    .replace(/^import[^;]+;\n/gm, '').replace(/export /g, '') + '\nglobalThis.classifier = classifyDispatchFailure;'
  const context = vm.createContext({ console })
  vm.runInContext(code, context)
  return context.classifier
}
for (const status of ['awaiting_manual', 'needs_review', 'canceled', 'pending', 'running']) test(`dispatch ${status} cannot become automatically retryable from error wording`, async () => {
  const classify = await geoClassifier()
  for (const submissionDisposition of ['not_sent', 'possibly_sent', undefined]) {
    const result = classify({status, submissionDisposition, error:'未登录，未找到 selector'})
    assert.equal(result.status, 'uncertain')
    assert.notEqual(result.requestDisposition, 'not_sent')
  }
})
test('dispatch durable failed mapping respects possibly-sent and missing disposition', async () => {
  const classify = await geoClassifier()
  for (const submissionDisposition of ['possibly_sent', undefined, 'future_unknown_state']) {
    const result = classify({status:'failed', submissionDisposition, error:'未登录'})
    assert.equal(result.status, 'uncertain'); assert.equal(result.requestDisposition, 'unknown')
  }
  const safe = classify({status:'failed', submissionDisposition:'not_sent', error:'未登录'})
  assert.equal(safe.status, 'failed'); assert.equal(safe.requestDisposition, 'not_sent')
})
