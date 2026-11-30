/* Offline regression fixtures: no Electron launch, browser, network or database. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const {stripTypeScriptTypes} = require('node:module')
const root = path.resolve(__dirname, '..')
const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
const never = () => new Promise(() => {})
const windows = []
class FakeWindow {
  constructor(options) {
    this.options = options; this.destroyed = false; this.events = []; this.handlers = {}
    const frame = {frames: [], url: 'https://example.test/editor', executeJavaScript: async () => true}
    this.webContents = {
      mainFrame: frame, handlers: {}, scripts: [], executeJavaScript: async script => { this.webContents.scripts.push(script); return '' },
      on: (event, callback) => { (this.webContents.handlers[event] ??= []).push(callback) },
      getURL: () => frame.url, getTitle: () => 'fixture', setUserAgent() {},
      stop: () => this.events.push('stop'), sendInputEvent: () => this.events.push('input'),
      debugger: {sendCommand: async () => ({ok: true})},
    }
    windows.push(this)
  }
  isDestroyed() { return this.destroyed }
  destroy() { this.events.push('destroy'); this.destroyed = true; this.handlers.closed?.() }
  close() { this.destroy() }
  on(event, callback) { this.handlers[event] = callback }
  isVisible() { return false }
  show() { this.events.push('show') }
  focus() { this.events.push('focus') }
  loadURL() { return Promise.resolve() }
}
const electron = {BrowserWindow: FakeWindow, clipboard: {write() {}}}
/** 假定时器：模块里注册的间隔会留在这里，用例可以手动触发一次，不用真的等。 */
const timers = {intervals: []}
const fakeSetInterval = (fn, ms) => {
  const handle = {fn, ms, cleared: false, unref() { return handle }}
  timers.intervals.push(handle)
  return handle
}
const fakeClearInterval = handle => { if (handle) handle.cleared = true }
const cache = new Map()
function load(relative, timer = setTimeout) {
  const file = path.resolve(root, relative)
  const key = file + (timer === setTimeout ? '' : ':fast')
  if (cache.has(key)) return cache.get(key)
  const mod = {exports: {}}; cache.set(key, mod.exports)
  const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), {mode: 'transform'})
  const exports = [...source.matchAll(/export\s+(?:async\s+)?(?:function|class|const)\s+(\w+)/g)].map(match => match[1])
  const code = source.replace(/import\s+\{([^}]+)\}\s+from\s+(['"][^'"]+['"]);?/g, (_, names, from) => `const {${names.replace(/\bas\b/g, ':')}} = require(${from});`)
    .replace(/import\s+(\w+)\s+from\s+(['"][^'"]+['"]);?/g, 'const $1 = require($2);')
    .replace(/export\s+(?=async function|function|class|const)/g, '') + `\nmodule.exports = {${exports.join(',')}};`
  const localRequire = name => {
    if (name === 'electron') return electron
    if (name.startsWith('.')) return load(path.relative(root, path.resolve(path.dirname(file), name + '.ts')), name === './dispatch-runtime' ? setTimeout : timer)
    return require(name)
  }
  vm.runInNewContext(code, {module: mod, exports: mod.exports, require: localRequire, setTimeout: timer, clearTimeout, setInterval: fakeSetInterval, clearInterval: fakeClearInterval, console, process, URL, Buffer}, {filename: file})
  cache.set(key, mod.exports); return mod.exports
}
async function main() {
  assert.ok(fs.existsSync(path.join(root, 'src/main/platform/dispatch-runtime.ts')), 'DispatchRuntime must exist to bound and revoke attempts')
  const {DispatchRuntime} = load('src/main/platform/dispatch-runtime.ts')
  for (const surface of ['navigation', 'main', 'frame', 'debugger']) {
    const raw = new FakeWindow(); const rt = new DispatchRuntime(raw, {timeoutMs: 150, callTimeoutMs: 15})
    if (surface === 'navigation') raw.loadURL = never
    if (surface === 'main') raw.webContents.executeJavaScript = never
    if (surface === 'frame') raw.webContents.mainFrame.executeJavaScript = never
    if (surface === 'debugger') raw.webContents.debugger.sendCommand = never
    await assert.rejects(rt.run(async () => {
      if (surface === 'navigation') await rt.window.loadURL('https://example.test')
      if (surface === 'main') await rt.window.webContents.executeJavaScript('hang')
      if (surface === 'frame') await rt.window.webContents.mainFrame.executeJavaScript('hang')
      if (surface === 'debugger') await rt.window.webContents.debugger.sendCommand('DOM.getDocument')
    }), error => error.code === 'page_timeout', surface)
    assert.deepEqual(raw.events, ['stop', 'destroy']); rt.dispose()
  }
  {
    const raw = new FakeWindow(); const rt = new DispatchRuntime(raw, {timeoutMs: 15})
    await assert.rejects(rt.run(never), error => error.code === 'operation_timeout')
    assert.equal(raw.destroyed, true); rt.dispose()
  }
  {
    const raw = new FakeWindow(); let resolveOld
    raw.webContents.mainFrame.executeJavaScript = () => new Promise(resolve => {resolveOld = resolve})
    const rt = new DispatchRuntime(raw)
    const input = rt.window.webContents.sendInputEvent
    const pending = rt.run(async () => {
      try { await rt.window.webContents.mainFrame.executeJavaScript('old') } catch {}
      input({type: 'mouseDown'})
    })
    rt.stop('cancel fixture')
    assert.equal(raw.destroyed, true, 'stop must synchronously destroy the exact attempt')
    await assert.rejects(pending, error => error.code === 'operation_canceled')
    resolveOld(true); await delay(5)
    assert.equal(raw.events.includes('input'), false, 'late/caught resolution cannot cause input')
    rt.stop(); rt.dispose(); assert.equal(raw.events.filter(x => x === 'destroy').length, 1)
  }
  {
    const raw = new FakeWindow(); const phases = []; let saved = 0
    const rt = new DispatchRuntime(raw, {onPhase: p => phases.push(p), onSubmission: () => {saved++}})
    rt.phase('title'); rt.markSubmission(); rt.markSubmission()
    assert.equal(saved, 1); assert.equal(rt.submitted, true); assert.deepEqual(phases, ['title'])
    rt.dispose(); assert.equal(raw.destroyed, false, 'manual handoff stays alive')
    assert.throws(() => rt.window.webContents.sendInputEvent({}), error => error.code === 'operation_canceled')
    assert.throws(() => rt.markSubmission(), error => error.code === 'operation_canceled')
  }
  {
    const {sessionManager: sm} = load('src/main/platform/session-manager.ts')
    const account = {id: 41, platform: 'csdn'}
    const worker = sm.ensureWorker(account); const login = sm.openLogin(account, 'https://example.test/login')
    const first = sm.createAttemptWindow(account, 'old'); const next = sm.createAttemptWindow(account, 'new')
    assert.notEqual(first, worker); assert.notEqual(first, login); assert.notEqual(first, next)
    assert.equal(first.options.webPreferences.partition, worker.options.webPreferences.partition)
    assert.equal(sm.revealAttemptWindow('old', next), false)
    sm.closeAttemptWindow('old', next); assert.equal(first.destroyed, false)
    new DispatchRuntime(first).stop()
    assert.equal(next.destroyed, false); assert.equal(worker.destroyed, false); assert.equal(login.destroyed, false)
    assert.equal(next.webContents.handlers['did-navigate'], undefined, 'attempt remains untouched before manual handoff')
    assert.equal(sm.revealAttemptWindow('new', next), true)
    assert.equal(sm.revealAttemptWindow('new', next), true, 'repeated handoff remains valid')
    // 地址栏现在是独立的常驻窗口（platform/url-bar.ts，Electron 的 BrowserWindow），
    // 不再往页面里注入 DOM。纯 Node 夹具里没有 Electron，安装是空操作：
    // 这里断言「reveal 不崩、也不改页面」，把原生那部分交给真机验收。
    assert.equal(next.webContents.scripts.length, 0, 'the address bar lives in its own window, not in the page')
    assert.equal(next.webContents.handlers['did-navigate'], undefined, 'reveal does not hook the page anymore')
    sm.destroyAll(); assert.equal(next.destroyed, true)
  }
  {
    const raw = new FakeWindow()
    raw.webContents.getFrame = () => raw.webContents.mainFrame
    raw.webContents.getFrames = async () => [raw.webContents.mainFrame]
    const rt = new DispatchRuntime(raw)
    const returned = rt.window.webContents.getFrame()
    const asyncReturned = await rt.window.webContents.getFrames()
    rt.dispose()
    assert.throws(() => returned.executeJavaScript('late'), e => e.code === 'operation_canceled', 'sync returned frame must remain guarded')
    assert.throws(() => asyncReturned[0].executeJavaScript('late'), e => e.code === 'operation_canceled', 'async returned frame must remain guarded')
  }
  {
    const raw = new FakeWindow(); let resolveOld
    raw.webContents.executeJavaScript = () => new Promise(resolve => {resolveOld = resolve})
    raw.destroy = () => { raw.events.push('destroy-failed'); throw Error('Electron destroy failed') }
    const rt = new DispatchRuntime(raw)
    const pending = rt.run(async () => {
      try { await rt.window.webContents.executeJavaScript('old') } catch {}
      rt.window.webContents.sendInputEvent({})
    })
    rt.stop(); assert.equal(raw.destroyed, false)
    await assert.rejects(pending, e => e.code === 'operation_canceled')
    resolveOld(true); await delay(5)
    assert.equal(raw.events.includes('input'), false, 'failed destruction still revokes automation capability')
    assert.throws(() => rt.assertActive(), e => e.code === 'operation_canceled')
    rt.dispose()
  }
  // Cap executor delays in this VM only; production defaults remain unchanged.
  const fastTimer = (callback, ms, ...args) => setTimeout(callback, Math.min(ms, 12), ...args)
  const executor = load('src/main/platform/executor.ts', fastTimer)
  {
    const raw = new FakeWindow(); raw.webContents.executeJavaScript = never; raw.webContents.mainFrame.executeJavaScript = never
    const start = Date.now()
    await Promise.race([
      (async () => { await executor.pageSnippet(raw); await executor.dumpScene(raw, () => {}, 'hang') })(),
      delay(4000).then(() => { throw new Error('diagnostics must be bounded without runtime') }),
    ])
    assert.ok(Date.now() - start < 3500, 'diagnostics must have main-process bounds without runtime')
  }
  const spec = {key: 'fixture', name: 'fixture', selectors: {title: ['#title'], content: ['#body'], publishButton: ['#publish'], successHint: [], confirmButton: ['#confirm']}, rules: {}}
  function editorFixture(hangStage) {
    const raw = new FakeWindow(); let submitted = false
    const frame = raw.webContents.mainFrame
    frame.executeJavaScript = async code => {
      const helper = code.indexOf('function __fillEditable')
      if (helper !== -1) code = code.slice(code.indexOf('\n}\n', helper) + 3)
      if (hangStage === 'title' && code.includes('const got = String(String(v')) return never()
      // 标签现在走真实键盘（sendInputEvent）而不是在页面里 dispatch 合成事件，
      // 页面侧不再有 "key: 'Enter'" 那段脚本。改为在「查找标签输入框」这一步挂住，
      // 同样能验证「标签环节卡住时整轮超时可控」。
      // 标签现在走真实键盘（sendInputEvent），页面侧不再有 "key: 'Enter'" 那段脚本。
      // 挂住「提交后校验输入框是否被清空」这一步，等价地验证标签环节超时可控。
      if (hangStage === 'tag' && code.includes("return v === ''")) return never()
      if (hangStage === 'postconfirm' && submitted && code.includes('const out = []')) return never()
      if (code.includes('今日发文额度已用完')) return false
      if (code.includes('const hits =')) return ''
      // 「发布」按钮就绪探测（publish-readiness 的探针）：夹具里的按钮一直是可点的。
      // 不显式应答的话它拿到 `true`，会被当成 missing 然后白等满 2 秒预算。
      if (code.includes('aria-disabled') && code.includes('const el = __find(')) return 'ok'
      if (code.includes('const got = String(String(v')) return 'title'
      if (code.includes('el.focus();')) return '0'
      if (code.includes('return String((el.innerText')) return '4'
      if (code.includes('el.click();') && code.includes('#confirm')) submitted = true
      return true
    }
    return raw
  }
  for (const stage of ['title', 'tag', 'postconfirm']) {
    const raw = editorFixture(stage); const rt = new DispatchRuntime(raw, {callTimeoutMs: 15, timeoutMs: 1000})
    const testSpec = {...spec, selectors: {...spec.selectors, tag: ['#tag']}}
    await assert.rejects(rt.run(() => executor.publish(rt.window, testSpec, {title: 'title', content: 'body', tags: ['tag']}, {operation: rt, stepTimeoutMs: 250})), e => e.code === 'page_timeout', stage)
    assert.equal(raw.destroyed, true); rt.dispose()
  }
  {
    const raw = editorFixture(); let persisted = false; let clicks = 0
    const original = raw.webContents.mainFrame.executeJavaScript
    raw.webContents.mainFrame.executeJavaScript = async code => {
      if (code.includes('el.click();') && (code.includes('#publish') || code.includes('#confirm'))) { assert.equal(persisted, true, 'submission persisted before publishing JS'); clicks++ }
      return original(code)
    }
    const rt = new DispatchRuntime(raw, {timeoutMs: 300})
    await rt.run(() => executor.publish(rt.window, spec, {title: 'title', content: 'body', tags: []}, {operation: {assertActive: () => rt.assertActive(), phase: () => {}, markSubmission: () => {persisted = true}}, confirmTimeoutMs: 20}))
    assert.ok(clicks > 0); rt.stop(); rt.dispose()
  }
  {
    const raw = editorFixture(); const original = raw.webContents.mainFrame.executeJavaScript
    raw.webContents.mainFrame.executeJavaScript = async code => {
      if (code.includes('el.click();') && code.includes('#publish')) raw.webContents.mainFrame.url = 'https://example.test/login'
      if (raw.webContents.mainFrame.url.endsWith('/login') && code.includes('return !!__find(["#confirm"])')) return false
      return original(code)
    }
    const rt = new DispatchRuntime(raw, {timeoutMs: 1000})
    await assert.rejects(rt.run(() => executor.publish(rt.window, {...spec, selectors: {...spec.selectors, successHint: ['url:/article/']}}, {title: 'title', content: 'body', tags: []}, {operation: rt, stepTimeoutMs: 30})), /确认弹窗未出现/, 'login redirect is not a positive publication receipt')
    rt.stop(); rt.dispose()
  }
  {
    const raw = editorFixture(); let publishingClicks = 0
    const original = raw.webContents.mainFrame.executeJavaScript
    raw.webContents.mainFrame.executeJavaScript = async code => {
      if (code.includes('el.click();') && code.includes('#publish')) publishingClicks++
      return original(code)
    }
    const rt = new DispatchRuntime(raw, {timeoutMs: 1000})
    await rt.run(() => executor.probePublish(rt.window, spec, {title: 'title', content: 'body', tags: []}, {operation: rt, clicks: 3, waitMs: 1}))
    assert.equal(publishingClicks, 1, 'guarded probe may not repeat an ambiguous publishing action')
    assert.equal(rt.submitted, true); rt.stop(); rt.dispose()
  }
  for (const mode of ['unchanged', 'draft-no-panel', 'draft-panel', 'stale-panel', 'other-platform']) {
    const raw = editorFixture(); let publishingClicks = 0; const logs = []
    raw.webContents.mainFrame.url = 'https://zhuanlan.zhihu.com/write'
    const original = raw.webContents.mainFrame.executeJavaScript
    raw.webContents.mainFrame.executeJavaScript = async code => {
      if (code.includes('const publishingSettingsPanel')) {
        return mode === 'draft-panel'
      }
      if (code.includes('const draftEditor')) {
        // 「编辑器还在不在」这条判据：draft-panel / draft-no-panel 返回 true 表示还在；
        // stale-panel 表示检查期间页面换了地址——这时必须停下，不能再点第二次。
        if (mode === 'stale-panel') raw.webContents.mainFrame.url = 'https://zhuanlan.zhihu.com/write'
        return true
      }
      if (code.includes('el.click();') && code.includes('#publish')) {
        publishingClicks++
        if (mode !== 'unchanged') raw.webContents.mainFrame.url = publishingClicks === 1 ? 'https://zhuanlan.zhihu.com/p/123/edit' : 'https://zhuanlan.zhihu.com/p/123'
      }
      return original(code)
    }
    const rt = new DispatchRuntime(raw, {timeoutMs: 1000})
    const multiSpec = {...spec, key: mode === 'other-platform' ? 'fixture' : 'zhihu', publishClicks: 2, selectors: {...spec.selectors, confirmButton: [], draftHint: ['url:/edit', 'url:/write'], successHint: ['url:zhuanlan.zhihu.com/p/']}}
    const work = rt.run(() => executor.publish(rt.window, multiSpec, {title: 'title', content: 'body', tags: []}, {operation: rt, stepTimeoutMs: 30, onLog: m => logs.push(m)}))
    if (mode === 'draft-panel' || mode === 'draft-no-panel') {
      // 设置面板只是旁证：它在不在都能发完第二次点击，区别只在日志里说没说一句。
      await work
      assert.equal(publishingClicks, 2, `${mode}: a draft page with a live editor may complete the explicit second stage`)
      assert.equal(logs.some(m => m.includes('没看到发布设置面板')), mode === 'draft-no-panel', `${mode}: the settings panel is advisory, not a gate`)
    } else {
      await assert.rejects(work, /已不在草稿编辑态/, mode)
      assert.equal(publishingClicks, 1, 'ambiguous first click may not be resubmitted')
    }
    rt.stop(); rt.dispose()
  }
  {
    const raw = editorFixture(); let quota = false; let childReads = 0
    const original = raw.webContents.mainFrame.executeJavaScript
    raw.webContents.mainFrame.executeJavaScript = async code => {
      if (code.includes('el.click();') && code.includes('#confirm')) {
        setTimeout(() => { quota = true }, 5)
        raw.webContents.mainFrame.frames = [{frames: [], executeJavaScript() {childReads++; return never()}}]
      }
      return original(code)
    }
    raw.webContents.executeJavaScript = async code => {
      if (code.includes('今日发文额度已用完')) return quota
      if (code.includes('editor.setData')) return 4
      if (code.includes('globalThis.CKEDITOR')) return 'stable-editor'
      return ''
    }
    const rt = new DispatchRuntime(raw, {timeoutMs: 3000, callTimeoutMs: 50})
    await assert.rejects(rt.run(() => executor.publish(rt.window, {...spec, key: 'csdn'}, {title: 'title', content: 'body', tags: []}, {operation: rt, stepTimeoutMs: 1500})), e => e.code === 'quota_exceeded')
    assert.equal(rt.submitted, true); assert.equal(childReads, 0, 'main quota rejection must precede child diagnostics')
    rt.stop(); rt.dispose()
  }
  {
    assert.equal(typeof executor.assertNoCsdnQuota, 'function')
    const visible = {textContent: '今日发文额度已用完', parentElement: null, childNodes: [], getBoundingClientRect: () => ({width: 20, height: 10})}
    const hidden = {...visible, hiddenFixture: true}
    for (const node of [visible, hidden, {...visible, textContent: '帮助文档：今日发文额度已用完怎么办'}]) {
      const raw = new FakeWindow(); let childReads = 0
      raw.webContents.mainFrame.frames = [{frames: [], executeJavaScript() {childReads++;return never()}}]
      raw.webContents.executeJavaScript = code => Promise.resolve(vm.runInNewContext(code, {document: {querySelectorAll: () => [node]}, getComputedStyle: n => ({display: n.hiddenFixture ? 'none' : 'block', visibility: 'visible', opacity: '1'})}))
      if (node === visible) await assert.rejects(executor.assertNoCsdnQuota(raw, {key:'csdn'}), e => e.code === 'quota_exceeded')
      else await executor.assertNoCsdnQuota(raw, {key:'csdn'})
      assert.equal(childReads, 0, 'quota must not visit potentially hanging editor iframe')
    }
  }
  console.log('Dispatch runtime: bounds, revocation, handoff, window identity, executor hangs, submission and exact visible quota PASS')
}
main().catch(error => {console.error(error); process.exitCode = 1})
