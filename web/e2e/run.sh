#!/usr/bin/env bash
# Usage: [E2E_RUN=spiko|roll|sealed|treasury|classic] e2e/run.sh pages|try|play [width]   (needs "npm run preview" running and a bhn profile)
set -euo pipefail
cd "$(dirname "$0")/.."
profile=${E2E_PROFILE:-overnight-qa}
# bhn starts the browser and leaves a harness daemon connected to it under the profile name
bhn "$profile" url >/dev/null
mkdir -p shots
E2E_MODE=$1 E2E_WIDTH=${2:-1200} BU_NAME=$profile browser-harness -c "$(<e2e/drive.py)"
