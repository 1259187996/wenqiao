/**
 * 一次性数据迁移：%APPDATA%\Electron → %APPDATA%\muyu-dispatch
 *
 * 背景：以 `electron dist/main/index.js` 启动时 app.getName() 返回 "Electron"，
 * userData 落到 %APPDATA%\Electron，与独立服务/MCP 用的 %APPDATA%\muyu-dispatch
 * 成了两个互不相干的库。修复 setName 后需要把已有数据（含登录态 Partitions）搬过去。
 *
 * 用法：node scripts/migrate-userdata.cjs
 */
const fs = require('node:fs')
const path = require('node:path')
const Database = require('better-sqlite3')

const APP = 'muyu-dispatch'
const roaming = process.env.APPDATA
const target = path.join(roaming, APP)
const legacy = path.join(roaming, 'Electron')
const DB = 'muyu-dispatch.db'

if (!fs.existsSync(legacy)) {
  console.log('没有历史目录，无需迁移。')
  process.exit(0)
}

// 1) 若目标目录已存在且是测试数据，先备份，别直接删
if (fs.existsSync(target)) {
  const backup = `${target}.bak-${Date.now()}`
  fs.renameSync(target, backup)
  console.log('已备份原目标目录 →', backup)
}
fs.mkdirSync(target, { recursive: true })

// 2) 用 VACUUM INTO 做一致性快照（避免 WAL 未落盘导致数据残缺）
const src = path.join(legacy, DB)
let copiedDb = false
if (fs.existsSync(src)) {
  try {
    const db = new Database(src, { readonly: true })
    db.exec(`VACUUM INTO '${path.join(target, DB).replace(/\\/g, '/')}'`)
    db.close()
    copiedDb = true
    console.log('已迁移数据库 →', path.join(target, DB))
  } catch (e) {
    console.warn('数据库迁移失败：', e.message)
  }
}

// 3) 登录态（Cookie / localStorage）在 Partitions 下，一并搬过去
const parts = path.join(legacy, 'Partitions')
if (fs.existsSync(parts)) {
  const dst = path.join(target, 'Partitions')
  fs.cpSync(parts, dst, { recursive: true })
  console.log('已迁移登录态 Partitions →', dst)
}

// 4) 迁移日志，方便回溯
const logs = path.join(legacy, 'logs')
if (fs.existsSync(logs)) {
  fs.cpSync(logs, path.join(target, 'logs'), { recursive: true })
  console.log('已迁移日志')
}

console.log(copiedDb ? '\n迁移完成。' : '\n迁移未完成，请检查上面的报错。')
