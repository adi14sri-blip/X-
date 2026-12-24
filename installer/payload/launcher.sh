#!/bin/bash
# Ximi.app launcher — starts the bundled zero-dependency Ximi server and opens
# the browser. Quitting this process (Ctrl+C, SIGTERM or Activity Monitor)
# stops the server it started.
set -u

APP_CONTENTS="$(cd "$(dirname "$0")/.." && pwd)"
RES_DIR="$APP_CONTENTS/Resources/app"
UI="${XIMI_NO_GUI:-0}"

alert() {
  if [ "$UI" != "1" ]; then
    /usr/bin/osascript -e "display alert \"Ximi\" message \"$1\" as ${2:-informational}" >/dev/null 2>&1 || true
  fi
}

find_node() {
  if [ -n "${XIMI_NODE:-}" ] && [ -x "${XIMI_NODE}" ]; then echo "$XIMI_NODE"; return 0; fi
  local cand
  for cand in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -n "$cand" ] && [ -x "$cand" ]; then echo "$cand"; return 0; fi
  done
  return 1
}

NODE_BIN="$(find_node || true)"
if [ -z "$NODE_BIN" ] || ! "$NODE_BIN" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' >/dev/null 2>&1; then
  alert "Ximi needs Node.js 20 or newer. Install it from https://nodejs.org (or: brew install node), then open Ximi again." critical
  exit 1
fi

CURL_BIN="${CURL_BIN:-/usr/bin/curl}"
NC_BIN="${NC_BIN:-/usr/bin/nc}"
[ -x "$CURL_BIN" ] || CURL_BIN="$(command -v curl || true)"
[ -x "$NC_BIN" ] || NC_BIN="$(command -v nc || true)"

LOG_DIR="${XIMI_LOG_DIR:-$HOME/Library/Logs/Ximi}"
mkdir -p "$LOG_DIR" 2>/dev/null || LOG_DIR="${TMPDIR:-/tmp}"
LOG_FILE="$LOG_DIR/server.log"

health() {
  [ -n "$CURL_BIN" ] && "$CURL_BIN" -fsS --max-time 1 "http://127.0.0.1:$1/api/health" 2>/dev/null | /usr/bin/grep -q '"app":"Ximi"'
}
port_open() {
  [ -n "$NC_BIN" ] && "$NC_BIN" -z 127.0.0.1 "$1" >/dev/null 2>&1
}
open_browser() {
  if [ "${XIMI_NO_OPEN:-0}" = "1" ]; then return 0; fi
  if [ "$(uname -s)" = "Darwin" ]; then
    /usr/bin/open "http://127.0.0.1:$1/" >/dev/null 2>&1 || true
  else
    (command -v xdg-open >/dev/null 2>&1 && xdg-open "http://127.0.0.1:$1/" >/dev/null 2>&1) || true
  fi
}

BASE_PORT="${PORT:-3000}"
LAST_PORT=$((BASE_PORT + 9))

# Reuse an existing Ximi server if one is already listening nearby.
for p in $(seq "$BASE_PORT" "$LAST_PORT"); do
  if health "$p"; then
    open_browser "$p"
    exit 0
  fi
done

PORT_TO_USE=""
for p in $(seq "$BASE_PORT" "$LAST_PORT"); do
  if ! port_open "$p"; then PORT_TO_USE="$p"; break; fi
done
if [ -z "$PORT_TO_USE" ]; then
  alert "No free port between $BASE_PORT and $LAST_PORT. Set PORT to a free port and try again." critical
  exit 1
fi

echo "[$(date '+%Y-%m-%d %H:%M:%S')] starting Ximi on http://127.0.0.1:$PORT_TO_USE" >> "$LOG_FILE"
PORT="$PORT_TO_USE" HOST="${HOST:-127.0.0.1}" "$NODE_BIN" "$RES_DIR/server.mjs" >> "$LOG_FILE" 2>&1 &
SERVER_PID=$!

CLEANED=0
cleanup() {
  if [ "$CLEANED" = "1" ]; then return 0; fi
  CLEANED=1
  kill "$SERVER_PID" 2>/dev/null || true
  wait "$SERVER_PID" 2>/dev/null || true
}
trap cleanup EXIT
trap 'cleanup; exit 0' INT TERM HUP

for _ in $(seq 1 75); do
  if health "$PORT_TO_USE"; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    alert "Ximi's server stopped while starting. See $LOG_FILE for details." critical
    exit 1
  fi
  sleep 0.2
done
if ! health "$PORT_TO_USE"; then
  alert "Ximi did not start in time. See $LOG_FILE for details." critical
  exit 1
fi

open_browser "$PORT_TO_USE"
wait "$SERVER_PID"
