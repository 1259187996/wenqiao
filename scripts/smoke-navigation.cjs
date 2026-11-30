'use strict'
const assert=require('node:assert/strict')
const fs=require('node:fs'),{stripTypeScriptTypes}=require('node:module'),path=require('node:path')
const source=fs.readFileSync(path.join(__dirname,'../src/renderer/src/lib/navigation-guards.ts'),'utf8')
const js=stripTypeScriptTypes(source).replace(/export\s*\{\s*\};?/g,'').replace(/export\s+class\s+NavigationGuards/,'module.exports.NavigationGuards = class NavigationGuards')
const moduleBox={exports:{}};new Function('exports','module',js)(moduleBox.exports,moduleBox)
assert.equal(typeof moduleBox.exports.NavigationGuards,'function','navigation guards controller is implemented')
const guards=new moduleBox.exports.NavigationGuards();let moved=0
assert.equal(guards.request(()=>moved++),true)
const release=guards.register(()=>false)
assert.equal(guards.request(()=>moved++),false);assert.equal(moved,1)
release();assert.equal(guards.request(()=>moved++),true);assert.equal(moved,2)
const release2=guards.register(()=>true);assert.equal(guards.request(()=>moved++),true);release2()
console.log('Navigation: cancel, confirm, release and no-guard PASS')
