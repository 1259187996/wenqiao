const fs = require('fs')
const path = require('path')

const portFile = path.join(process.env.APPDATA, 'muyu-dispatch', 'muyu-port.json')
const { port } = JSON.parse(fs.readFileSync(portFile, 'utf8'))
const base = `http://127.0.0.1:${port}`

async function check(id) {
  const res = await fetch(`${base}/api/accounts/${id}/check`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  })
  const text = await res.text()
  if (!res.ok) return `HTTP ${res.status}: ${text.slice(0, 160)}`
  const j = JSON.parse(text)
  return `${j.ok ? 'ONLINE' : 'OFFLINE'} ${(j.message || '').slice(0, 120)}`
}

async function main() {
  const ids = process.argv.slice(2).map(Number)
  for (const id of ids) {
    const out = await check(id)
    console.log(id, out)
  }
}

main().catch((e) => {
  console.error('FAILED', e)
  process.exit(1)
})
