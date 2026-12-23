#!/usr/bin/env bash
# Start Ximi inside a Codespace / devcontainer (idempotent).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if curl -sf --max-time 2 http://localhost:3000/api/health >/dev/null 2>&1; then
  echo "[ximi] already running on http://localhost:3000"
  exit 0
fi

nohup node server.mjs >/tmp/ximi.log 2>&1 </dev/null &
PID=$!
sleep 1.5
if curl -sf --max-time 3 http://localhost:3000/api/health >/dev/null 2>&1; then
  echo "[ximi] started (pid $PID) on http://localhost:3000"
else
  echo "[ximi] failed to start; log follows:" >&2
  cat /tmp/ximi.log >&2 || true
  exit 1
fi
