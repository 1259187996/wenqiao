import fs from 'node:fs'
import path from 'node:path'

/** Write launchers for a CLI script using the client's Electron/Node executable. */
export function writeCliRuntime(dir: string, executable: string): void {
  fs.mkdirSync(dir, { recursive: true })

  // Single quotes suppress all shell expansion; reopen around literal apostrophes.
  const shellExecutable = "'" + executable.replace(/'/g, "'\\''") + "'"
  const shellPath = path.join(dir, 'wenqiao-runtime.sh')
  fs.writeFileSync(shellPath, `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${shellExecutable} "$@"\n`, 'utf8')
  // chmod also repairs permissions when replacing a previously non-executable file.
  fs.chmodSync(shellPath, 0o755)

  // Batch files expand percent signs even inside quotes. Disable delayed expansion
  // to preserve literal exclamation marks in both the executable and supplied args.
  const cmdExecutable = executable.replace(/%/g, '%%')
  fs.writeFileSync(path.join(dir, 'wenqiao-runtime.cmd'), [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'set "ELECTRON_RUN_AS_NODE=1"',
    `"${cmdExecutable}" %*`,
    'exit /b %errorlevel%',
    '',
  ].join('\r\n'), 'utf8')
}
