#!/usr/bin/env bash
# Usage: e2e/run.sh pages|try [width]   (needs "npm run preview" running and a bhn profile)
set -euo pipefail
cd "$(dirname "$0")/.."
profile=${E2E_PROFILE:-overnight-qa}
port=$(bhn ls --running | awk -v p="$profile" '$1==p {print $2}')
ws=$(curl -s --max-time 5 "http://127.0.0.1:$port/json/version" | python3 -c 'import sys,json;print(json.load(sys.stdin)["webSocketDebuggerUrl"])')
mkdir -p shots
E2E_MODE=$1 E2E_WIDTH=${2:-1200} BU_NAME=$profile BU_CDP_WS=$ws browser-harness -c "$(cat e2e/drive.py)"
