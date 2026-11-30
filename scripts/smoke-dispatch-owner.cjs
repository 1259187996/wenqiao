const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm')
const {stripTypeScriptTypes}=require('node:module')
const source=path.join(__dirname,'../src/main/platform/dispatch-owner.ts')
assert.ok(fs.existsSync(source),'startup owner exclusion must exist')
const code=stripTypeScriptTypes(fs.readFileSync(source,'utf8'),{mode:'transform'}).replace(/^import .*$/mg,'').replace(/export /g,'')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'wenqiao-owner-'));const file=path.join(dir,'muyu-port.json')
const context={fs,path,process,fetch,AbortSignal,APP_NAME:'wenqiao-dispatch'};vm.createContext(context);vm.runInContext(code+';globalThis.check=checkDispatchStartupOwner',context)
const check=context.check
/** 端口上没有文桥在答话（连接被拒 / 答的是别的服务）一律视为陈旧记录，不能拦住启动。 */
const dead=async()=>false
const live=async()=>true
;(async()=>{
 try{
  assert.equal(await check(dir,()=>{throw Error('must not probe absent')},dead),false,'absent marker cannot prove legacy ownership')

  // pid 活着 + 端口上确实是文桥：拒绝并行启动。
  fs.writeFileSync(file,JSON.stringify({pid:1234,port:17890}))
  await assert.rejects(()=>check(dir,()=>{},live),/其他客户端/,'live client on the recorded port must block startup')

  /**
   * 关键回归：pid 还活着但端口上没有文桥在答话 —— Windows 复用了 pid，
   * 而 muyu-port.json 从不删除。旧实现在这里抛「其他客户端仍在运行」，
   * 用户看到的就是「双击没反应 / 闪退」。
   */
  assert.equal(await check(dir,()=>{},dead),true,'reused pid with no client behind it must not block startup')

  assert.equal(await check(dir,()=>{throw Object.assign(Error('gone'),{code:'ESRCH'})},dead),true)
  await assert.rejects(()=>check(dir,()=>{throw Object.assign(Error('denied'),{code:'EPERM'})},dead),/无法确认/)
  fs.writeFileSync(file,'{broken');await assert.rejects(()=>check(dir,()=>{},dead),/无法确认/)
  fs.writeFileSync(file,JSON.stringify({pid:'1234'}));await assert.rejects(()=>check(dir,()=>{},dead),/无法确认/)
  console.log('PASS old-version desktop exclusion, stale marker, missing proof and fail-closed ownership')
 }finally{assert.ok(dir.startsWith(path.join(os.tmpdir(),'wenqiao-owner-')));fs.rmSync(dir,{recursive:true,force:true})}
})()
