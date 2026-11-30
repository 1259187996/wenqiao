/* 离线用例：锁住「发布」按钮的等待节奏。不启动 Electron、不连浏览器。 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const { stripTypeScriptTypes } = require('node:module')

const root = path.resolve(__dirname, '..')

function load(relative) {
  const file = path.resolve(root, relative)
  const source = stripTypeScriptTypes(fs.readFileSync(file, 'utf8'), { mode: 'transform' })
  const names = [...source.matchAll(/export\s+(?:async\s+)?(?:function|class|const)\s+(\w+)/g)].map((m) => m[1])
  const code = source.replace(/export\s+(?=async function|function|class|const)/g, '') + `\nmodule.exports={${names.join(',')}};`
  const mod = { exports: {} }
  vm.runInNewContext(code, { module: mod, exports: mod.exports, require, console, process, setTimeout, clearTimeout }, { filename: file })
  return mod.exports
}

/** 假时钟：`now()` 只随显式推进走，配合注入的 sleep 一起用，用例因此零等待。 */
function fakeClock() {
  let t = 0
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms
    },
    advance: (ms) => {
      t += ms
    },
  }
}

/** 依次返回给定状态序列，用尽后一直返回最后一个。 */
function scripted(states) {
  let i = 0
  const calls = []
  const probe = async () => {
    const state = states[Math.min(i, states.length - 1)]
    calls.push(state)
    i += 1
    return state
  }
  return { probe, calls }
}

async function main() {
  const { waitForPublishButton } = load('src/main/platform/publish-readiness.ts')

  // 1. 已可点：一次探测就返回，不睡、不打日志
  {
    const clock = fakeClock()
    const { probe, calls } = scripted(['ok'])
    const logs = []
    const state = await waitForPublishButton(probe, (m) => logs.push(m), { now: clock.now, sleep: clock.sleep })
    assert.equal(state, 'ok')
    assert.equal(calls.length, 1)
    assert.equal(logs.length, 0)
  }

  // 2. 真机复现的那条时序：disabled 约 1 秒后变 ok，必须等到 ok
  {
    const clock = fakeClock()
    // 每 300ms 探一次，前 3 次 disabled（≈900ms），第 4 次 ok
    const { probe, calls } = scripted(['disabled', 'disabled', 'disabled', 'ok'])
    const logs = []
    const state = await waitForPublishButton(probe, (m) => logs.push(m), { now: clock.now, sleep: clock.sleep })
    assert.equal(state, 'ok', '按钮稍后变可点时不能判成不可点')
    assert.equal(calls.length, 4)
    assert.equal(logs.length, 1, '同一状态只在第一次变化时提示一次')
    assert.match(logs[0], /暂不可点/)
  }

  // 3. 一直禁用：用满 disabledMs 后返回 disabled（交给调用方做补选话题）
  {
    const clock = fakeClock()
    const { probe, calls } = scripted(['disabled'])
    const state = await waitForPublishButton(probe, () => {}, { now: clock.now, sleep: clock.sleep, disabledMs: 1500, pollMs: 300 })
    assert.equal(state, 'disabled')
    assert.ok(clock.now() >= 1500, `应等满预算，实际 ${clock.now()}ms`)
    assert.ok(clock.now() < 1800, `不应超出预算太多，实际 ${clock.now()}ms`)
    assert.ok(calls.length >= 6)
  }

  // 4. 一直没有按钮：missing 的预算比 disabled 短，不该陪着等 8 秒
  {
    const clock = fakeClock()
    const { probe } = scripted(['missing'])
    const state = await waitForPublishButton(probe, () => {}, { now: clock.now, sleep: clock.sleep })
    assert.equal(state, 'missing')
    assert.ok(clock.now() >= 2000 && clock.now() < 2400, `missing 预算应为 2000ms，实际 ${clock.now()}ms`)
  }

  // 5. missing → disabled → ok 的过程里，两种提示各打一次
  {
    const clock = fakeClock()
    const { probe } = scripted(['missing', 'missing', 'disabled', 'ok'])
    const logs = []
    const state = await waitForPublishButton(probe, (m) => logs.push(m), { now: clock.now, sleep: clock.sleep })
    assert.equal(state, 'ok')
    assert.equal(logs.length, 2)
    assert.match(logs[0], /还没渲染出来/)
    assert.match(logs[1], /暂不可点/)
  }

  // 6. 探测本身抛错时不要把整个发布吞掉：让异常冒给调用方
  {
    const clock = fakeClock()
    let first = true
    const probe = async () => {
      if (first) {
        first = false
        throw new Error('frame 已销毁')
      }
      return 'ok'
    }
    await assert.rejects(
      () => waitForPublishButton(probe, () => {}, { now: clock.now, sleep: clock.sleep }),
      /frame 已销毁/,
    )
  }

  console.log('PASS publish readiness waits out the transient disabled state instead of failing on the first probe')
}

main().catch((error) => {
  console.error('FAIL:', error.message)
  process.exitCode = 1
})
