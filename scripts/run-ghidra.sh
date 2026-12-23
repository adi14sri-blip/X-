#!/usr/bin/env bash
# Ximi — run Ghidra headless analysis on a binary and export Ximi JSON.
# Usage: scripts/run-ghidra.sh <binary> <out.json>
set -euo pipefail

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <binary> <out.json>" >&2
  exit 1
fi

BIN="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"
OUT="$(mkdir -p "$(dirname "$2")" && cd "$(dirname "$2")" && pwd)/$(basename "$2")"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

find_ghidra() {
  if [ -n "${GHIDRA_HOME:-}" ] && [ -x "$GHIDRA_HOME/support/analyzeHeadless" ]; then
    echo "$GHIDRA_HOME"; return 0
  fi
  for candidate in \
    /opt/ghidra /opt/ghidra_* \
    "$HOME"/ghidra* "$HOME"/tools/ghidra* \
    /workspace/ghidra* /usr/local/ghidra* \
    /Applications/ghidra* /Applications/Ghidra*; do
    if [ -x "$candidate/support/analyzeHeadless" ]; then echo "$candidate"; return 0; fi
  done
  return 1
}

GHIDRA="$(find_ghidra || true)"
if [ -z "$GHIDRA" ]; then
  cat >&2 <<'EOF'
Ghidra was not found. Set GHIDRA_HOME to your Ghidra installation, or install it:

  # Example for Linux / Codespaces (adjust version to the current release)
  curl -L -o /tmp/ghidra.zip https://github.com/NationalSecurityAgency/ghidra/releases/download/Ghidra_11.4_build/ghidra_11.4_PUBLIC_20250826.zip
  unzip -q /tmp/ghidra.zip -d /opt && ln -sfn /opt/ghidra_11.4_PUBLIC /opt/ghidra

EOF
  exit 1
fi

echo "[ximi] Ghidra: $GHIDRA"
echo "[ximi] Target: $BIN"
echo "[ximi] Export: $OUT"

TMP_PROJ="$(mktemp -d "${TMPDIR:-/tmp}/ximi-ghidra-XXXXXX")"
trap 'rm -rf "$TMP_PROJ"' EXIT

"$GHIDRA/support/analyzeHeadless" "$TMP_PROJ" Ximi \
  -import "$BIN" \
  -scriptPath "$ROOT/scripts" \
  -postScript ExportXimi.java "$OUT" \
  -analysisTimeoutPerFile 300 \
  -deleteProject

echo "[ximi] Done: $OUT"
