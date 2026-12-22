#!/usr/bin/env bash
set -euo pipefail
STATE="$HOME/.bermooda"
for name in tunnel backend; do
  PID_FILE="$STATE/$name.pid"
  if [[ -f "$PID_FILE" ]]; then
    PID="$(cat "$PID_FILE")"
    kill "$PID" 2>/dev/null || true
    rm -f "$PID_FILE"
  fi
done
echo "✅ فرایندهای تونل و سرور برمودا متوقف شدند."
