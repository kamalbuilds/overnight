#!/usr/bin/env bash
# Breaks one guard at a time in a scratch copy and expects the tests to go red,
# then runs the untouched copy and expects green. Exit 1 if any mutation survives.
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_TARGET_DIR="$PWD/target/mutate" PROPTEST_MAX_SHRINK_ITERS=0
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -R Cargo.toml Cargo.lock rust-toolchain.toml contracts "$work"/
src="$work/contracts/desk/src/lib.rs"
cp "$src" "$work/lib.orig"
survived=0

run() { (cd "$work" && cargo test -p desk 2>&1); }

mutate() { # name, exact source text, replacement
  cp "$work/lib.orig" "$src"
  FROM="$2" TO="$3" perl -0pi -e 's/\Q$ENV{FROM}\E/$ENV{TO}/' "$src"
  if cmp -s "$src" "$work/lib.orig"; then echo "STALE  $1: source text not found"; exit 1; fi
  if out=$(run); then
    echo "SURVIVED  $1"; survived=1
  else
    if ! grep -q '^test result: FAILED' <<<"$out"; then echo "$out" | tail -20; echo "BROKEN BUILD  $1"; exit 1; fi
    echo "RED    $1"
    grep -E '^    test::' <<<"$out" | sed 's/^ */         /'
    grep -E '^test result' <<<"$out" | head -1 | sed 's/^/         /'
  fi
}

mutate "M1 seller-receive check (a frozen seller must not cost the lender the bond)" \
  'if !authorized(&env, &repo.asset, &repo.seller) {
            return Err(Error::SellerCannotReceive);
        }
        let owed' \
  'let owed'

mutate "M2 seller-side transfer failure reverts (seller cannot manufacture a lender fault)" \
  'return Err(Error::ShareTransferFailed);
            }
        }' \
  '}
        }'

mutate "M3 max_pay covers what is owed (desk stays solvent)" \
  'if max_pay < owed {
                return Err(Error::MaxPayExceeded);
            }
            if deliver' \
  'if deliver'

mutate "M4 close_default waits for grace to end" \
  'if env.ledger().timestamp() <= repo.grace_ends_at {' \
  'if env.ledger().timestamp() < repo.matures_at {'

mutate "M5 a repo leaves Open once (no second bond)" \
  'if repo.status != RepoStatus::Open {
            return Err(Error::RepoNotOpen);
        }
        repo.seller.require_auth();
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        if !authorized' \
  'repo.seller.require_auth();
        let now = env.ledger().timestamp();
        if now > repo.grace_ends_at {
            return Err(Error::GraceExpired);
        }
        if !authorized'

cp "$work/lib.orig" "$src"
if out=$(run); then echo "GREEN  all guards restored"; grep -E '^test result' <<<"$out" | head -1 | sed 's/^/         /'
else echo "$out" | tail -30; exit 1; fi
exit $survived
