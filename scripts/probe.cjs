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

const HEAD = `const t = (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 90);
return JSON.stringify({ url: location.href, title: document.title, head: t });`

async function main() {
  const id = Number(process.argv[2] || 26)
  const urls = process.argv.slice(3)
  for (const url of urls) {
    const out = await evalIn(id, url, HEAD, 5000)
    console.log(url, '=>', out)
  }
}

main().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})
