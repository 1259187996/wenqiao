const assert = require('node:assert/strict')
const fs = require('node:fs')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')
const file = 'src/main/platform/published-content-social.ts'
assert.ok(fs.existsSync(file), 'social metadata adapter must exist')
let src=stripTypeScriptTypes(fs.readFileSync(file,'utf8'),{mode:'strip'}).replace(/^import type .*$/mg,'').replace(/export (const|function|async function)/g,'$1')
const ctx={URL,console,setTimeout,clearTimeout};vm.createContext(ctx);vm.runInContext(src+'\nthis.api={normalizeWechatContentPage,normalizeXhsContentPage,readSocialContentPage,SOCIAL_CONTENT_HOMES};',ctx)
const {normalizeWechatContentPage:mp,normalizeXhsContentPage:xhs}=ctx.api
const clean=x=>JSON.parse(JSON.stringify(x))
const entry=(id,title,link,time)=>({publish_info:JSON.stringify({msgid:id,sent_info:{time},appmsgex:[{aid:String(id)+'_1',appmsgid:id,itemidx:1,title,link,create_time:1700000000,update_time:1800000000}]})})
const raw={base_resp:{ret:0},publish_page:JSON.stringify({total_count:2,publish_list:[entry(2247483641,'Private','https://mp.weixin.qq.com/s/private',1793093043),entry(2247483642,'Unknown time','https://mp.weixin.qq.com/s/next',undefined)]}),visible:[{url:'https://mp.weixin.qq.com/s/private',status:'已发表 · 仅自己可见',contentType:'图文'},{url:'https://mp.weixin.qq.com/s/next',status:'已发表',contentType:'图文'}]}
const p=clean(mp(raw,'0:0'));assert.equal(p.items.length,2);assert.equal(p.items[0].externalId,'2247483641_1');assert.equal(p.items[0].platformStatus,'已发表 · 仅自己可见');assert.equal(p.items[0].publishedAt,1793093043000);assert.equal(p.items[1].publishedAt,null);assert.equal(p.nextCursor,null)
assert.throws(()=>mp({...raw,base_resp:{ret:200003}},'0:0'),/登录|读取/)
assert.throws(()=>mp({...raw,publish_page:'{}'},'0:0'),/结构/)
assert.throws(()=>mp({...raw,visible:[]},'0:0'),/状态|列表/)
assert.deepEqual(clean(mp({base_resp:{ret:0},publish_page:JSON.stringify({total_count:0,publish_list:[]}),visible:[]},'0:0')),{items:[],nextCursor:null})
const missingLink={base_resp:{ret:0},publish_page:JSON.stringify({total_count:1,publish_list:[entry(2247483649,'Only visible title',undefined,1793093043)]}),visible:[{title:'Only visible title',status:'已发表 · 仅自己可见',contentType:'图文'}]}
assert.equal(mp(missingLink,'0:0').items[0].url,null)
assert.equal(mp(missingLink,'0:0').items[0].platformStatus,'已发表 · 仅自己可见')
assert.throws(()=>mp({...missingLink,visible:[...missingLink.visible,...missingLink.visible]},'0:0'),/匹配/)
assert.equal(mp({...missingLink,visible:[{aid:'2247483649_1',title:'Only visible title',status:'已发表 · 仅自己可见'},{aid:'another',title:'Only visible title',status:'已发表'}]},'0:0').items[0].platformStatus,'已发表 · 仅自己可见')
const repeatedTitle={base_resp:{ret:0},publish_page:JSON.stringify({total_count:2,publish_list:[entry(1,'Repeated',undefined,1793093043),entry(2,'Repeated',undefined,1793093043)]}),visible:[{title:'Repeated',status:'已发表'}]}
assert.throws(()=>mp(repeatedTitle,'0:0'),/匹配/)
const many={base_resp:{ret:0},publish_page:JSON.stringify({total_count:10,publish_list:Array.from({length:10},(_,i)=>({publish_info:JSON.stringify({appmsgex:Array.from({length:6},(_,j)=>({aid:`${i}_${j}`,title:`T${i}_${j}`,link:`https://mp.weixin.qq.com/s/${i}_${j}`}))})}))}),visible:Array.from({length:60},(_,i)=>({url:`https://mp.weixin.qq.com/s/${Math.floor(i/6)}_${i%6}`,status:'已发表',contentType:'图文'}))}
const mpContinuation=mp(many,'0:0').nextCursor
assert.equal(mpContinuation,'0:50:8_1');assert.equal(mp(many,mpContinuation).items.length,10)
assert.equal(mp(many,mpContinuation).nextCursor,null)
const shiftedMany=JSON.parse(JSON.stringify(many));const shiftedPage=JSON.parse(shiftedMany.publish_page);const shiftedInfo=JSON.parse(shiftedPage.publish_list[8].publish_info);shiftedInfo.appmsgex[1].aid='replaced-boundary';shiftedPage.publish_list[8].publish_info=JSON.stringify(shiftedInfo);shiftedMany.publish_page=JSON.stringify(shiftedPage)
assert.throws(()=>mp(shiftedMany,mpContinuation),/列表已变化|边界/)
assert.throws(()=>mp(many,'0:50'),/游标/)
const noteRows=Array.from({length:55},(_,i)=>({externalId:i.toString(16).padStart(24,'0'),title:`Note${i}`,url:null,status:'未通过'}))
const xhsContinuation=xhs({total:55,items:noteRows},'0').nextCursor
assert.equal(xhsContinuation,'50:'+noteRows[49].externalId)
assert.equal(xhs({total:55,items:noteRows},xhsContinuation).items[0].externalId,noteRows[50].externalId)
assert.throws(()=>xhs({total:54,items:noteRows.slice(1)},xhsContinuation),/列表已变化|边界/)
assert.throws(()=>xhs({total:55,items:noteRows},'50'),/游标/)
const groupRaw=(begin,lastId)=>({base_resp:{ret:0},publish_page:JSON.stringify({total_count:11,publish_list:Array.from({length:Math.min(10,11-begin)},(_,i)=>entry(begin+i===9?lastId:begin+i,`Group${begin+i}`,`https://mp.weixin.qq.com/s/g${begin+i}`,1793093043))}),visible:Array.from({length:Math.min(10,11-begin)},(_,i)=>({url:`https://mp.weixin.qq.com/s/g${begin+i}`,title:`Group${begin+i}`,status:'已发表'}))})
const groupFirst=groupRaw(0,9),groupNext=groupRaw(10,9),groupCursor=mp(groupFirst,'0:0').nextCursor
assert.equal(groupCursor,'10:0:9_1')
assert.equal(mp(groupNext,groupCursor,groupFirst).items[0].externalId,'10_1')
assert.throws(()=>mp(groupNext,groupCursor,groupRaw(0,'changed')),/列表已变化/)
assert.throws(()=>mp(groupNext,groupCursor),/结构|列表/)
for(const bad of ['-1:0','0:1','1:0','evil','0:100'])assert.throws(()=>mp(raw,bad),/游标/)
const notes={total:2,items:[{externalId:'6ade0e63000000002d0046de',title:'Video',time:'2026-10-25 22:12',status:'未通过',video:true,url:null},{externalId:'6ad73204000000001d02e1d1',title:'Note',time:'2026-10-20 17:19',status:'',video:false,url:null}]}
const n=clean(xhs(notes,'0'));assert.equal(n.items[0].contentType,'视频');assert.equal(n.items[0].platformStatus,'未通过');assert.equal(n.items[0].url,null);assert.equal(n.items[0].publishedAt,null);assert.equal(n.items[1].platformStatus,'未标明状态');assert.equal(n.items[1].publishedAt,null);assert.equal(n.nextCursor,null)
assert.throws(()=>xhs({total:0,items:[]},'0'),/空列表|确认/)
assert.throws(()=>xhs({items:[]},'0'),/结构|总数/)
assert.throws(()=>xhs({...notes,total:5},'0'),/完整|加载/)
assert.throws(()=>xhs({...notes,items:[{...notes.items[0],externalId:9007199254740992}]},'0'),/标识|完整/)
assert.throws(()=>xhs({...notes,items:[notes.items[0],notes.items[0]]},'0'),/重复/)
assert.throws(()=>xhs(notes,'-1'),/游标/)
async function generatedReaders() {
  const runtime = { URL, setTimeout: callback => { queueMicrotask(callback); return 1 }, clearTimeout() {} }
  vm.createContext(runtime)
  vm.runInContext(src + '\nthis.read = readSocialContentPage', runtime)
  const location = { origin: 'https://mp.weixin.qq.com', pathname: '/cgi-bin/home', href: 'https://mp.weixin.qq.com/cgi-bin/home', assign(value) { this.href = value; this.pathname = new URL(value).pathname } }
  const anchor = { href: 'https://mp.weixin.qq.com/cgi-bin/appmsgpublish?lang=zh_CN', querySelector: () => ({ textContent: 'Decoded & title' }), closest: selector => selector === '.weui-desktop-mass-media' ? { innerText: 'Decoded & title\n仅自己可见', classList: { contains: () => true } } : { innerText: '已发表' } }
  const doc = { querySelectorAll: selector => selector === 'a[href]' ? [anchor] : [{ ...anchor, href: 'https://mp.weixin.qq.com/s/private' }] }
  const win = { wx: { cgiData: { begin: 0, total_count: 1, publish_list: [{ sent_info: { time: 1793093043 }, appmsgex: [], appmsg_info: [{ appmsgid: 2247483641, itemidx: 1, title: 'Encoded &amp; title', content_url: 'https://mp.weixin.qq.com/s/private' }] }] } } }
  const mpPage = clean(await runtime.read('gongzhonghao', undefined, code => Promise.resolve(vm.runInNewContext(code, { URL, location, document: doc, window: win, setTimeout: runtime.setTimeout }))))
  assert.equal(mpPage.items[0].title, 'Decoded & title')
  assert.equal(mpPage.items[0].platformStatus, '已发表 · 仅自己可见')
  assert.equal(mpPage.items[0].externalId, '2247483641_1')
  assert.equal(mpPage.items[0].publishedAt, 1793093043000)
  win.wx.cgiData.publish_list[0].appmsg_info[0].title='Decoded & title';delete win.wx.cgiData.publish_list[0].appmsg_info[0].content_url
  const withoutLink=clean(await runtime.read('gongzhonghao',undefined,code=>Promise.resolve(vm.runInNewContext(code,{URL,location,document:doc,window:win,setTimeout:runtime.setTimeout}))))
  assert.equal(withoutLink.items[0].url,null);assert.equal(withoutLink.items[0].platformStatus,'已发表 · 仅自己可见')
  const batches=[]
  const replayed=await runtime.read('gongzhonghao',groupCursor,async code=>{
    const nav=/searchParams\.set\('begin',(\d+)\)/.exec(code)
    if(nav){batches.push(Number(nav[1]));return true}
    return batches.at(-1)===0?groupFirst:groupNext
  })
  assert.deepEqual(batches,[0,10]);assert.equal(replayed.items[0].externalId,'10_1')
  const shiftedBatches=[]
  await assert.rejects(runtime.read('gongzhonghao',groupCursor,async code=>{
    const nav=/searchParams\.set\('begin',(\d+)\)/.exec(code)
    if(nav){shiftedBatches.push(Number(nav[1]));return true}
    return groupRaw(0,'changed')
  }),/列表已变化/)
  assert.deepEqual(shiftedBatches,[0],'must reject old batch boundary before navigating next group')
  const card = { getAttribute: () => JSON.stringify({ noteTarget: { value: { noteId: '6ade0e63000000002d0046de' } } }), querySelector: selector => selector === '.note-card__title' ? { textContent: 'Real note' } : selector === '.play_time' ? {} : null, querySelectorAll: selector => selector === '.note-card__tag' ? [{ textContent: '未通过' }] : [] }
  const xhsPage = clean(await runtime.read('xiaohongshu', undefined, code => Promise.resolve(vm.runInNewContext(code, { location: { origin: 'https://creator.xiaohongshu.com', pathname: '/new/note-manager' }, document: { body: { innerText: '全部 1 共1篇笔记' }, querySelectorAll: () => [card] } }))))
  assert.equal(xhsPage.items[0].platformStatus, '未通过')
  assert.equal(xhsPage.items[0].url, null)
  assert.equal(xhsPage.items[0].publishedAt, null)
  assert.equal(xhsPage.items[0].contentType, '视频')
  let skeletonReads = 0
  const delayedXhsPage = clean(await runtime.read('xiaohongshu', undefined, code => {
    skeletonReads++
    const ready = skeletonReads > 3
    return Promise.resolve(vm.runInNewContext(code, {
      location: { origin: 'https://creator.xiaohongshu.com', pathname: '/new/note-manager' },
      document: { body: { innerText: ready ? '全部 1 共1篇笔记' : '全部0 加载中' }, querySelectorAll: () => ready ? [card] : [] },
    }))
  }))
  assert.equal(skeletonReads, 4, 'zero-count loading skeleton must be polled until populated')
  assert.equal(delayedXhsPage.items[0].externalId, '6ade0e63000000002d0046de')
  assert.equal(delayedXhsPage.items[0].platformStatus, '未通过')
  let zeroReads = 0
  await assert.rejects(runtime.read('xiaohongshu', undefined, code => {
    zeroReads++
    return Promise.resolve(vm.runInNewContext(code, { location: { origin: 'https://creator.xiaohongshu.com', pathname: '/new/note-manager' }, document: { body: { innerText: '全部0 加载中' }, querySelectorAll: () => [] } }))
  }), /空列表|确认/)
  assert.equal(zeroReads, 65, 'persistent zero must fail conservatively only after bounded readiness waits')
  const boundaryPage=await runtime.read('xiaohongshu',xhsContinuation,async()=>({total:55,items:noteRows}))
  assert.equal(boundaryPage.items[0].externalId,noteRows[50].externalId)
  await assert.rejects(runtime.read('xiaohongshu',xhsContinuation,async()=>({total:54,items:noteRows.slice(1)})),/列表已变化/)
  let attempts = 0
  await assert.rejects(runtime.read('gongzhonghao', undefined, async () => { attempts++; return false }), /超时/)
  assert.equal(attempts, 65, 'unavailable history has bounded failure, never false empty')
  await assert.rejects(runtime.read('gongzhonghao', undefined, code => Promise.resolve(vm.runInNewContext(code, { location: { origin: 'https://mp.weixin.qq.com', pathname: '/cgi-bin/bizlogin' } }))), /登录/)
}
;(async()=>{await assert.rejects(ctx.api.readSocialContentPage('unknown',undefined,async()=>null),/不支持/);await assert.rejects(ctx.api.readSocialContentPage('gongzhonghao','invalid',async()=>null),/游标/);await generatedReaders();console.log('social metadata: normalization, native visibility, nullable publication time/URL, strict errors, pagination and generated bootstrap/DOM readers passed')})().catch(e=>{console.error(e);process.exitCode=1})
