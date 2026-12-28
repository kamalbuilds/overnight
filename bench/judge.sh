#!/usr/bin/env bash
# A finished repo, a failed lender, a partial roll, a sealed repo and a treasury with a limited key on testnet, from new accounts.
# Prints the contract ids and transaction hashes. Needs Node 22 or newer and nothing else.
#   bench/judge.sh          all five, about seven minutes
#   bench/judge.sh quick    the first two, about one minute
set -euo pipefail
cd "$(dirname "$0")/../web"
[ -d node_modules/vite ] || npm ci --no-fund --no-audit
node e2e/judge.mjs
[ "${1:-}" = quick ] && exit
printf '\nPart of a repo comes back and the rest moves to a second lender, in one transaction\n'
node e2e/roll.mjs
printf '\nA sealed repo: the price, the buy back price and the bond are not published in readable form\n'
node e2e/sealed.mjs
printf '\nA treasury account: its limited key can post offers and deliver, and nothing else\n'
node e2e/treasury.mjs
