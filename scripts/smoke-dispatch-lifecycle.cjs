const assert = require('node:assert/strict')
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), Module = require('node:module')
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'wenqiao-dispatch-life-')); process.env.MUYU_DATA_DIR=dir
let behavior = async () => ({url:'https://blog.csdn.net/test/article/details/123'})
let created = [], scenes = 0
const load = Module._load
const sessions = {
 createAttemptWindow(_a,token) { const win={token,dead:false,shown:false,isDestroyed(){return this.dead},destroy(){this.dead=true},show(){this.shown=true},focus(){},webContents:{getURL:()=> 'https://editor.csdn.net/md',stop(){},isDestroyed:()=>false},loadURL:async()=>{}}; created.push(win); return win },
 closeAttemptWindow(token,win){if(win.token===token)win.destroy()},
 revealAttemptWindow(token,win){if(win?.token!==token||win.dead)return false;win.show();return true},
 openLogin(){throw Error('not used')},
}
Module._load=function(request,...args){
 if(request.endsWith('/platform/session-manager'))return {sessionManager:sessions}
 if(request.endsWith('/platform/executor'))return {prepareCover:()=>({ok:true}),resolveEditorUrl:async()=> 'https://editor.csdn.net/md',checkLogin:async()=>({online:true}),publish:async(w,s,p,o)=>behavior(w,o),fillEditor:async(w,s,p,o)=>behavior(w,o),probePublish:async(w,s,p,o)=>{await behavior(w,o); scenes++;return {editor:'ok',afterClick:'ok',clicked:false,url:'',scenes:{}}}}
 return load.call(this,request,...args)
}
let closeDb=()=>{}, server
async function main(){
 const db=require('../dist/main/db');closeDb=db.closeDb
 const {accounts,distributions}=db.schema
 const {articleService}=require('../dist/main/services/article-service')
 const hubEvents=require('../dist/main/hub/events')
 const capturedEvents=[]
 const originalEmit=hubEvents.emit
 hubEvents.emit=event=>{capturedEvents.push(event);originalEmit(event)}
 const {dispatchService:s}=require('../dist/main/services/dispatch-service')
 assert.equal(typeof s.confirmManual,'function','manual result confirmation must exist')
 const a=db.getDb().insert(accounts).values({platform:'csdn',nickname:'first',note:'main',partition:'persist:test',createdAt:1}).returning().get()
 const article=articleService.create({title:'测试发布安全生命周期文章',content:'内容'.repeat(500),tags:'测试'})
 // 夹具会反复用同一篇文章建任务（测的是状态机，不是发布语义），
 // 所以显式承认重复风险——生产代码里这条必须由人确认。
 const make=()=>s.create(article.id,[a.id],undefined,undefined,{allowDuplicateRisk:true})[0]
 const wait=async(pred)=>{for(let i=0;i<100;i++){if(pred())return;await new Promise(r=>setTimeout(r,2))}throw Error('fixture did not reach condition')}
 let d=make();behavior=async(_win,opts)=>{
  opts.operation.phase('填写正文')
  opts.operation.phase('取 token 尝试 1：https://mp.weixin.qq.com/?token=SECRET token=SECRET')
 }
 const hand=await s.fillOne(d.id); assert.equal(hand.status,'awaiting_manual'); assert.ok(hand.attemptId);assert.equal(s.get(d.id).status,'awaiting_manual');assert.equal(await s.runDue(),0)
 const phases=capturedEvents.filter(e=>e.type==='dispatch.changed'&&e.data.distribution?.id===d.id).map(e=>e.data.distribution.phase)
 assert.ok(phases.includes('填写正文'),'content phase should be pushed')
 assert.ok(phases.includes('打开创作页'),'safe opening phase should be pushed')
 assert.ok(!JSON.stringify(phases).includes('SECRET'),'tokens must not be broadcast')
 assert.ok(s.reopenManual(d.id,hand.attemptId));assert.equal(created.length,1,'reopen must not refill/create')
 const originalUrl=created[0].webContents.getURL
 created[0].webContents.getURL=()=> 'https://blog.csdn.net/test/article/details/123'
 const windowResult=await s.verifyManual(d.id,hand.attemptId)
 assert.equal(windowResult.kind,'found');assert.equal(windowResult.url,'https://blog.csdn.net/test/article/details/123')
 assert.equal(s.get(d.id).status,'awaiting_manual')
 created[0].webContents.getURL=originalUrl
 const contentService=require('../dist/main/services/published-content-service').publishedContentService
 const originalSync=contentService.sync
 const now=Date.now()
 const row={title:article.title,url:'https://blog.csdn.net/test/article/details/999',platformStatus:'已发布',publishedAt:now,lastSeenAt:now}
 contentService.sync=async()=>({items:[row],lastSyncedAt:now})
 const match=await s.verifyManual(d.id,hand.attemptId)
 assert.equal(match.kind,'found');assert.equal(match.url,row.url);assert.equal(s.get(d.id).status,'awaiting_manual')
 contentService.sync=async()=>({items:[row,{...row,url:'https://blog.csdn.net/test/article/details/998'}],lastSyncedAt:now})
 assert.equal((await s.verifyManual(d.id,hand.attemptId)).kind,'ambiguous')
 contentService.sync=async()=>({items:[{...row,platformStatus:'草稿'}],lastSyncedAt:now})
 assert.equal((await s.verifyManual(d.id,hand.attemptId)).kind,'not_found')
 contentService.sync=async()=>({items:[{...row,lastSeenAt:now-1}],lastSyncedAt:now})
 assert.equal((await s.verifyManual(d.id,hand.attemptId)).kind,'not_found')
 contentService.sync=async()=>{throw Error('offline')}
 assert.equal((await s.verifyManual(d.id,hand.attemptId)).kind,'unavailable')
 await assert.rejects(()=>s.verifyManual(d.id,'wrong'),/冲突/)
 contentService.sync=originalSync
 assert.throws(()=>s.confirmManual(d.id,{attemptId:'wrong',confirmed:true,outcome:'success'}),/版本|令牌|token|冲突/)
 // 「我已在平台核对」这个复选框已经去掉了：网页和本机弹窗都只问「发没发出去」。
 // 所以不再断言 confirmed:false 会抛错，改成断言多余字段仍然被拒（schema 是 strict）。
 assert.throws(()=>s.confirmManual(d.id,{attemptId:hand.attemptId,outcome:'success',bogus:1}),/保存|版本/)
 assert.throws(()=>s.confirmManual(d.id,{attemptId:hand.attemptId,confirmed:true,outcome:'success',url:'https://evil.test/x'}),/链接/)
 let done=s.confirmManual(d.id,{attemptId:hand.attemptId,confirmed:true,outcome:'success',url:'https://blog.csdn.net/test/article/details/123'})
 assert.equal(done.status,'success');assert.equal(done.resultSource,'manual_confirmed');assert.ok(done.confirmedAt);assert.throws(()=>s.confirmManual(d.id,{attemptId:hand.attemptId,confirmed:true,outcome:'success'}),/状态|冲突/)
 closeDb();assert.equal(s.get(d.id).resultSource,'manual_confirmed')
 console.log('PASS handoff is durable, non-schedulable, token-fenced and explicitly confirmed')
 d=make();let release;behavior=async()=>new Promise(r=>{release=r})
 const run=s.runOne(d.id);await wait(()=>release);const token=s.get(d.id).attemptId
 assert.equal(s.cancel(d.id).status,'canceled');assert.ok(created.at(-1).dead)
 await run;release({url:'https://blog.csdn.net/test/article/details/999'});await new Promise(r=>setTimeout(r,10));assert.equal(s.get(d.id).status,'canceled');assert.equal(s.get(d.id).attemptId,token)
 console.log('PASS cancellation destroys exact attempt, late success cannot overwrite')
 d=make();release=null;behavior=async(_w,o)=>{o.operation.markSubmission();return new Promise(r=>{release=r})}
 const sent=s.runOne(d.id);await wait(()=>release);assert.equal(s.cancel(d.id).status,'needs_review');await sent
 assert.throws(()=>s.retry(d.id),/核对|风险|确认/)
 const retry=s.retry(d.id,{duplicateRiskAcknowledged:true});assert.equal(retry.status,'pending');assert.equal(retry.submissionDisposition,'not_sent')
 s.cancel(d.id);release({});await new Promise(r=>setTimeout(r,5));assert.equal(s.get(d.id).status,'canceled')
 console.log('PASS post-submit stop is uncertain and explicit-risk retry only')
 d=make();behavior=async(_w,o)=>{o.operation.markSubmission()}
 await s.probeOne(d.id,{clickPublish:true,clicks:3});assert.equal(s.get(d.id).status,'needs_review');const probeWindow=created.at(-1)
 db.getSqlite().prepare('UPDATE distributions SET owner_pid=? WHERE id=?').run(process.ppid,d.id)
 assert.throws(()=>s.cancel(d.id),/其他客户端|原客户端/,'review stop must respect foreign live owner')
 db.getSqlite().prepare('UPDATE distributions SET owner_pid=? WHERE id=?').run(process.pid,d.id)
 assert.equal(s.cancel(d.id).status,'needs_review');assert.ok(probeWindow.dead,'review stop must close original handoff')
 assert.equal(s.get(d.id).ownerPid,null);assert.equal(s.cancel(d.id).status,'needs_review','stop remains idempotent')
 s.confirmManual(d.id,{attemptId:s.get(d.id).attemptId,confirmed:true,outcome:'failed'})
 await assert.rejects(()=>s.fillOne(d.id),/风险|核对/,'refill must not bypass possibly-sent retry acknowledgement')
 s.retry(d.id,{duplicateRiskAcknowledged:true});s.cancel(d.id)
 console.log('PASS review-state stop closes live handoff and fences foreign owners')
 d=make();behavior=async()=>{throw Object.assign(Error('页面等待超时'),{code:'operation_timeout'})};assert.equal((await s.runOne(d.id)).status,'failed')
 assert.ok(capturedEvents.some(e=>e.type==='dispatch.changed'&&e.data.distribution?.id===d.id&&e.data.distribution.status==='failed'),'failure should be pushed')
 d=make();behavior=async(_w,o)=>{o.operation.markSubmission();throw Object.assign(Error('页面等待超时'),{code:'page_timeout'})};assert.equal((await s.runOne(d.id)).status,'needs_review')
 assert.ok(capturedEvents.some(e=>e.type==='dispatch.changed'&&e.data.distribution?.id===d.id&&e.data.distribution.submissionDisposition==='possibly_sent'),'submission boundary should be pushed')
 assert.ok(capturedEvents.some(e=>e.type==='dispatch.changed'&&e.data.distribution?.id===d.id&&e.data.distribution.status==='needs_review'),'uncertain result should be pushed')
 // 自动执行失败但可能已提交时，窗口必须留给人工核对：页面上就是「到底发出去没有」的现场，
 // 「打开人工窗口」也只能拿回一个还活着的窗口（曾经无论成败都销毁，导致按钮必然报错）。
 assert.ok(s.reopenManual(d.id,s.get(d.id).attemptId),'auto failure keeps its window for manual review')
 s.confirmManual(d.id,{attemptId:s.get(d.id).attemptId,confirmed:true,outcome:'failed',error:'未发布'})
 const {eq}=require('drizzle-orm');d=make();db.getDb().update(distributions).set({status:'running',attemptId:'old',ownerPid:2147483647,phase:'等待结果',submissionDisposition:'possibly_sent'}).where(eq(distributions.id,d.id)).run()
 const recovered=s.recoverInterrupted();assert.ok(recovered>=1);assert.equal(s.get(d.id).status,'needs_review');assert.match(s.get(d.id).phase,/等待结果|中断/)
 closeDb();assert.equal(s.get(d.id).status,'needs_review')
 const legacyRunning=make(),legacyPending=make()
 db.getSqlite().prepare("UPDATE distributions SET status='running', owner_pid=NULL WHERE id=?").run(legacyRunning.id)
 db.getSqlite().prepare('UPDATE distributions SET mode=NULL WHERE id=?').run(legacyPending.id)
 const legacyBefore=[s.get(legacyRunning.id),s.get(legacyPending.id)]
 assert.throws(()=>s.recoverInterrupted(),/缺少旧客户端退出证据/)
 assert.deepEqual([s.get(legacyRunning.id),s.get(legacyPending.id)],legacyBefore,'refused recovery changes no rows')
 assert.equal(await s.runDue(),0,'legacy pending must never enter automatic scanner')
 assert.equal(s.recoverInterrupted({legacyOwnerExcluded:true}),2)
 assert.equal(s.get(legacyRunning.id).status,'needs_review');assert.equal(s.get(legacyPending.id).status,'needs_review')
 for(const old of [legacyRunning,legacyPending])s.confirmManual(old.id,{attemptId:s.get(old.id).attemptId,confirmed:true,outcome:'failed'})
 console.log('PASS bounded failures, startup recovery and provenance persist')
 server=await require('../dist/main/server/http').startHttpServer(0,{skipPortFile:true})
 const api=(url,payload)=>server.inject({method:'POST',url:'/api/distributions/'+url,payload})
 assert.equal((await api('999999/run',{})).statusCode,404)
 assert.equal((await api('1abc/cancel',{})).statusCode,400)
 assert.equal((await api('1abc/probe',{})).statusCode,400)
 assert.equal((await api('999999/probe',{})).statusCode,404)
 assert.equal((await api('999999/probe',{clickPublish:'true'})).statusCode,400)
 assert.equal((await api('999999/probe',{clicks:4})).statusCode,400)
 assert.equal((await api('999999/probe',{waitMs:-1})).statusCode,400)
 assert.equal((await api('999999/probe',{unknown:true})).statusCode,400)
 assert.equal((await api(`${d.id}/retry`,{duplicateRiskAcknowledged:'true'})).statusCode,400)
 assert.equal((await api(`${d.id}/retry`,{})).statusCode,409)
 assert.equal((await api(`${d.id}/confirm-manual`,{attemptId:s.get(d.id).attemptId,confirmed:true,outcome:'failed'})).statusCode,200)
 behavior=async()=>{};const manual=make();const h=await api(`${manual.id}/fill`,{});assert.equal(h.statusCode,200);const hd=h.json();assert.equal(hd.status,'awaiting_manual')
 assert.equal((await api(`${manual.id}/fill`,{})).statusCode,409)
 assert.equal((await api(`${manual.id}/verify-manual`,{})).statusCode,400)
 assert.equal((await api(`${manual.id}/verify-manual`,{attemptId:'old'})).statusCode,409)
 assert.equal((await api(`${manual.id}/verify-manual`,{attemptId:hd.attemptId,extra:true})).statusCode,400)
 assert.equal((await api(`${manual.id}/confirm-manual`,{attemptId:hd.attemptId,confirmed:true,outcome:'success',extra:true})).statusCode,400)
 assert.equal((await api(`${manual.id}/confirm-manual`,{attemptId:'old',confirmed:true,outcome:'success'})).statusCode,409)
 const confirmed=await api(`${manual.id}/confirm-manual`,{attemptId:hd.attemptId,confirmed:true,outcome:'success'});assert.equal(confirmed.statusCode,200);assert.equal(confirmed.json().resultSource,'manual_confirmed')
 // 上一步的 confirm 会触发一次「解锁后立即补扫」。先把这次补扫等完，再建新任务：
 // 否则补扫会把刚建的 pending 直接领去执行（夹具的 behavior 会抛错），任务变成 failed，
 // cancel 拿到的就是 409「任务状态为 failed，不可取消」。这是补扫引入的时序，不是状态机问题。
 await new Promise(r=>setTimeout(r,10))
 const pending=make();const canceled=(await api(`${pending.id}/cancel`,{})).json();assert.equal(canceled.ok,true);assert.equal(canceled.status,'canceled')
 db.getDb().update(accounts).set({platformAccountId:'web-account'}).where(eq(accounts.id,a.id)).run()
 const media=require('../dist/main/hub/media')
 const originalGenerate=media.generateTitleCover
 media.generateTitleCover=async()=>null
 const originalRun=s.runOne
 let finishBackground
 s.runOne=()=>new Promise(resolve=>{finishBackground=resolve})
 const {runCommand,snapshot}=require('../dist/main/hub/commands')
 const previousAttemptId='2026-01-01T00:00:00.000Z'
 const attemptId='2026-01-02T00:00:00.000Z'
 const payload={taskId:'remote-task',assetId:'remote-asset',platformAccountId:'web-account',title:'测试文章标题',content:'内容',tags:'测试,标签',waitForCompletion:false}
 const previous=await runCommand('publish.dispatch',{...payload,attemptId:previousAttemptId})
 assert.equal(previous.ok,true)
 const previousId=previous.data.distribution.id
 db.getDb().update(distributions).set({status:'failed',createdAt:Date.now()+60_000}).where(eq(distributions.id,previousId)).run()
 finishBackground(undefined)
 const accepted=await Promise.race([
  runCommand('publish.dispatch',{...payload,attemptId}),
  new Promise((_,reject)=>setTimeout(()=>reject(Error('async command did not return promptly')),500)),
 ])
 assert.equal(accepted.ok,true);assert.equal(accepted.data.distribution.status,'pending');assert.equal(accepted.data.distribution.remoteTaskId,'remote-task')
 assert.equal(accepted.data.distribution.remoteAttemptId,attemptId)
 assert.notEqual(accepted.data.distribution.id,previousId)
 const attempts=snapshot().data.distributions.filter(row=>row.remoteTaskId==='remote-task')
 assert.deepEqual(attempts.map(row=>[row.remoteAttemptId,row.status]),[[previousAttemptId,'failed'],[attemptId,'pending']])
 assert.ok(capturedEvents.some(event=>event.type==='dispatch.changed'&&event.data.distribution?.remoteAttemptId===attemptId))
 assert.ok(finishBackground,'background execution must start')
 finishBackground(undefined)
 let finishedDefault=false
 const defaultCall=runCommand('publish.dispatch',{taskId:'legacy-task',assetId:'legacy-asset',platformAccountId:'web-account',title:'兼容旧版标题',content:'内容',tags:'测试'})
  .then(result=>{finishedDefault=true;return result})
 await new Promise(resolve=>setTimeout(resolve,20))
 assert.equal(finishedDefault,true,'default reply is async, so an old client is never held open')
 const legacy=await defaultCall
 assert.equal(legacy.ok,true)
 assert.equal(legacy.data.distribution.remoteAttemptId,null)
 finishBackground(undefined)
 let syncFinished=false
 const syncCall=runCommand('publish.dispatch',{taskId:'sync-task',assetId:'sync-asset',platformAccountId:'web-account',title:'同步等待标题',content:'内容',tags:'测试',waitForCompletion:true})
  .then(result=>{syncFinished=true;return result})
 await new Promise(resolve=>setTimeout(resolve,20))
 assert.equal(syncFinished,false,'waitForCompletion:true still blocks until the run settles')
 finishBackground(undefined)
 assert.equal((await syncCall).ok,true)
 s.runOne=originalRun
 media.generateTitleCover=originalGenerate
 console.log('PASS web command returns accepted while publication is running')
 console.log('PASS HTTP validation, conflict statuses and authoritative lifecycle responses')
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{await server?.close();closeDb();assert.ok(dir.startsWith(path.join(os.tmpdir(),'wenqiao-dispatch-life-')));fs.rmSync(dir,{recursive:true,force:true})})
