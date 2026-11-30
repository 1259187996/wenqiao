const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const root = path.resolve(__dirname, '..')
const source = path.join(root, 'src/main/utils/cli-runtime.ts')
const compiled = path.join(root, 'dist/main/utils/cli-runtime.js')
assert.ok(fs.existsSync(source), 'Missing CLI runtime utility: src/main/utils/cli-runtime.ts')
if (!fs.existsSync(compiled) || fs.statSync(source).mtimeMs > fs.statSync(compiled).mtimeMs) {
  const build = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build:main'], {
    cwd: root, encoding: 'utf8', shell: process.platform === 'win32',
  })
  assert.ifError(build.error)
  assert.equal(build.status, 0, build.stdout + build.stderr)
}
const { writeCliRuntime } = require(compiled)
assert.equal(typeof writeCliRuntime, 'function')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wenqiao-cli-runtime-'))
try {
  const dir = path.join(tmp, 'nested', 'runtime with spaces')
  writeCliRuntime(dir, process.execPath)
  const shell = path.join(dir, 'wenqiao-runtime.sh')
  const cmd = path.join(dir, 'wenqiao-runtime.cmd')
  assert.ok(fs.existsSync(shell), 'Shell runtime must be written')
  assert.ok(fs.existsSync(cmd), 'CMD runtime must be written')
  const echo = path.join(tmp, 'echo Unicode 文桥 args.js')
  fs.writeFileSync(echo, 'console.log(JSON.stringify({ args: process.argv.slice(2), runAsNode: process.env.ELECTRON_RUN_AS_NODE })); process.exitCode = Number(process.env.RUNTIME_TEST_EXIT || 0)\n')
  const args = ['Unicode 文桥 🚀', 'two words', '$HOME $(echo unexpected)', "apostrophe's", '"quoted"', '', 'line\nbreak', '100%', '!literal!']
  if (process.platform !== 'win32') {
    function checkShell() {
      assert.equal(fs.statSync(shell).mode & 0o777, 0o755, 'Launcher must be executable with mode 0755')
      const result = spawnSync(shell, [echo, ...args], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '0' } })
      assert.ifError(result.error)
      assert.equal(result.status, 0, result.stderr)
      assert.deepEqual(JSON.parse(result.stdout), { args, runAsNode: '1' })
      const failed = spawnSync(shell, [echo], { encoding: 'utf8', env: { ...process.env, RUNTIME_TEST_EXIT: '7' } })
      assert.equal(failed.status, 7, 'Launcher must preserve CLI exit status')
    }
    checkShell()
    const quotedExecutable = path.join(tmp, "runtime's $dollar node")
    fs.symlinkSync(process.execPath, quotedExecutable)
    fs.chmodSync(shell, 0o600)
    writeCliRuntime(dir, quotedExecutable)
    checkShell()
  }
  const cmdExecutable = 'C:\\Program Files\\文桥 100%RUNTIME_TEST% !literal!\\electron.exe'
  writeCliRuntime(dir, cmdExecutable)
  const batch = fs.readFileSync(cmd, 'utf8')
  assert.ok(batch.includes('setlocal DisableDelayedExpansion'), 'CMD must disable delayed expansion')
  assert.ok(batch.includes('set "ELECTRON_RUN_AS_NODE=1"'), 'CMD must set RunAsNode')
  assert.ok(batch.includes('"' + cmdExecutable.replace(/%/g, '%%') + '" %*'), 'CMD must quote executable, escape percent and forward args')
  assert.ok(batch.includes('exit /b %errorlevel%'), 'CMD must preserve CLI exit status')
  assert.ok(batch.includes('\r\n'), 'CMD must use Windows line endings')
  console.log('PASS CLI runtime: launcher creation, shell argv/environment/exit status, executable quoting, chmod and CMD escaping')
  if (process.platform !== 'win32') console.log('NOTE CMD execution not tested on this host; generated CMD text is asserted')
} finally {
  // tmp is the exact private directory returned by mkdtempSync above.
  fs.rmSync(tmp, { recursive: true, force: true })
}
