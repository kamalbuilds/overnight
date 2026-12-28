#!/usr/bin/env bash
# Overnight on Stellar testnet, end to end, from fresh friendbot accounts.
#
#   bench/demo.sh            deploy, then play every scenario
#   bench/demo.sh deploy     deploy, seed standing offers, write deployments/testnet.json
#   bench/demo.sh faucet     deploy spiko_faucet, grant its roles, try it from a new account
#   bench/demo.sh renew      replace the maker's standing offers with fresh 7 day ones
#   bench/demo.sh weekend    sell into the standing three day offer from a new account, buy back,
#                              and record that repo and offer for the home page
#   bench/demo.sh play       play the scenarios against that deployment
#   bench/demo.sh finish     after the term and windows end: close the default and claim
#                              the failed delivery that `play` left open (about 2 hours)
#
# Needs stellar CLI 30, jq, curl, git and timeout. Keys are written only under .stellar/
# (gitignored). Testnet only.
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="/opt/homebrew/opt/rustup/bin:/opt/homebrew/bin:$PATH"

NET=testnet
RPC=https://soroban-testnet.stellar.org
HORIZON=https://horizon-testnet.stellar.org
CASH=CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
USDC=USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
OUT=deployments/testnet.json
U=10000000
GRANT=100000000 # what the Spiko faucet mints: 1,000 shares at 5 decimals
WEEKEND=259200  # three days

TMP=$(mktemp -d)
LOG="$TMP/log"
trap 'rm -rf "$TMP"' EXIT
MODE=${1:-all}
case $MODE in all | deploy | play | finish | faucet | renew | weekend) ;; *) echo "usage: $0 [deploy|play|finish|faucet|renew|weekend]" >&2; exit 2 ;; esac
if [ "$MODE" = all ]; then
  bench/demo.sh deploy && exec bench/demo.sh play
  exit 1
fi
if [ "$MODE" = deploy ]; then
  CFG="$PWD/.stellar/demo-$(date +%s)"
  mkdir -p "$CFG"
  chmod 700 "$CFG"
  echo "$CFG" >"$PWD/.stellar/current"
else
  [ -f "$OUT" ] && [ -f .stellar/current ] || { echo "run bench/demo.sh deploy first" >&2; exit 1; }
  CFG=$(cat .stellar/current)
fi
RUN=$(date +%s)

miss() { echo "overnight: $*" >&2; [ -s "$LOG" ] && tail -20 "$LOG" >&2; exit 1; }
S() { timeout 120 stellar --config-dir "$CFG" "$@"; }
account() { S keys generate "$1" --network $NET --fund >"$LOG" 2>&1 || miss "friendbot $1"; }
deploy_wasm() { # wasm, constructor args... ; sets ID and HASH
  local wasm=$1
  shift
  ID=$(S contract deploy --wasm "$wasm" --source deployer --network $NET -- "$@" 2>"$LOG") || miss "deploy $wasm"
  HASH=$(txid)
}
buy_usdc() { # account name, whole USDC
  classic "$1" change-trust --line "$USDC"
  classic "$1" path-payment-strict-receive --send-asset native --send-max $(($2 * 3 * U)) \
    --destination "$(addr "$1")" --dest-asset "$USDC" --dest-amount $(($2 * U))
  step "$1 buys $2 USDC for XLM on the DEX" "$HASH"
  agree "$(cash_of "$(addr "$1")")" $(($2 * U)) "$1 USDC"
}
onboard() { # account name: share trustline, test shares from test_fund
  classic "$1" change-trust --line "$CODE:$ISSUER"
  send "$1" "$FUND" onboard --who "$(addr "$1")"
  step "onboard $1 (10,000 test shares)" "$HASH"
}
allow() { # account name: Spiko's allowlist, by Spiko's own permission manager
  send deployer "$MANAGER" grant_role --caller "$(addr deployer)" --account "$(addr "$1")" --role WLISTED
  step "allowlist $1 on the Spiko token" "$HASH"
}
addr() { S keys address "$1"; }
txid() { grep -oE 'Signing transaction: [0-9a-f]{64}' "$LOG" | tail -1 | awk '{print $NF}'; }

STEPS="$TMP/steps.jsonl"
# Steps go straight into the record, so a run that stops keeps what it did.
record() { # jq filter and its arguments
  if [ -f "$TMP/recording" ]; then
    jq "$@" "$OUT" >"$TMP/out" && cp "$TMP/out" "$OUT" || miss "record"
  fi
}
step() { # label, hash, expect (success|failed)
  [ -n "$2" ] || miss "no transaction hash for: $1"
  local row
  row=$(jq -nc --arg s "$1" --arg h "$2" --arg e "${3:-success}" '{step:$s, hash:$h, expect:$e}')
  echo "$row" >>"$STEPS"
  record --argjson r "$row" '.steps += [$r]'
  printf '  %-50s %s\n' "$1" "$2"
}
denied() { # label, contract error code, source, contract, fn args...
  local label=$1 code=$2 src=$3 id=$4
  shift 4
  if S contract invoke --id "$id" --source "$src" --network $NET --send=yes -- "$@" >"$LOG" 2>&1; then
    miss "$label: expected a refusal"
  fi
  grep -q "Error(Contract, #$code)" "$LOG" || miss "$label: wrong error"
  local row
  row=$(jq -nc --arg s "$label" --arg e "Error(Contract, #$code)" '{step:$s, refused:$e}')
  echo "$row" >>"$STEPS"
  record --argjson r "$row" '.steps += [$r]'
  printf '  %-50s refused with Error(Contract, #%s)\n' "$label" "$code"
}
send() { # source, contract, fn args... ; sets RESULT and HASH
  local src=$1 id=$2
  shift 2
  RESULT=$(S contract invoke --id "$id" --source "$src" --network $NET --send=yes -- "$@" 2>"$LOG" | tr -d '"') ||
    miss "invoke $*"
  HASH=$(txid)
}
view() { # contract, fn args...
  local id=$1
  shift
  S contract invoke --id "$id" --source deployer --network $NET --send=no -- "$@" 2>"$LOG" || miss "view $*"
}
classic() { # source, tx new subcommand and args ; sets HASH
  local src=$1
  shift
  S tx new "$@" --source "$src" --network $NET >"$LOG" 2>&1 || miss "tx $*"
  HASH=$(txid)
}
cash_of() { view $CASH balance --id "$1" | tr -d '"'; }
shares_of() { view "$SHARE" balance --id "$1" | tr -d '"'; }
credit_of() { view "$DESK" credit --who "$1" | tr -d '"'; }
repo_field() { view "$DESK" repo --repo_id "$1" | jq -r ".$2"; }
spiko_of() { view "$TOKEN" balance --account "$1" | tr -d '"'; }
agree() { [ "$1" = "$2" ] || miss "$3: got $1, want $2"; }

standing_offers() { # the four offers anyone can sell into; maker lends
  local expires
  # The longest life the desk allows (7 days), less a minute of ledger clock skew.
  expires=$(($(date +%s) + 604740))
  offer() { # price, rate, term, grace, bond
    send maker "$DESK" post_offer --lender "$(addr maker)" --asset "$SHARE" --price "$1" --rate_bps "$2" \
      --term_secs "$3" --grace_secs "$4" --bond_bps "$5" --min_units $U --units $((200 * U)) --expires_at $expires
    step "standing offer $RESULT: 200 test shares" "$HASH"
  }
  offer 9950000 500 3600 3600 200
  offer 9800000 600 604800 86400 300
  signed_offer() { # price, rate, term, raw units, label
    send maker "$DESK" post_signed_offer --lender "$(addr maker)" --asset "$TOKEN" --delivery_secs 86400 --terms \
      "{\"price\":\"$1\",\"rate_bps\":$2,\"term_secs\":$3,\"grace_secs\":86400,\"bond_bps\":300,\"min_units\":\"100000\",\"units\":\"$4\",\"expires_at\":$expires}"
    step "standing offer $RESULT: $5" "$HASH"
  }
  signed_offer 980000000 600 604800 10000000 "100 Spiko test shares, signed"
  signed_offer 990000000 500 $WEEKEND 20000000 "200 Spiko test shares, Friday to Monday, signed"
}
claim_shares() { # new account on the Spiko allowlist by its own signature; sets JK and JUDGE
  JK=judge$RUN
  account $JK
  JUDGE=$(addr $JK)
  send $JK "$FAUCET" claim --who "$JUDGE"
  step "faucet claim: allowlisted and minted 1,000 shares" "$HASH"
  agree "$(spiko_of "$JUDGE")" $GRANT "claimed amount"
}
claimer_repo() { # offer, raw units: JK sells, asks for the shares and the maker delivers; sets REPO
  local offer=$1 units=$2
  classic $JK change-trust --line "$USDC"
  send $JK "$DESK" sell --seller "$JUDGE" --offer_id "$offer" --units "$units" --pay_to "$JUDGE"
  REPO=$RESULT
  step "claimer sells $((units / 100000)) share(s) into standing offer $offer, repo $REPO" "$HASH"
  classic $JK path-payment-strict-receive --send-asset native --send-max $((5 * U)) \
    --destination "$JUDGE" --dest-asset "$USDC" --dest-amount $U
  step "claimer buys 1 USDC for the interest" "$HASH"
  send $JK "$DESK" request_return --repo_id "$REPO" --max_pay $(($(view "$DESK" owed --repo_id "$REPO" | tr -d '"') + 100000))
  step "claimer request_return repo $REPO" "$HASH"
  send maker "$DESK" deliver --repo_id "$REPO"
  step "maker delivers repo $REPO" "$HASH"
  agree "$(repo_field "$REPO" status)" 1 "status Repurchased"
  agree "$(spiko_of "$JUDGE")" $GRANT "claimer has the shares back"
  agree "$(spiko_of "$DESK")" 0 "desk Spiko shares"
}
maker_offers() { # ids of the maker's offers that still have units; optional jq condition
  local start=1 page maker
  maker=$(addr maker)
  while :; do
    page=$(view "$DESK" offers --start $start --limit 50)
    [ "$(echo "$page" | jq length)" != 0 ] || break
    echo "$page" | jq -r --arg m "$maker" ".[] | select(.lender == \$m and .units_left != \"0\" and (${1:-true})) | .id"
    start=$(($(echo "$page" | jq '.[-1].id') + 1))
  done
}

# ---------------------------------------------------------------- deploy
if [ "$MODE" = deploy ]; then
  echo "== build (ours, and Spiko's unmodified contracts)"
  timeout 900 stellar contract build >"$LOG" 2>&1 || miss "build"
  timeout 1200 bench/build-spiko.sh >"$LOG" 2>&1 || miss "build spiko"
  SPIKO_COMMIT=$(grep '^source ' "$LOG" | awk '{print $NF}')
  DESK_WASM=target/wasm32v1-none/release/desk.wasm
  FUND_WASM=target/wasm32v1-none/release/test_fund.wasm
  sum() { shasum -a 256 "$1" | cut -d' ' -f1; }

  echo "== fresh friendbot accounts"
  for n in deployer issuer maker; do account $n; done
  ISSUER=$(addr issuer) CODE=TESTFUND

  echo "== test share: AUTH_REQUIRED + REVOCABLE + CLAWBACK"
  classic issuer set-options --set-required --set-revocable --set-clawback-enabled
  step "issuer sets the three flags" "$HASH"
  SHARE=$(S contract asset deploy --asset "$CODE:$ISSUER" --source issuer --network $NET 2>"$LOG") || miss "asset deploy"
  step "deploy share asset contract" "$(txid)"
  deploy_wasm $FUND_WASM --share "$SHARE" --grant $((10000 * U))
  FUND=$ID
  step "deploy test_fund" "$HASH"
  send issuer "$SHARE" set_admin --new_admin "$FUND"
  step "share admin handed to test_fund" "$HASH"

  echo "== desk"
  deploy_wasm $DESK_WASM --cash $CASH
  DESK=$ID
  step "deploy desk" "$HASH"
  agree "$(view "$SHARE" authorized --id "$DESK")" false "desk is not authorized on the share"

  echo "== Spiko's token and permission manager"
  deploy_wasm target/spiko/permission_manager.wasm --admin "$(addr deployer)"
  MANAGER=$ID
  step "deploy Spiko permission manager" "$HASH"
  deploy_wasm target/spiko/token.wasm --owner "$(addr deployer)" --name "Test USTBL on Spiko contracts" --symbol tUSTBL --decimals 5
  TOKEN=$ID
  step "deploy Spiko token" "$HASH"
  send deployer "$TOKEN" set_permission_manager --permission_manager "$MANAGER"
  step "token uses the permission manager" "$HASH"
  for role in WLISTER MINTER; do
    send deployer "$MANAGER" grant_role --caller "$(addr deployer)" --account "$(addr deployer)" --role $role
    step "grant $role to the deployer" "$HASH"
  done

  echo "== standing offers"
  onboard maker
  buy_usdc maker 720
  allow maker
  standing_offers

  jq -n --arg net "Test SDF Network ; September 2015" --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" \
    --arg desk "$DESK" --arg desk_hash "$(sum $DESK_WASM)" --arg fund "$FUND" --arg fund_hash "$(sum $FUND_WASM)" \
    --arg share "$SHARE" --arg code "$CODE" --arg issuer "$ISSUER" --arg cash "$CASH" --arg usdc "$USDC" \
    --arg token "$TOKEN" --arg token_hash "$(sum target/spiko/token.wasm)" \
    --arg manager "$MANAGER" --arg manager_hash "$(sum target/spiko/permission_manager.wasm)" \
    --arg commit "$SPIKO_COMMIT" --arg deployer "$(addr deployer)" --arg maker "$(addr maker)" \
    --slurpfile steps <(jq -s . "$STEPS") \
    '{network:$net, deployed_at:$at,
      desk:{id:$desk, wasm_hash:$desk_hash},
      test_fund:{id:$fund, wasm_hash:$fund_hash},
      share:{sac:$share, code:$code, issuer:$issuer, test_asset:true},
      cash:{sac:$cash, asset:$usdc},
      spiko_token:{id:$token, wasm_hash:$token_hash, decimals:5, test_deployment:true},
      spiko_permission_manager:{id:$manager, wasm_hash:$manager_hash},
      spiko_source:{repo:"https://github.com/spiko-tech/stellar-contracts", commit:$commit},
      accounts:{deployer:$deployer, maker:$maker},
      pending:{}, costs:{}, steps:$steps[0]}' >"$OUT"
  bench/demo.sh faucet
  echo "== deployed: $OUT"
  echo "desk $DESK"
  exit 0
fi

touch "$TMP/recording"
get() { jq -r "$1" "$OUT"; }
DESK=$(get .desk.id) FUND=$(get .test_fund.id) SHARE=$(get .share.sac) CODE=$(get .share.code)
ISSUER=$(get .share.issuer) TOKEN=$(get .spiko_token.id) MANAGER=$(get .spiko_permission_manager.id)

# ---------------------------------------------------------------- faucet
if [ "$MODE" = faucet ]; then
  timeout 900 stellar contract build >"$LOG" 2>&1 || miss "build"
  WASM=target/wasm32v1-none/release/spiko_faucet.wasm
  deploy_wasm $WASM --token "$TOKEN" --manager "$MANAGER" --desk "$DESK" --amount $GRANT
  FAUCET=$ID
  record --arg id "$FAUCET" --arg h "$(shasum -a 256 $WASM | cut -d' ' -f1)" --arg a $GRANT \
    '.spiko_faucet = {id:$id, wasm_hash:$h, amount:$a, test_deployment:true}'
  step "deploy spiko_faucet" "$HASH"
  for role in WLISTER MINTER; do
    send deployer "$MANAGER" grant_role --caller "$(addr deployer)" --account "$FAUCET" --role $role
    step "grant $role to spiko_faucet" "$HASH"
  done

  echo "== a new account, its own signature only"
  claim_shares
  denied "second claim by the same account" 301 $JK "$FAUCET" claim --who "$JUDGE"
  agree "$(view "$MANAGER" has_role --account "$DESK" --role WLISTED)" null "desk is not allowlisted"

  SOFFER=$(maker_offers '.delivery == 1' | tail -1)
  [ -n "$SOFFER" ] || miss "no standing signed offer"
  claimer_repo "$SOFFER" 100000
  exit 0
fi

# ---------------------------------------------------------------- weekend
if [ "$MODE" = weekend ]; then
  FAUCET=$(get .spiko_faucet.id)
  WOFFER=$(maker_offers ".delivery == 1 and .term_secs == $WEEKEND and (.units_left | tonumber) >= 10000000 and .expires_at > $(date +%s)" | tail -1)
  [ -n "$WOFFER" ] || miss "no live three day offer: run bench/demo.sh renew"
  claim_shares
  claimer_repo "$WOFFER" 10000000
  # The home page shows this at once and then reads the same repo and offer again.
  record --arg at "$(date -u +%Y-%m-%dT%H:%M:%SZ)" --arg cash "$(cash_of "$DESK")" \
    --argjson r "$(view "$DESK" repo --repo_id "$REPO")" --argjson o "$(view "$DESK" offer --offer_id "$WOFFER")" \
    --arg code "$(view "$TOKEN" symbol | tr -d '"')" --argjson dec "$(view "$TOKEN" decimals)" \
    '.home = {read_at:$at, desk_cash:$cash, share:{code:$code, decimals:$dec}, repo:$r, offer:$o}'
  exit 0
fi

# ---------------------------------------------------------------- renew
if [ "$MODE" = renew ]; then
  MAKER=$(addr maker)
  for id in $(maker_offers); do
    send maker "$DESK" cancel_offer --offer_id "$id"
    step "cancel standing offer $id" "$HASH"
  done
  if [ "$(credit_of "$MAKER")" != 0 ]; then
    send maker "$DESK" withdraw --who "$MAKER"
    step "maker withdraws its credit" "$HASH"
  fi
  # 200 and 200 test shares plus 100 and 200 Spiko shares, cash and bond: 709.8 USDC.
  SHORT=$((715 * U - $(cash_of "$MAKER")))
  if [ "$SHORT" -gt 0 ]; then
    classic maker path-payment-strict-receive --send-asset native --send-max $((SHORT * 3)) \
      --destination "$MAKER" --dest-asset "$USDC" --dest-amount $SHORT
    step "maker buys USDC for XLM on the DEX" "$HASH"
  fi
  standing_offers
  exit 0
fi

# ---------------------------------------------------------------- finish
if [ "$MODE" = finish ]; then
  repo_json() { view "$DESK" repo --repo_id "$1"; }
  ID=$(get .pending.default.repo_id)
  ENDS=$(get .pending.default.grace_ends_at)
  CID=$(get .pending.claim.repo_id)
  DUE=$(get .pending.claim.deliver_by)
  CLAIMER=$(get .pending.claim.seller_key)
  LATEST=$((ENDS > DUE ? ENDS : DUE))
  NOW=$(date +%s)
  [ "$NOW" -gt $((LATEST + 15)) ] || miss "ready at $((LATEST + 15)) (unix), $((LATEST + 15 - NOW))s from now"

  LENDER=$(repo_json "$ID" | jq -r .lender)
  before=$(credit_of "$LENDER") shares=$(shares_of "$LENDER") bond=$(repo_json "$ID" | jq -r .bond)
  send deployer "$DESK" close_default --repo_id "$ID"
  step "close_default repo $ID (anyone may call)" "$HASH"
  agree "$(repo_json "$ID" | jq -r .status)" 3 "status Defaulted"
  agree "$(credit_of "$LENDER")" $((before + bond)) "lender credited the bond"
  agree "$(shares_of "$LENDER")" "$shares" "lender keeps the shares"

  SELLER=$(addr "$CLAIMER")
  owed=$(repo_json "$CID" | jq -r .owed) bond=$(repo_json "$CID" | jq -r .bond)
  before_c=$(cash_of "$SELLER")
  before_t=$(view "$TOKEN" balance --account "$SELLER" | tr -d '"')
  send "$CLAIMER" "$DESK" claim_failed --repo_id "$CID"
  step "claim_failed repo $CID: lender never delivered" "$HASH"
  agree "$(repo_json "$CID" | jq -r .status)" 2 "status FailedDelivery"
  agree "$(cash_of "$SELLER")" $((before_c + owed + bond)) "seller gets the payment back and the bond"
  agree "$(view "$TOKEN" balance --account "$SELLER" | tr -d '"')" "$before_t" "the one unit proof moved nothing"
  record '.pending.default.closed = true | .pending.claim.closed = true'
  echo "== finished"
  exit 0
fi

# ---------------------------------------------------------------- play
echo "== fresh seller and lenders"
SK=seller$RUN K1=lender1x$RUN K2=lender2x$RUN
for n in $SK $K1 $K2; do account $n; done
SELLER=$(addr $SK) L1=$(addr $K1) L2=$(addr $K2)
record --arg s "$SELLER" --arg a "$L1" --arg b "$L2" '.accounts += {seller:$s, lender1:$a, lender2:$b}'
for who in $SK $K1 $K2; do onboard $who; done
buy_usdc $SK 20
buy_usdc $K1 60
buy_usdc $K2 60

post() { # lender, price, units ; sets OFFER
  send "$1" "$DESK" post_offer --lender "$(addr "$1")" --asset "$SHARE" --price "$2" --rate_bps 500 \
    --term_secs 3600 --grace_secs 3600 --bond_bps 200 --min_units $U --units "$3" \
    --expires_at $(($(date +%s) + 518400))
  OFFER=$RESULT
}
sell() { # offer ; the seller sells 10 shares, sets REPO
  local lender before_s before_l before_c
  lender=$(view "$DESK" offer --offer_id "$1" | jq -r .lender)
  before_s=$(shares_of "$SELLER") before_l=$(shares_of "$lender") before_c=$(cash_of "$SELLER")
  send $SK "$DESK" sell --seller "$SELLER" --offer_id "$1" --units $((10 * U)) --pay_to "$SELLER"
  REPO=$RESULT
  step "sell 10 shares, open repo $REPO" "$HASH"
  agree "$(shares_of "$SELLER")" $((before_s - 10 * U)) "seller shares"
  agree "$(shares_of "$lender")" $((before_l + 10 * U)) "lender shares"
  agree "$(cash_of "$SELLER")" $((before_c + $(repo_field "$REPO" cash | tr -d '"'))) "seller cash"
  agree "$(shares_of "$DESK")" 0 "desk shares"
}
max_pay() { echo $(($(view "$DESK" owed --repo_id "$1" | tr -d '"') + 100000)); }
repurchase_ok() { # repo
  local lender cash bond before_c before_s before_cr paid max
  lender=$(repo_field "$1" lender)
  cash=$(repo_field "$1" cash | tr -d '"') bond=$(repo_field "$1" bond | tr -d '"')
  before_c=$(cash_of "$SELLER") before_s=$(shares_of "$SELLER") before_cr=$(credit_of "$lender")
  max=$(max_pay "$1")
  send $SK "$DESK" repurchase --repo_id "$1" --max_pay "$max"
  step "repurchase repo $1" "$HASH"
  agree "$RESULT" 1 "status Repurchased"
  paid=$((before_c - $(cash_of "$SELLER")))
  [ "$paid" -ge "$cash" ] && [ "$paid" -le "$max" ] || miss "paid $paid outside [$cash, $max]"
  agree "$(credit_of "$lender")" $((before_cr + paid + bond)) "lender credited owed + bond"
  agree "$(shares_of "$SELLER")" $((before_s + 10 * U)) "seller has the shares back"
  agree "$(shares_of "$DESK")" 0 "desk shares"
}
repurchase_fault() { # repo, label
  local bond before_c before_s
  bond=$(repo_field "$1" bond | tr -d '"')
  before_c=$(cash_of "$SELLER") before_s=$(shares_of "$SELLER")
  send $SK "$DESK" repurchase --repo_id "$1" --max_pay "$(max_pay "$1")"
  step "$2" "$HASH"
  agree "$RESULT" 2 "status FailedDelivery"
  agree "$(cash_of "$SELLER")" $((before_c + bond)) "seller keeps the cash and gets the bond"
  agree "$(shares_of "$SELLER")" "$before_s" "no shares moved"
}

echo "== offer"
post $K1 $U $((40 * U))
OFFER1=$OFFER
step "lender1 posts offer $OFFER1 (40 shares at 1.00)" "$HASH"

echo "== 1. sell, repurchase"
sell "$OFFER1"
SELL_HASH=$HASH
repurchase_ok "$REPO"
REPURCHASE_HASH=$HASH
owed=$(credit_of "$L1")
before=$(cash_of "$L1")
send $K1 "$DESK" withdraw --who "$L1"
step "lender1 withdraws proceeds" "$HASH"
agree "$(cash_of "$L1")" $((before + owed)) "lender1 paid out"

echo "== 2. sell, lender frozen, failed delivery pays the bond"
sell "$OFFER1"
send $K1 "$FUND" freeze --who "$L1"
step "lender1 frozen on the share" "$HASH"
repurchase_fault "$REPO" "repurchase repo $REPO: bond to seller"
send $K1 "$FUND" unfreeze --who "$L1"
step "lender1 unfrozen" "$HASH"

echo "== 3. sell, default (closed later: term 1h + grace 1h is the minimum)"
sell "$OFFER1"
DEFAULT_REPO=$REPO
DEFAULT_ENDS=$(repo_field "$REPO" grace_ends_at)
denied "close_default before grace ends" 122 deployer "$DESK" close_default --repo_id "$REPO"

echo "== 4. roll to a second lender at a lower bid, then repurchase"
sell "$OFFER1"
FIRST=$REPO
post $K2 $((U - U / 100)) $((20 * U))
OFFER2=$OFFER
step "lender2 posts offer $OFFER2 (20 shares at 0.99)" "$HASH"
before_c=$(cash_of "$SELLER") before_cr=$(credit_of "$L1")
send $SK "$DESK" roll --repo_id "$FIRST" --offer_id "$OFFER2" --max_pay $((2 * U))
ROLLED=$RESULT
ROLL_HASH=$HASH
step "roll repo $FIRST into repo $ROLLED" "$HASH"
short=$((before_c - $(cash_of "$SELLER")))
bond=$(repo_field "$FIRST" bond | tr -d '"')
[ "$short" -ge $((U / 10)) ] && [ "$short" -le $((U / 10 + 100000)) ] || miss "shortfall $short"
agree "$(credit_of "$L1")" $((before_cr + 99 * U / 10 + short + bond)) "lender1 credited owed + bond"
agree "$(repo_field "$FIRST" status)" 4 "status Rolled"
agree "$(repo_field "$ROLLED" lender)" "$L2" "new lender"
agree "$(shares_of "$DESK")" 0 "desk shares"
repurchase_ok "$ROLLED"

echo "== 5. seller strips the lender's trustline from the footprint to fake a fault"
sell "$OFFER2"
LOCK_REPO=$REPO
MAX=$(max_pay "$LOCK_REPO")
S contract invoke --id "$DESK" --source $SK --network $NET --build-only -- \
  repurchase --repo_id "$LOCK_REPO" --max_pay "$MAX" 2>"$LOG" |
  S tx simulate --source $SK --network $NET 2>"$LOG" |
  S tx decode --output json >"$TMP/sim.json" || miss "simulate tampered tx"
jq --arg l "$L2" --arg c "$CODE" \
  '(.. | objects | select(has("read_write")) | .read_write) |= map(select((.trustline.account_id == $l and (.trustline.asset | tostring | contains($c))) | not))' \
  "$TMP/sim.json" >"$TMP/tampered.json"
agree "$(($(jq '[.. | objects | .read_write? // empty | .[]] | length' "$TMP/sim.json") - $(jq '[.. | objects | .read_write? // empty | .[]] | length' "$TMP/tampered.json")))" 1 "one footprint key removed"
SIGNED=$(S tx encode <"$TMP/tampered.json" | S tx sign --sign-with-key $SK --network $NET 2>"$LOG") || miss "sign tampered tx"
BAD_HASH=$(echo "$SIGNED" | S tx hash --network $NET 2>"$LOG") || miss "hash tampered tx"
before_c=$(cash_of "$SELLER")
if echo "$SIGNED" | S tx send --network $NET >"$LOG" 2>&1; then
  grep -q '"status": *"FAILED"' "$LOG" || miss "tampered transaction succeeded"
fi
step "tampered repurchase fails on chain" "$BAD_HASH" failed
agree "$(repo_field "$LOCK_REPO" status)" 0 "repo still Open"
agree "$(cash_of "$SELLER")" "$before_c" "no bond paid"

echo "== 6. lender locks the shares in a classic DEX offer"
locked=$(shares_of "$L2")
classic $K2 manage-sell-offer --selling "$CODE:$ISSUER" --buying native --amount "$locked" --price 1000000:1
step "lender2 offers every share on the DEX" "$HASH"
agree "$(shares_of "$L2")" "$locked" "balance still shows the locked shares"
repurchase_fault "$LOCK_REPO" "repurchase repo $LOCK_REPO: locked shares, bond paid"

echo "== control: the same shares are refused by a contract the issuer never approved"
denied "transfer shares to the desk" 11 $SK "$SHARE" transfer --from "$SELLER" --to "$DESK" --amount $U
agree "$(shares_of "$DESK")" 0 "desk shares"

echo "== 7. Signed delivery on Spiko's token: no allowance, the lender signs the shares back"
for who in $SK $K1; do allow $who; done
send deployer "$TOKEN" mint --account "$SELLER" --amount 100000000 --caller "$(addr deployer)"
step "mint 1,000 Spiko test shares to the seller" "$HASH"
buy_usdc_more() { classic "$1" path-payment-strict-receive --send-asset native --send-max $(($2 * 3 * U)) --destination "$(addr "$1")" --dest-asset "$USDC" --dest-amount $(($2 * U)); step "$1 buys $2 more USDC" "$HASH"; }
buy_usdc_more $K1 30
denied "allowance offer on a token without allowances" 110 $K1 "$DESK" post_offer --lender "$L1" \
  --asset "$TOKEN" --price 1000000000 --rate_bps 500 --term_secs 3600 --grace_secs 3600 --bond_bps 200 \
  --min_units 1 --units 3000000 --expires_at $(($(date +%s) + 518400))
send $K1 "$DESK" post_signed_offer --lender "$L1" --asset "$TOKEN" --delivery_secs 3600 --terms \
  "{\"price\":\"1000000000\",\"rate_bps\":500,\"term_secs\":3600,\"grace_secs\":3600,\"bond_bps\":200,\"min_units\":\"100000\",\"units\":\"3000000\",\"expires_at\":$(($(date +%s) + 518400))}"
SOFFER=$RESULT
step "lender1 posts signed offer $SOFFER (30 Spiko shares)" "$HASH"
signed_sell() { # sells 10 shares into the signed offer, sets REPO
  local before_s before_l
  before_s=$(spiko_of "$SELLER") before_l=$(spiko_of "$L1")
  send $SK "$DESK" sell --seller "$SELLER" --offer_id "$SOFFER" --units 1000000 --pay_to "$SELLER"
  REPO=$RESULT
  step "sell 10 Spiko shares, open repo $REPO" "$HASH"
  agree "$(spiko_of "$SELLER")" $((before_s - 1000000)) "seller Spiko shares"
  agree "$(spiko_of "$L1")" $((before_l + 1000000)) "lender Spiko shares"
  agree "$(spiko_of "$DESK")" 0 "desk Spiko shares"
}
request() { # repo ; seller pays what is owed into the desk
  local before owed max
  before=$(cash_of "$SELLER")
  max=$(max_pay "$1")
  send $SK "$DESK" request_return --repo_id "$1" --max_pay "$max"
  step "request_return repo $1" "$HASH"
  owed=$(repo_field "$1" owed | tr -d '"')
  agree "$(repo_field "$1" status)" 5 "status Returning"
  agree "$(cash_of "$SELLER")" $((before - owed)) "seller paid exactly what is owed"
}

signed_sell
SSELL_HASH=$HASH
FIRST_SIGNED=$REPO
denied "repurchase on a signed repo" 129 $SK "$DESK" repurchase --repo_id "$REPO" --max_pay $((20 * U))
request "$FIRST_SIGNED"
REQUEST_HASH=$HASH
before_cr=$(credit_of "$L1") before_s=$(spiko_of "$SELLER")
due=$(($(repo_field "$FIRST_SIGNED" owed | tr -d '"') + $(repo_field "$FIRST_SIGNED" bond | tr -d '"')))
send $K1 "$DESK" deliver --repo_id "$FIRST_SIGNED"
DELIVER_HASH=$HASH
step "lender1 delivers the shares back" "$HASH"
agree "$(repo_field "$FIRST_SIGNED" status)" 1 "status Repurchased"
agree "$(spiko_of "$SELLER")" $((before_s + 1000000)) "seller has the shares back"
agree "$(credit_of "$L1")" $((before_cr + due)) "lender credited owed + bond"

echo "== 8. a return nobody delivers, claimed later by bench/demo.sh finish"
signed_sell
CLAIM_REPO=$REPO
before=$(spiko_of "$SELLER")
send $SK "$TOKEN" transfer --from "$SELLER" --to "$SELLER" --amount 1
step "Spiko token: transfer(seller, seller, 1) succeeds" "$HASH"
agree "$(spiko_of "$SELLER")" "$before" "a transfer to oneself moves nothing"
request "$CLAIM_REPO"
denied "claim_failed before deliver_by" 132 $SK "$DESK" claim_failed --repo_id "$CLAIM_REPO"

record --argjson r "$DEFAULT_REPO" --argjson e "$DEFAULT_ENDS" --argjson c "$CLAIM_REPO" \
  --argjson d "$(repo_field "$CLAIM_REPO" deliver_by | tr -d '"')" --arg k "$SK" \
  '.pending = {default:{repo_id:$r, grace_ends_at:$e, closed:false},
               claim:{repo_id:$c, deliver_by:$d, seller_key:$k, closed:false}}'

# ---------------------------------------------------------------- record
echo "== cost on testnet"
cost() { # hash
  curl -sS -m 30 "$RPC" -H 'content-type: application/json' \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getTransaction\",\"params\":{\"hash\":\"$1\",\"xdrFormat\":\"json\"}}" |
    jq -e --arg h "$1" '.result | {
      hash: $h,
      instructions: (.envelopeJson.tx.tx.ext.v1.resources.instructions),
      disk_read_bytes: (.envelopeJson.tx.tx.ext.v1.resources.disk_read_bytes),
      write_bytes: (.envelopeJson.tx.tx.ext.v1.resources.write_bytes),
      read_only_keys: (.envelopeJson.tx.tx.ext.v1.resources.footprint.read_only | length),
      read_write_keys: (.envelopeJson.tx.tx.ext.v1.resources.footprint.read_write | length),
      fee_charged_stroops: (.resultJson.fee_charged | tonumber)
    } | select(.instructions != null)'
}
COSTS=$(jq -n --argjson s "$(cost "$SELL_HASH")" --argjson r "$(cost "$REPURCHASE_HASH")" \
  --argjson o "$(cost "$ROLL_HASH")" --argjson a "$(cost "$SSELL_HASH")" --argjson b "$(cost "$REQUEST_HASH")" \
  --argjson d "$(cost "$DELIVER_HASH")" \
  '{sell:$s, repurchase:$r, roll:$o, signed_sell:$a, request_return:$b, deliver:$d}') || miss "cost"
echo "$COSTS" | jq -r 'to_entries[] | "  \(.key): \(.value.instructions) instructions, \(.value.fee_charged_stroops) stroops"'

record --argjson c "$COSTS" '.costs = $c'
echo "== done: $OUT"
echo "after $(($(jq -r '[.pending.default.grace_ends_at, .pending.claim.deliver_by] | max' "$OUT") + 15)) (unix) run: bench/demo.sh finish"
