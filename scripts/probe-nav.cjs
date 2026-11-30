const fs = require('fs')
const path = require('path')

const portFile = path.join(process.env.APPDATA, 'muyu-dispatch', 'muyu-port.json')
const { port } = JSON.parse(fs.readFileSync(portFile, 'utf8'))
const base = `http://127.0.0.1:${port}`

async function evalIn(accountId, payload) {
  const res = await fetch(`${base}/api/accounts/${accountId}/eval`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  })
  const text = await res.text()
  if (!res.ok) return `HTTP ${res.status}: ${text.slice(0, 200)}`
  return JSON.parse(text).result
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function main() {
  const id = Number(process.argv[2])
  const target = process.argv[3]
  // 不通过 loadURL 导航（会被 ERR_ABORTED 打断），改成页面内跳转 + 轮询
  console.log('navigate:', await evalIn(id, { code: `location.href = ${JSON.stringify(target)}; return 'ok'` }))
  for (let i = 0; i < 8; i++) {
    await sleep(2500)
    const out = await evalIn(id, {
      code: `const t = (document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 100);
             return JSON.stringify({ url: location.href, title: document.title, head: t, ready: document.readyState })`,
    })
    console.log(i, out)
    if (String(out).includes('"ready":"complete"')) break
  }
}

main().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})
