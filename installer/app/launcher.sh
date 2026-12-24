#!/bin/bash
# Ximi Installer.app entry point — runs the bundled zero-dependency installer.
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
NODE_BIN="${XIMI_NODE:-}"
if [ -z "$NODE_BIN" ] || [ ! -x "$NODE_BIN" ]; then
  for cand in "$(command -v node 2>/dev/null || true)" /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -n "$cand" ] && [ -x "$cand" ]; then NODE_BIN="$cand"; break; fi
  done
fi

if [ -z "$NODE_BIN" ] || ! "$NODE_BIN" -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 20 ? 0 : 1)' >/dev/null 2>&1; then
  /usr/bin/osascript -e 'display alert "Ximi Installer" message "Ximi Installer needs Node.js 20 or newer. Install it from https://nodejs.org, then run the installer again." as critical' >/dev/null 2>&1 || true
  exit 1
fi

RES_DIR="$(cd "$HERE/../Resources" && pwd)"
exec "$NODE_BIN" "$RES_DIR/install.mjs" "$@"
