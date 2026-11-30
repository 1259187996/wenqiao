#!/bin/sh
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
if [ -n "${MUYU_DATA_DIR:-}" ]; then
  RUNTIME_DIR=$MUYU_DATA_DIR
elif [ "$(uname -s)" = Darwin ]; then
  RUNTIME_DIR="$HOME/Library/Application Support/muyu-dispatch"
else
  RUNTIME_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/muyu-dispatch"
fi
if [ -f "$RUNTIME_DIR/wenqiao-runtime.sh" ]; then
  exec sh "$RUNTIME_DIR/wenqiao-runtime.sh" "$SCRIPT_DIR/wenqiao.mjs" "$@"
fi
# Source checkout fallback; a restarted desktop client supplies its own runtime.
if command -v node >/dev/null 2>&1; then
  exec node "$SCRIPT_DIR/wenqiao.mjs" "$@"
fi
printf '%s\n' '{"ok":false,"error":{"code":"RUNTIME_UNAVAILABLE","message":"请先启动或更新文桥客户端，以生成 CLI 运行时入口。"}}' >&2
exit 1
