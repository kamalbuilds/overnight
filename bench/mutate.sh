#!/usr/bin/env bash
# Breaks one guard at a time in a scratch copy and expects the tests to go red,
# then runs the untouched copy and expects green. Exit 1 if any mutation survives.
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_TARGET_DIR="$PWD/target/desk-scratch" PROPTEST_MAX_SHRINK_ITERS=0
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -R Cargo.toml Cargo.lock rust-toolchain.toml contracts "$work"/
[ -f target/spiko/token.wasm ] || bench/build-spiko.sh
mkdir "$work/target"
cp -R target/spiko "$work/target/"
survived=0
use() { # contract crate: the next mutations edit and test it
  pkg=$1 src="$work/contracts/$1/src/lib.rs" orig="$work/$1.orig"
  cp "$src" "$orig"
}

exercise() { (cd "$work" && cargo test -p "$pkg" 2>&1); }

nick() { # name, exact source text, replacement
  cp "$orig" "$src"
  FROM="$2" TO="$3" perl -0pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/' "$src"
  if cmp -s "$src" "$orig"; then echo "STALE  $1: source text not found"; exit 1; fi
  if out=$(exercise); then
    echo "SURVIVED  $1"; survived=1
  else
    if ! grep -q '^test result: FAILED' <<<"$out"; then echo "$out" | tail -20; echo "BROKEN BUILD  $1"; exit 1; fi
    echo "RED    $1"
    grep -E '^    test::' <<<"$out" | sed 's/^ */         /'
    grep -E '^test result' <<<"$out" | head -1 | sed 's/^/         /'
  fi
}

use desk
nick "M1 seller-receive check (a frozen seller must not cost the lender the bond)" \
  'if !status.seller_can_receive && !lender_gone {
            return Err(Error::SellerCannotReceive);
        }' \
  'let _ = lender_gone;'

nick "M2 seller-side transfer failure reverts (seller cannot manufacture a lender fault)" \
  'return Err(Error::ShareTransferFailed);
            }
        }' \
  '}
        }'

nick "M3 max_pay covers what is owed (desk stays solvent)" \
  'if max_pay < owed {
                return Err(Error::MaxPayExceeded);
            }
            if deliver' \
  'if deliver'

nick "M4 close_default waits for grace to end" \
  'if now <= repo.grace_ends_at {' \
  'if now < repo.matures_at {'

nick "M5 a repo leaves Open once (no second bond)" \
  'if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        repo.seller.require_auth();
        if repo.delivery != Delivery::Allowance {
            return Err(Error::WrongDelivery);
        }' \
  'repo.seller.require_auth();
        if repo.delivery != Delivery::Allowance {
            return Err(Error::WrongDelivery);
        }'

nick "M6 claim_failed waits out the delivery window (Signed)" \
  'if env.ledger().timestamp() <= repo.deliver_by {
            return Err(Error::DeliveryPending);
        }' \
  ''

nick "M7 claim_failed proves the seller can receive (Signed)" \
  'TokenClient::new(&env, &repo.asset).transfer(&repo.seller, &repo.seller, &1);' \
  ''

green() { # restores the crate under test and expects its tests to pass
  cp "$orig" "$src"
  if out=$(exercise); then echo "GREEN  $pkg: all guards restored"; grep -E '^test result' <<<"$out" | head -1 | sed 's/^/         /'
  else echo "$out" | tail -30; exit 1; fi
}
green

use spiko_faucet
nick "F1 the faucet never allowlists the desk" \
  'return Err(Error::DeskRefused);' \
  ''

nick "F2 one claim per address" \
  'return Err(Error::AlreadyClaimed);' \
  ''

nick "F3 only the address itself can claim" \
  'who.require_auth();' \
  ''
green
exit $survived
