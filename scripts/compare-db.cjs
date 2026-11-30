// 诊断脚本：对比两个 userData 目录下的数据库内容
const path = require('node:path')
const Database = require('better-sqlite3')

const dirs = {
  '污染目录 %APPDATA%\\muyu-dispatch': path.join(process.env.APPDATA, 'muyu-dispatch', 'muyu-dispatch.db'),
  '真实目录 %APPDATA%\\Electron': path.join(process.env.APPDATA, 'Electron', 'muyu-dispatch.db'),
}

for (const [label, p] of Object.entries(dirs)) {
  console.log('=====', label)
  try {
    const c = new Database(p, { readonly: true })
    const arts = c.prepare('select id,title from articles').all()
    const accs = c.prepare('select id,platform,status from accounts').all()
    const dists = c.prepare('select id,platform,status from distributions').all()
    console.log('  文章', arts.length, JSON.stringify(arts.map((a) => a.title)))
    console.log('  账号', accs.length, JSON.stringify(accs))
    console.log('  任务', dists.length, JSON.stringify(dists))
    c.close()
  } catch (e) {
    console.log('  读取失败:', e.message)
  }
}
