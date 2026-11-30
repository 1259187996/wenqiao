'use strict'
// Disposable offline DOM + real transformed renderer modules. Never starts an app server.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm')
const React = require('react'), domino = require('@mixmark-io/domino')
const { createRoot } = require('react-dom/client')
const assert = require('node:assert/strict')
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const renderer = path.resolve(__dirname, '../src/renderer/src')
const sourceCache = new Map()
async function fixture(t, entry, { stubs = {}, navigation = false, storage = {}, confirm = () => true, props = {} } = {}) {
  const window = domino.createWindow('<div id="root"></div>')
  window.confirm = confirm
  window.localStorage = { getItem: key => storage[key] ?? null, setItem: (key, value) => { storage[key] = value }, removeItem: key => { delete storage[key] } }
  globalThis.window = window; globalThis.document = window.document
  const modules = new Map()
  const { transformWithOxc } = await import('vite')
  const defaults = { 'lib/api': { isPreviewMode: false, call: async () => ({ configured: false }) } }
  async function load(file) {
    const key = path.relative(renderer, file).replace(/\.(tsx?|css)$/, '')
    if (Object.hasOwn(stubs, key)) return stubs[key]
    if (Object.hasOwn(defaults, key)) return defaults[key]
    if (file.endsWith('.css')) return {}
    if (modules.has(file)) return modules.get(file)
    const exports = {}
    const pendingModule = (async () => {
    let code = sourceCache.get(file)
    if (!code) { code = (await transformWithOxc(fs.readFileSync(file, 'utf8'), file, { jsx: { runtime: 'automatic' } })).code; sourceCache.set(file, code) }
    const imports = {}, tasks = []
    code = code.replace(/^import\s+["'][^"']+["'];?$/gm, '').replace(/^import\s+([^;]*?)\s+from\s+["']([^"']+)["'];?$/gm, (_, binding, name) => {
      tasks.push((async () => {
        if (!name.startsWith('.')) imports[name] = require(name)
        else { let target = path.resolve(path.dirname(file), name); if (!path.extname(target)) target += fs.existsSync(target + '.tsx') ? '.tsx' : '.ts'; imports[name] = await load(target) }
      })())
      if (binding.startsWith('{')) return `const ${binding.replace(/\bas\b/g, ':')} = imports[${JSON.stringify(name)}];`
      if (binding.startsWith('* as ')) return `const ${binding.slice(5)} = imports[${JSON.stringify(name)}];`
      return `const ${binding} = imports[${JSON.stringify(name)}].default;`
    }).replace(/^import\s+["'][^"']+["'];?$/gm, '')
    const names = []
    code = code.replace(/export default function (\w+)/g, (_, name) => { names.push(['default', name]); return `function ${name}` })
      .replace(/export (const|let|function|class) (\w+)/g, (_, kind, name) => { names.push([name, name]); return `${kind} ${name}` })
      .replace(/export\s*\{([^}]+)\};?/g, (_, list) => list.split(',').map(part => { const [name, alias] = part.trim().split(/\s+as\s+/); return `exports.${alias || name} = ${name};` }).join('\n'))
    await Promise.all(tasks)
    vm.runInNewContext(code + '\n' + names.map(([key, name]) => `exports.${key} = ${name};`).join('\n'), { imports, exports, window, document: window.document, URL, console, crypto: { randomUUID: () => 'fixture-' + Math.random().toString(16).slice(2) }, setTimeout, clearTimeout }, { filename: file })
    return exports
    })()
    modules.set(file, pendingModule)
    return pendingModule
  }
  const { default: Component } = await load(path.resolve(renderer, entry))
  const nav = navigation ? await load(path.resolve(renderer, 'lib/navigation.tsx')) : null
  let guard = null
  function NavigationProbe({ children }) { guard = nav.useNavigation(); return children }
  const element = props => nav ? React.createElement(nav.NavigationProvider, null, React.createElement(NavigationProbe, null, React.createElement(Component, props))) : React.createElement(Component, props)
  const container = window.document.getElementById('root'), root = createRoot(container)
  await React.act(async () => root.render(element(props)))
  t.after(async () => { await React.act(async () => root.unmount()) })
  const h = { window, container, storage, text: () => container.textContent, buttons: label => Array.from(container.querySelectorAll('button')).filter(button => button.textContent === label) }
  h.click = async (label, index = 0) => { const button = h.buttons(label)[index]; assert.ok(button, `button exists: ${label}`); assert.equal(button.disabled, false); await React.act(async () => { const event = window.document.createEvent('MouseEvents'); event.initEvent('click', true, true); button.dispatchEvent(event) }) }
  h.fieldValue = selector => { const field = container.querySelector(selector); if (field.tagName === 'SELECT') { const key = Object.keys(field).find(key => key.startsWith('__reactProps$')); return String(field[key].value) } return field.value }
  h.change = async (selector, value) => { const element = container.querySelector(selector); assert.ok(element, `field exists: ${selector}`); const key = Object.keys(element).find(key => key.startsWith('__reactProps$')); await React.act(async () => element[key].onChange({ target: { value, checked: value } })) }
  h.complete = async (pending, value, reject = false) => { await React.act(async () => pending[reject ? 'reject' : 'resolve'](value)) }
  h.render = async props => { await React.act(async () => root.render(element(props))) }
  h.navigate = async action => { await React.act(async () => guard.request(action)) }
  return h
}
const deferred = () => { let resolve, reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
module.exports = { fixture, deferred, React }
