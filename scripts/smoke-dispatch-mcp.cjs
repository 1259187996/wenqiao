'use strict'
// Offline MCP registration/validation/HTTP forwarding tests; all fetches are synthetic.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { test } = require('node:test')
const { z } = require('zod')
async function harness() {
  const tools = new Map(), requests = []
  const source = fs.readFileSync(require('node:path').join(__dirname,'../mcp/server.mjs'),'utf8')
    .replace(/^#!.*\r?\n/, '').replace(/^import .*\r?\n/gm, '').split('// ---------------- 启动 ----------------')[0]
  const context = vm.createContext({ z, fs:{}, os:{}, path:{}, process:{env:{MUYU_API:'http://offline.invalid'},platform:'offline'}, URLSearchParams,
    McpServer: class { registerTool(name, config, handler) { tools.set(name,{...config,handler}) } },
    fetch: async (url, init) => { requests.push({url,...init}); return {ok:true,text:async()=>JSON.stringify({ok:true,id:5,status:'needs_review'})} },
  })
  vm.runInContext(source,context)
  return { tools, requests, invoke:async (name,args) => { const tool=tools.get(name); assert.ok(tool,`tool exists: ${name}`); return tool.handler(tool.inputSchema.parse(args)) } }
}
test('MCP lists every durable state', async () => {
  const h=await harness()
  for (const status of ['pending','running','awaiting_manual','needs_review','success','failed','canceled']) assert.equal(h.tools.get('list_distributions').inputSchema.parse({status}).status,status)
})
test('MCP retry forwards acknowledgment only when explicitly supplied', async () => {
  const h=await harness(); await h.invoke('retry_distribution',{id:5,duplicateRiskAcknowledged:true})
  assert.deepEqual(JSON.parse(h.requests[0].body),{duplicateRiskAcknowledged:true})
  await h.invoke('retry_distribution',{id:5})
  assert.notEqual(h.requests[1].body && JSON.parse(h.requests[1].body).duplicateRiskAcknowledged,true)
})
test('MCP confirmation requires literal true and exact nonempty attempt token', async () => {
  const h=await harness(), tool=h.tools.get('confirm_manual_distribution'); assert.ok(tool)
  for (const input of [{id:5,outcome:'success'}, {id:5,attemptId:'x',confirmed:false,outcome:'success'}, {id:5,attemptId:'',confirmed:true,outcome:'success'}]) assert.equal(tool.inputSchema.safeParse(input).success,false)
  await h.invoke('confirm_manual_distribution',{id:5,attemptId:' exact-token ',confirmed:true,outcome:'success',url:'https://zhuanlan.zhihu.com/p/123',publishedAt:1000})
  assert.ok(h.requests[0].url.endsWith('/5/confirm-manual'))
  assert.deepEqual(JSON.parse(h.requests[0].body),{attemptId:' exact-token ',confirmed:true,outcome:'success',url:'https://zhuanlan.zhihu.com/p/123',publishedAt:1000})
})
test('MCP reopen forwards exact token without fill/run, and cancellation exposes authoritative state', async () => {
  const h=await harness(); await h.invoke('reopen_manual_distribution',{id:5,attemptId:' exact-token '})
  assert.ok(h.requests[0].url.endsWith('/5/reopen-manual')); assert.equal(JSON.parse(h.requests[0].body).attemptId,' exact-token ')
  const result=await h.invoke('cancel_distribution',{id:5}); assert.equal(JSON.parse(result.content[0].text).status,'needs_review')
})
