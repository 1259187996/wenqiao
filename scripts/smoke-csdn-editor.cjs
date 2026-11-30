const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const {stripTypeScriptTypes} = require('node:module');
const sourcePath = path.join(__dirname, '../src/main/platform/csdn-editor.ts');
assert.ok(fs.existsSync(sourcePath), 'CSDN native editor adapter must exist');
const mod = {exports:{}};
const code = stripTypeScriptTypes(fs.readFileSync(sourcePath,'utf8')).replace(/export\s+(?=async function|function|class)/g,'')+'\nmodule.exports={fillCsdnBody,waitCsdnEditor:typeof waitCsdnEditor === "undefined" ? undefined : waitCsdnEditor};';
vm.runInNewContext(code,{module:mod,setTimeout,clearTimeout,Error,Promise,JSON});
const {fillCsdnBody,waitCsdnEditor} = mod.exports;
assert.equal(typeof waitCsdnEditor,'function','wait for the actual CSDN editor lifecycle before filling');
function fixture({ready=true,callback=true,readback='<p>完整正文 &lt;script&gt;</p>',unresponsive=false}={}) {
  const events=[]; let actual='旧正文'; let writes=0;
  const editor={id:'cke_1',status:ready?'ready':'loading',mode:'wysiwyg',setData(html,opts){writes++; actual=html; if(callback)queueMicrotask(()=>opts.callback.call(editor));},fire(name){events.push(name)},updateElement(){events.push('update')},getData(){return readback},document:{getBody(){return {getText(){return '完整正文 <script>'}}}}};
  const page={performance:{timeOrigin:123},location:{hostname:'mp.csdn.net',pathname:'/mp_blog/creation/editor'},CKEDITOR:{instances:{editor}},document:{readyState:'complete',querySelector(){return {}}},setTimeout,clearTimeout,Error,Promise,Date};
  const frame={executeJavaScript(){throw Error('Do not execute native editor scripts via WebFrameMain')}};
  const webContents={mainFrame:frame,executeJavaScript(script,userGesture){assert.equal(userGesture,true);if(unresponsive)return new Promise(()=>{});return Promise.resolve(vm.runInNewContext(script,page));}};
  return {win:{webContents},page,events,editor,writes:()=>writes,actual:()=>actual};
}
(async()=>{
  const initializing=fixture();
  initializing.page.CKEDITOR.instances.editor=undefined;
  const pending=waitCsdnEditor(initializing.win,1500);
  setTimeout(()=>{initializing.page.CKEDITOR.instances.editor=initializing.editor},50);
  const replacement={...initializing.editor};
  setTimeout(()=>{initializing.page.CKEDITOR.instances.editor=replacement},200);
  const started=Date.now(); await pending;
  assert.ok(Date.now()-started>=650,'readiness must survive editor instance replacement');
  const noEditor=fixture();noEditor.page.CKEDITOR.instances.editor=undefined;
  await assert.rejects(waitCsdnEditor(noEditor.win,30),/CSDN.*加载.*超时/);
  const navigating=fixture();
  const execute=navigating.win.webContents.executeJavaScript;let snapshots=0;
  navigating.win.webContents.executeJavaScript=(script,gesture)=>{
    assert.doesNotMatch(script,/new Promise/,'readiness snapshots must not await page timers');
    return snapshots++===0 ? new Promise(()=>{}) : execute(script,gesture);
  };
  await waitCsdnEditor(navigating.win,2200);assert.ok(snapshots>1);
  const normal=fixture();
  const n=await fillCsdnBody(normal.win,'<p>完整正文 &lt;script&gt;</p>',100);
  assert.equal(n,13); assert.equal(normal.writes(),1); assert.equal(normal.actual(),'<p>完整正文 &lt;script&gt;</p>'); assert.deepEqual(normal.events,['change','update']);
  const notReady=fixture({ready:false});
  await assert.rejects(fillCsdnBody(notReady.win,'<p>正文</p>',50),/CKEditor.*未就绪/); assert.equal(notReady.writes(),0);
  const noCallback=fixture({callback:false}); const t=Date.now();
  await assert.rejects(fillCsdnBody(noCallback.win,'<p>正文</p>',30),/CSDN.*正文.*超时/); assert.ok(Date.now()-t<500);
  const unresponsive=fixture({unresponsive:true});
  await assert.rejects(fillCsdnBody(unresponsive.win,'<p>正文</p>',30),/CSDN.*正文.*超时/);
  const empty=fixture({readback:''}); await assert.rejects(fillCsdnBody(empty.win,'<p>正文</p>',50),/回读.*空/);
  const source=fs.readFileSync(path.join(__dirname,'../src/main/platform/executor.ts'),'utf8');
  assert.match(source,/spec\.key === 'csdn'[\s\S]*?fillCsdnBody\(win, html, stepTimeout\)/,'CSDN body fill must use main-page CKEditor without probing child frames');
  // Exercise the compiled executor, not only the standalone helper. A body iframe
  // that never settles must never be entered on the CSDN native-editor path.
  const {fillEditor,publish}=require('../dist/main/platform/executor.js');
  const {SPECS}=require('../dist/main/platform/specs.js');
  for (const hangs of [false,true]) {
    const sim=fixture({unresponsive:hangs}); let children=0; let clicks=0;
    const native=sim.win.webContents.executeJavaScript;
    sim.win.webContents.executeJavaScript=(script,gesture)=>script.includes("const message = '今日发文额度已用完'") ? Promise.resolve(false) : native(script,gesture);
    const main=sim.win.webContents.mainFrame;
    main.url='https://mp.csdn.net/mp_blog/creation/editor';
    main.frames=[{name:'cke_editor',url:'about:blank',frames:[],executeJavaScript(){children++;return new Promise(()=>{})}}];
    main.executeJavaScript=async script=>{
      if(script.includes('globalThis.CKEDITOR'))return native(script);
      if(script.includes('el.click();'))clicks++;
      if(script.includes('return String(String(v'))return '回归标题';
      if(script.includes('el.focus();'))return '0';
      return true;
    };
    sim.win.webContents.getURL=()=>main.url;
    const p={title:'回归标题',content:'完整正文 <script>',tags:[]};
    if(hangs)await assert.rejects(publish(sim.win,SPECS.csdn,p,{stepTimeoutMs:30}),/CSDN.*(?:正文|加载).*超时/);
    else await fillEditor(sim.win,SPECS.csdn,p,{stepTimeoutMs:1500});
    assert.equal(children,0,'CSDN must not enter an unresponsive body iframe');
    assert.equal(clicks,0,'body failure must not reach a publish click');
  }
  console.log('CSDN native editor: complete content, readiness, callback/renderer timeout, empty readback and actual executor with hanging iframe PASS');
})().catch(e=>{console.error(e);process.exitCode=1});
