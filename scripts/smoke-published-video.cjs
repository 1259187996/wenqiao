/* Run directly with Node 24; compile only the owned reader using stripTypeScriptTypes. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { stripTypeScriptTypes } = require('node:module')
async function main() {
 const file = path.resolve(__dirname, '../src/main/platform/published-content-video.ts')
 assert.ok(fs.existsSync(file), 'video metadata reader must exist')
 const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'strip' })
 const m = await import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'))
 const row = { externalId:'7701200334680493312', title:'真实列表标题', url:'https://www.iesdouyin.com/share/note/7701200334680493312/', publishedAt:1793075436, contentType:'图文', platformStatus:'已发布' }
 const ready = (items=[row], extra={})=>({kind:'ready',items,hasMore:false,...extra})
 let checks=0
 function test(name, fn) { fn(); checks++; console.log('PASS',name) }
 test('observed initial homes use creator list and Weixin shell',()=>{
  assert.equal(m.VIDEO_CONTENT_HOMES.douyin,'https://creator.douyin.com/creator-micro/content/manage')
  assert.equal(m.VIDEO_CONTENT_HOMES.weixin_channels,'https://channels.weixin.qq.com/')
 })
 test('retains string IDs, converts epoch seconds and excludes cover/body',()=>{
  const page=m.normalizeVideoContentPage('douyin',ready([{...row,coverUrl:'https://media.invalid/x',body:'do not copy'}]))
  assert.deepEqual(page,{items:[{...row,publishedAt:1793075436000,coverUrl:null}],nextCursor:null})
 })
 test('unknown Channels numeric status is preserved and absent link/time stay null',()=>{
  const r={externalId:'export/UzFfBgAAexample',title:'#AI #GEO #人工智能',publishedAt:null,url:null,platformStatus:1,contentType:'视频'}
  const page=m.normalizeVideoContentPage('weixin_channels',ready([r]))
  assert.equal(page.items[0].platformStatus,'1');assert.equal(page.items[0].publishedAt,null);assert.equal(page.items[0].url,null)
 })
 test('unsafe URLs never leave normalization',()=>{
  for(const url of ['https://www.iesdouyin.com/share/note/7701200334680493312/?share_sign=secret','https://user:password@www.iesdouyin.com/share/note/7701200334680493312/','https://evil.invalid/','javascript:alert(1)'])
   assert.equal(m.normalizeVideoContentPage('douyin',ready([{...row,url}])).items[0].url,null)
 })
 test('empty list is accepted only when explicitly confirmed',()=>{
  assert.deepEqual(m.normalizeVideoContentPage('douyin',ready([], {empty:true})),{items:[],nextCursor:null})
  assert.throws(()=>m.normalizeVideoContentPage('douyin',ready([])),/空列表/)
 })
 test('authentication, unavailable and malformed results are distinct errors',()=>{
  assert.throws(()=>m.normalizeVideoContentPage('douyin',{kind:'auth'}),/登录/)
  assert.throws(()=>m.normalizeVideoContentPage('weixin_channels',{kind:'unavailable'}),/暂时无法/)
  assert.throws(()=>m.normalizeVideoContentPage('douyin',{}),/结构/)
 })
 test('50-row cap, duplicate identities and unsafe numeric identities fail closed',()=>{
  assert.throws(()=>m.normalizeVideoContentPage('douyin',ready(Array.from({length:51},(_,i)=>({...row,externalId:String(i)})))),/单页/)
  assert.throws(()=>m.normalizeVideoContentPage('douyin',ready([row,row])),/重复/)
  assert.throws(()=>m.normalizeVideoContentPage('douyin',ready([{...row,externalId:7701200334680493312}])),/标识/)
  assert.throws(()=>m.normalizeVideoContentPage('douyin',ready([{...row,title:''}])),/标题/)
 })
 test('cursors carry previous boundary identity and cannot cross platforms',()=>{
  const rows=Array.from({length:50},(_,i)=>({...row,externalId:String(1000+i)}))
  const page=m.normalizeVideoContentPage('douyin',ready(rows,{hasMore:true}))
  assert.equal(page.nextCursor,'dy:50:1049')
  assert.deepEqual(m.parseVideoContentCursor('douyin',page.nextCursor),{position:50,previousId:'1049'})
  assert.throws(()=>m.parseVideoContentCursor('weixin_channels',page.nextCursor),/游标/)
  for(const cursor of ['', '1','dy:0:x','dy:1:x','dy:5000:x','dy:50:','dy:50:%ZZ'])assert.throws(()=>m.parseVideoContentCursor('douyin',cursor),/游标/)
 })
 test('Channels cursor advances page with opaque string boundary',()=>{
  const r={...row,externalId:'export/a/b',url:null}
  assert.equal(m.normalizeVideoContentPage('weixin_channels',ready([r],{hasMore:true})).nextCursor,'wx:2:export%2Fa%2Fb')
 })
 test('no false continuation for empty list',()=>assert.throws(()=>m.normalizeVideoContentPage('douyin',ready([],{empty:true,hasMore:true})),/空列表|分页/))
 let executed=0
 await assert.rejects(()=>m.readVideoContentPage('douyin','dy:50:%ZZ',async()=>{executed++;return ready()}),/游标/)
 assert.equal(executed,0);console.log('PASS rejects cursor before page execution');checks++
 const result=await m.readVideoContentPage('douyin',undefined,async code=>{executed++;assert.ok(code.includes('video-card'));assert.ok(!/\bfetch\s*\(|XMLHttpRequest|\.cookie|localStorage|sessionStorage|https?:\/\/[^\s]+sign/.test(code));return ready()})
 assert.equal(result.items.length,1);checks++;console.log('PASS reader consumes injected sandbox executor without network reconstruction')
 let markerCalls=0
 await assert.rejects(()=>m.readVideoContentPage('weixin_channels',undefined,async()=>{markerCalls++;return {kind:'navigation-interrupted'}}),/结构/)
 assert.equal(markerCalls,1);checks++;console.log('PASS interruption marker is never accepted as an empty list or retried globally')
 const vm = require('node:vm')
 const cardVm={isPageReady:true,isPageMode:false,isCardMode:true,isDraftMode:false,postStore:{pageSize:5},curPage:1,totalNum:1}
 const post={objectId:'export/a/b',createTime:1791109832,mediaType:4,status:1}
 const rowNode={__vue__:{$props:{post},MediaType:{video:4,image:2},shortLink:''},querySelector:s=>s==='.post-title'?{textContent:'#AI #GEO #人工智能'}:null}
 const pageVm={...cardVm,isPageMode:true,isCardMode:false,postStore:{pageSize:20},listLoading:false}
 Object.defineProperty(pageVm,'postStore',{configurable:true,get(){Object.defineProperty(pageVm,'postStore',{value:{pageSize:20},writable:true,configurable:true});return undefined}})
 const frameDoc=(pathname,component)=>({location:{origin:'https://channels.weixin.qq.com',pathname},querySelector:s=>s==='.post-list'?{__vue__:component}:null,querySelectorAll:s=>s==='.post-feed-item'?pageNodes:[]})
 let pageNodes=[rowNode]
 let current=frameDoc('/micro/content/index',cardVm),clicks=0
 const location={origin:'https://channels.weixin.qq.com',pathname:'/platform'}
 const menu={textContent:'视频',click(){clicks++;location.pathname='/platform/post/list';current=frameDoc('/micro/content/post/list',{});queueMicrotask(()=>{current=frameDoc('/micro/content/post/list',pageVm)});throw Error('此报错可以忽略，iframe主动中断主应用代码在子应用运行')}}
 const document={location,querySelector:()=>({__vue__:cardVm}),querySelectorAll:s=>s==='iframe'?[{get contentDocument(){return current}}]:s==='a.finder-ui-desktop-menu__link'?[menu]:[]}
 const context={document,location,URL,Event:class{},getComputedStyle:()=>({visibility:'visible'}),setTimeout:fn=>{queueMicrotask(fn);return 1},Date}
 const liveShape=await vm.runInNewContext(m.videoContentScript('weixin_channels'),context)
 assert.equal(clicks,1);assert.equal(liveShape.items[0].externalId,'export/a/b');checks++;console.log('PASS Channels ignores homepage card component and waits for actual list route')
 current=frameDoc('/micro/content/index',cardVm);location.pathname='/platform'
 const normalClick=menu.click
 const sentinel='此报错可以忽略，iframe主动中断主应用代码在子应用运行'
 const clicksBeforeProbe=clicks
 let listProbes=0
 const gatedDoc={...frameDoc('/micro/content/post/list',pageVm),querySelector:s=>{if(s!=='.post-list')return null;if(++listProbes<=3)throw Error(sentinel);return {__vue__:pageVm}}}
 const gatedDocument={...document,querySelectorAll:s=>s==='iframe'?[{contentDocument:gatedDoc}]:document.querySelectorAll(s)}
 const findListContext={...context,document:gatedDocument}
 const readyAfterFindList=await vm.runInNewContext(m.videoContentScript('weixin_channels'),findListContext)
 assert.equal(readyAfterFindList.kind,'ready');assert.equal(readyAfterFindList.items[0].externalId,'export/a/b');assert.equal(listProbes,4);assert.equal(clicks,clicksBeforeProbe);checks++;console.log('PASS known findList sentinel polls to real metadata without clicking menu')
 let findListClock=0,persistentProbes=0
 gatedDoc.querySelector=()=>{persistentProbes++;throw Error(sentinel)}
 await assert.rejects(()=>vm.runInNewContext(m.videoContentScript('weixin_channels'),{...findListContext,Date:{now:()=>findListClock+=1000}}),/加载超时/)
 assert.ok(persistentProbes>1&&persistentProbes<=20);assert.equal(clicks,clicksBeforeProbe);checks++;console.log('PASS persistent findList sentinel respects original deadline and never navigates')
 const unknownListError=Error('未知列表访问错误')
 gatedDoc.querySelector=()=>{throw unknownListError}
 await assert.rejects(()=>vm.runInNewContext(m.videoContentScript('weixin_channels'),findListContext),error=>error===unknownListError)
 assert.equal(clicks,clicksBeforeProbe);checks++;console.log('PASS unknown findList error fails immediately without navigation')
 const pauseError=Error(sentinel)
 menu.click=()=>{clicks++;location.pathname='/platform/post/list';current=frameDoc('/micro/content/post/list',pageVm)}
 await assert.rejects(()=>vm.runInNewContext(m.videoContentScript('weixin_channels'),{...context,setTimeout:()=>{throw pauseError}}),error=>error===pauseError)
 checks++;console.log('PASS sentinel outside confirmed findList stage is not swallowed')
 const closeButUnknown=Error(sentinel+'（未知）')
 current=frameDoc('/micro/content/index',cardVm);location.pathname='/platform'
 await assert.rejects(()=>vm.runInNewContext(m.videoContentScript('weixin_channels'),{...context,setTimeout:()=>{throw closeButUnknown}}),error=>error===closeButUnknown)
 checks++;console.log('PASS a different asynchronous Channels error is not converted to a navigation marker')
 menu.click=normalClick
 let knownFailures=0
 const authFailure=Error('登录已失效')
 await assert.rejects(()=>m.readVideoContentPage('weixin_channels',undefined,async()=>{knownFailures++;throw authFailure}),error=>error===authFailure)
 assert.equal(knownFailures,1);checks++;console.log('PASS known executor failures are preserved without speculative retry')
 let unknownFailures=0
 await assert.rejects(()=>m.readVideoContentPage('weixin_channels',undefined,async()=>{unknownFailures++;throw undefined}),error=>error===undefined)
 assert.equal(unknownFailures,1);checks++;console.log('PASS unproven undefined rejection is not retried')
 pageVm.postStore.pageSize=1;pageVm.totalNum=2
 const secondNode={...rowNode,__vue__:{...rowNode.__vue__,$props:{post:{...post,objectId:'export/second'}}}}
 pageVm.handlePageChange=({currentPage})=>{pageVm.curPage=currentPage;pageNodes=[secondNode]}
 const paginated=await vm.runInNewContext(m.videoContentScript('weixin_channels','wx:2:export%2Fa%2Fb'),context)
 assert.equal(paginated.items[0].externalId,'export/second');assert.equal(paginated.hasMore,false);checks++;console.log('PASS Channels uses observed pagination handler and waits for changed identities')
 pageVm.curPage=1;pageNodes=[rowNode]
 await assert.rejects(()=>vm.runInNewContext(m.videoContentScript('weixin_channels','wx:2:wrong-boundary'),context),/列表已变化/);checks++;console.log('PASS Channels refuses shifted cursor boundary')
 const dyLocation={origin:'https://creator.douyin.com',pathname:'/creator-micro/content/manage'}
 let count=50,more=true
 const makeCard=i=>({className:'video-card-fixture',contains:()=>false,__reactFiberFixture:{memoizedProps:{data:{aweme_id:String(1000+i),item_title:'Fixture title',create_time:1793075436,share_url:`https://www.iesdouyin.com/share/video/${1000+i}/?share_sign=hidden`}},return:{memoizedProps:{get hasMore(){return more}}}},querySelector:s=>s.includes('info-title-text')?{textContent:'Fixture title'}:s.includes('info-status')?{textContent:'已发布'}:null})
 const scroller={scrollTop:0,scrollHeight:500,dispatchEvent(){count=55;more=false}}
 const dyDoc={body:{innerText:'作品'},querySelector:s=>s.includes('list-scroll')?scroller:null,querySelectorAll:s=>s.includes('video-card')?Array.from({length:count},(_,i)=>makeCard(i)):[]}
 const dyCtx={...context,document:dyDoc,location:dyLocation}
 const dyPage=await vm.runInNewContext(m.videoContentScript('douyin','dy:50:1049'),dyCtx)
 assert.equal(dyPage.items.length,5);assert.equal(dyPage.items[0].externalId,'1050');assert.equal(dyPage.items[0].url,'https://www.iesdouyin.com/share/video/1050/');assert.equal(dyPage.hasMore,false);checks++;console.log('PASS Douyin scroll replay slices next page and strips query in sandbox')
 await assert.rejects(()=>vm.runInNewContext(m.videoContentScript('douyin','dy:50:wrong-boundary'),dyCtx),/列表已变化/);checks++;console.log('PASS Douyin refuses shifted cursor boundary')
 pageVm.curPage=1;pageVm.totalNum=2;pageVm.postStore.pageSize=20;pageNodes=[rowNode]
 await assert.rejects(()=>vm.runInNewContext(m.videoContentScript('weixin_channels'),context),/分页未完成/);checks++;console.log('PASS Channels rejects incomplete rendered page instead of skipping metadata')
 const emptyCountDoc={body:{innerText:'草稿作品(0)'},querySelector:()=>null,querySelectorAll:()=>[]}
 let clock=0
 await assert.rejects(()=>vm.runInNewContext(m.videoContentScript('douyin'),{...dyCtx,document:emptyCountDoc,Date:{now:()=>clock+=5000}}),/加载超时/);checks++;console.log('PASS Douyin does not confuse unrelated zero count with ready empty list')
 test('control-character identities cannot produce unusable continuation cursors',()=>assert.throws(()=>m.normalizeVideoContentPage('weixin_channels',ready([{...row,externalId:'export/bad\u0001id'}],{hasMore:true})),/标识/))
 console.log(`video metadata smoke: ${checks} checks passed`)
}
main().catch(e=>{console.error(e);process.exitCode=1})
