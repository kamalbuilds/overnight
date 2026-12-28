#!/bin/bash
# Testnet only. Can a seller fake a lender fault by tampering with the resources of
# their own repurchase transaction? Opens a real repo, then sends repurchase with
#   A  the lender's share trustline removed from the footprint
#   B  the lender's share trustline declared read only
#   C  the instruction limit cut to 60 percent
#   D  untouched (control, must succeed)
# A, B and C must fail as a whole and leave the repo Open.
# Usage: threat/testnet/footprint.sh DESK_WASM   (keys go to a gitignored .stellar folder)
set -euo pipefail
WASM=$1
HERE="$(cd "$(dirname "$0")" && pwd)"
export STELLAR_CONFIG_HOME="$HERE/.stellar"
mkdir -p "$STELLAR_CONFIG_HOME"
N=(--network testnet)
t() { perl -e 'alarm shift; exec @ARGV or die' 120 "$@"; }
s() { t stellar "$@"; }
for k in issuer lender seller; do
  s keys address $k >/dev/null 2>&1 || s keys generate $k "${N[@]}" --fund >/dev/null 2>&1
done
ISSUER=$(s keys address issuer); LENDER=$(s keys address lender); SELLER=$(s keys address seller)
CODE=$(printf 'S%05d' $((RANDOM % 100000)) | cut -c1-4); CASHC=$(printf 'C%05d' $((RANDOM % 100000)) | cut -c1-4)
echo "issuer $ISSUER lender $LENDER seller $SELLER share $CODE test cash $CASHC"
q() { s "$@" 2>/dev/null; }
q tx new set-options --source issuer "${N[@]}" --set-required --set-revocable --set-clawback-enabled >/dev/null
for who in lender seller; do
  for c in $CODE $CASHC; do q tx new change-trust --source $who "${N[@]}" --line "$c:$ISSUER" >/dev/null; done
done
SHARE=$(q contract asset deploy --source issuer "${N[@]}" --asset "$CODE:$ISSUER")
CASH=$(q contract asset deploy --source issuer "${N[@]}" --asset "$CASHC:$ISSUER")
inv() { local src=$1 id=$2; shift 2; q contract invoke --source "$src" "${N[@]}" --id "$id" --send=yes -- "$@"; }
DESK=$(q contract deploy --source issuer "${N[@]}" --wasm "$WASM" -- --cash "$CASH")
echo "share $SHARE cash $CASH desk $DESK"
for who in $LENDER $SELLER; do
  inv issuer $SHARE set_authorized --id $who --authorize true >/dev/null
  inv issuer $CASH set_authorized --id $who --authorize true >/dev/null
  inv issuer $CASH mint --to $who --amount 20000000000 >/dev/null
done
# The test cash shares the issuer's flags, so the desk must be approved to hold cash.
inv issuer $CASH set_authorized --id $DESK --authorize true >/dev/null
inv issuer $SHARE mint --to $SELLER --amount 10000000000 >/dev/null
EXP=$(( $(date +%s) + 86400 ))
inv lender $DESK post_offer --lender $LENDER --asset $SHARE --price 10000000 --rate_bps 500 --term_secs 86400 --grace_secs 86400 --bond_bps 200 --min_units 1 --units 10000000000 --expires_at $EXP
inv seller $DESK sell --seller $SELLER --offer_id 1 --units 10000000000 --pay_to $SELLER

TL='has("trustline") and .trustline.account_id == $l and (.trustline.asset.credit_alphanum4.asset_code == $c)'
status() { q contract invoke --source issuer "${N[@]}" --id $DESK --send=no -- repo --repo_id 1 | jq -r .status; }
attack() {
  local name=$1 filter=$2
  q contract invoke --source seller "${N[@]}" --id $DESK --build-only -- repurchase --repo_id 1 --max_pay 10100000000 \
    | s tx simulate --source seller "${N[@]}" 2>/dev/null | s tx decode > "$HERE/.stellar/$name.json"
  jq --arg l "$LENDER" --arg c "$CODE" "$filter" "$HERE/.stellar/$name.json" > "$HERE/.stellar/$name.t.json"
  local changed=no; cmp -s <(jq -S . "$HERE/.stellar/$name.json") <(jq -S . "$HERE/.stellar/$name.t.json") || changed=yes
  local signed; signed=$(s tx encode < "$HERE/.stellar/$name.t.json" | s tx sign --sign-with-key seller "${N[@]}" 2>/dev/null)
  echo "== $name tampered=$changed hash=$(echo "$signed" | s tx hash "${N[@]}" 2>/dev/null)"
  echo "$signed" | s tx send "${N[@]}" > "$HERE/.stellar/$name.out" 2>&1 || true
  grep -oiE 'txFailed|tx_failed|Trapped|ResourceLimitExceeded|"tx_success"|TxSuccess|"status": *"[A-Z]+"|transaction submission failed.*' "$HERE/.stellar/$name.out" | sort -u | head -5
  echo "repo status after: $(status)"
}
R='.tx.tx.ext.v1.resources'
attack A_missing "$R.footprint.read_write |= map(select(($TL) | not))"
attack B_readonly "$R.footprint as \$f | $R.footprint.read_only += [\$f.read_write[] | select($TL)] | $R.footprint.read_write |= map(select(($TL) | not))"
attack C_instructions "$R.instructions |= (. * 0.6 | floor)"
attack D_control "."
