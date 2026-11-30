const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')

const root = path.resolve(__dirname, '..')
const file = path.join(root, 'src/renderer/src/lib/published-content-access.ts')
assert.ok(fs.existsSync(file), 'published content needs explicit access guidance, separate from platform publication status')
const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8')).replace(/^export /gm, '')
const exportsForTest = {}
vm.runInNewContext(source + '\nexports.contentAccessHint = contentAccessHint', { exports: exportsForTest })
const { contentAccessHint } = exportsForTest

for (const status of ['仅我可见', '已发布（仅自己可见）', '私密']) {
  const hint = contentAccessHint(status)
  assert.equal(hint.label, '仅自己可见', status)
  assert.equal(hint.tone, 'restricted', status)
  assert.match(hint.detail, /其他人.*无法访问/, status)
}
for (const status of ['粉丝可见', '仅好友可见', '不公开']) {
  assert.equal(contentAccessHint(status).label, '访问范围受限', status)
}
for (const status of ['已下架', '审核未通过', '已删除']) {
  assert.equal(contentAccessHint(status).label, '可能无法访问', status)
}
for (const status of ['审核中', '待审核', '草稿']) {
  assert.equal(contentAccessHint(status).label, '尚未确认发布', status)
}
// Never interpret publication, a numeric status, generated content, or missing metadata
// as proof of either public accessibility or a particular platform restriction.
for (const status of ['已发布', '发布成功', '由文章生成', '15', '40', '未知', '', null, undefined]) {
  const hint = contentAccessHint(status)
  assert.equal(hint.label, '公开访问未验证', String(status))
  assert.equal(hint.tone, 'unknown', String(status))
  assert.match(hint.detail, /不代表所有人可访问/)
}
const component = fs.readFileSync(path.join(root, 'src/renderer/src/pages/PublishedContent.tsx'), 'utf8')
assert.doesNotMatch(component, /contentAccessHint|published-access-(?:notice|hint|detail)|access\.detail/, 'remove banner, row guidance and tooltip wiring')
assert.doesNotMatch(component, /公开访问未验证|不代表所有人可访问|访问提示|尝试打开原文/, 'remove verbose access copy')
assert.match(component, /item\.platformStatus \|\| '未提供'/, 'retain original platform status')
assert.match(component, /<th>平台状态<\/th>/, 'use a concise native-status heading')
assert.equal((component.match(/打开原文/g) || []).length, 3, 'desktop, preview and failure message retain original-link actions')
assert.match(component, /originalUrl\(item\.url, account\.platform\)/, 'keep safe original-link validation')
console.log('PASS native platform status and safe links retained; banner, repeated access guidance and tooltips removed')
