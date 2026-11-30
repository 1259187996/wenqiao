#!/usr/bin/env node
// 托盘图标必须跟 app 一起进 asar：build/ 是 electron-builder 的 buildResources，
// 只用来生成 exe 图标，不会被打进安装包。所以启动时从 build/ 读托盘图标会在
// 安装版里直接找不到（开发版却正常，很容易漏）。
const fs = require('node:fs'),
  path = require('node:path')
const root = path.resolve(__dirname, '..')
const target = path.join(root, 'dist/main/assets')
fs.mkdirSync(target, { recursive: true })
let copied = 0
for (const [from, to] of [
  ['build/icon-32.png', 'tray.png'],
  ['build/icon-64.png', 'tray@2x.png'],
]) {
  const src = path.join(root, from)
  if (!fs.existsSync(src)) {
    console.warn(`跳过缺失的托盘图标：${from}`)
    continue
  }
  fs.copyFileSync(src, path.join(target, to))
  copied++
}
console.log(`Bundled ${copied} tray icon(s)`)
