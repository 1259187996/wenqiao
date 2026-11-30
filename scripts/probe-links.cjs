const fs = require('fs')
const path = require('path')

const portFile = path.join(process.env.APPDATA, 'muyu-dispatch', 'muyu-port.json')
const { port } = JSON.parse(fs.readFileSync(portFile, 'utf8'))
const base = `http://127.0.0.1:${port}`

async function evalIn(accountId, url, code, waitMs = 5000) {
  const res = await fetch(`${base}/api/accounts/${accountId}/eval`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, url, waitMs }),
  })
  const text = await res.text()
  if (!res.ok) return `HTTP ${res.status}: ${text.slice(0, 200)}`
  return JSON.parse(text).result
}

// 把首页里所有指向「登录/创作/写文章」的链接找出来，据此定位作者后台
const CODE = `const vis = (n) => { const r = n.getBoundingClientRect(); return !!(r.width || r.height); };
const links = [...document.querySelectorAll('a')].map((a) => ({ text: (a.innerText || '').replace(/\\s+/g, '').slice(0, 12), href: a.href })).filter((x) => x.text && /登录|创作|写|发布|注册/.test(x.text));
const all = [...document.querySelectorAll('a')].map((a) => a.href).filter((h) => /mpfe|login|console|creator|publish/i.test(h)).slice(0, 10);
return JSON.stringify({ url: location.href, links: links.slice(0, 8), candidates: [...new Set(all)] });`

async function main() {
  const id = Number(process.argv[2])
  const url = process.argv[3]
  console.log(await evalIn(id, url, CODE, 6000))
}

main().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})
