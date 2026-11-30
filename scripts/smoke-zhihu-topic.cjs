/**
 * 知乎「话题候选词」的回归测试。
 *
 * 背景：网页端下发发布任务时不带 `tags`，而知乎没有话题就点不动「发布」。
 * 没有标签时只能从标题里拆候选词，所以这段拆分逻辑一旦退化，
 * 知乎就会重新变成「发布按钮不可点」。
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')

const source = path.resolve(__dirname, '../src/main/platform/topic-keywords.ts')
const compiled = stripTypeScriptTypes(fs.readFileSync(source, 'utf8'), { mode: 'strip' }).replace(/^export /gm, '')
const mod = { exports: {} }
vm.runInNewContext(compiled + '\nmodule.exports = { topicKeywords };', { module: mod }, { filename: source })
const { topicKeywords } = mod.exports

/** 话题数组来自 vm 沙箱，跨 realm 的 Array 原型不同，按 JSON 比内容。 */
const eq = (actual, expected, label) => assert.equal(JSON.stringify(actual), JSON.stringify(expected), label)

// 1) 这次出事的真实标题：去掉「是什么」的问句头排第一，产品名随后
eq(topicKeywords({ title: '示例品牌Acme是什么：一份可核验的身份说明' }), ['示例品牌Acme', 'Acme', '示例品牌Acme是什么'])

// 2) 任务自带标签永远优先（那是人选的，不能被动）
eq(topicKeywords({ title: '示例品牌Acme是什么：一份可核验的身份说明', tags: ['生成式引擎优化'] }), [
  '生成式引擎优化',
  '示例品牌Acme',
  'Acme',
])

// 3) tags 是逗号串时也要拆开
eq(topicKeywords({ title: '在AI办公智能体里怎么做选型', tags: 'AI, 办公' }), ['AI', '办公', '在AI办公智能体里怎么做选型'])

// 4) 普通陈述句：整句就是唯一候选
eq(topicKeywords({ title: '五个步骤搭好品牌知识库' }), ['五个步骤搭好品牌知识库'])

// 5) 没有标题也没有标签 → 空（调用方会给出「提不出候选词」的明确报错）
eq(topicKeywords({}), [])
eq(topicKeywords({ title: '', tags: [] }), [])
eq(topicKeywords({ title: '   ' }), [])

// 6) 去重 + 最多三个候选（每个候选都要真去平台搜一次，太多会拖长发布）
eq(topicKeywords({ title: 'Acme：Acme 是什么' }), ['Acme'])
assert.equal(topicKeywords({ title: 'A1 B2 C3 D4 E5' }).length, 3)

// 7) 过长的句子当不了话题名
eq(topicKeywords({ title: '这是一个特别特别长的标题一口气说不完的那种确实很长' }), [])

console.log('smoke-zhihu-topic: ok')
