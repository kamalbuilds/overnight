#!/usr/bin/env bash
# A finished repo, a failed lender and a sealed repo on testnet, from new accounts.
# Prints the contract ids and transaction hashes. Needs Node 22 and nothing else.
#   bench/judge.sh          all three, about four minutes
#   bench/judge.sh quick    without the sealed repo
set -euo pipefail
cd "$(dirname "$0")/../web"
[ -d node_modules/vite ] || npm ci --no-fund --no-audit
node e2e/judge.mjs
[ "${1:-}" = quick ] && exit
printf '\nA sealed repo: the price, the buy back price and the bond are not published in readable form\n'
node e2e/sealed.mjs
