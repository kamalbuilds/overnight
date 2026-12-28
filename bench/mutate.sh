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
use() { # contract crate to edit, crate whose tests cover it (default: the same)
  pkg=${2:-$1} src="$work/contracts/$1/src/lib.rs" orig="$work/$1.orig"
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
  if out=$(exercise); then echo "GREEN  $(basename "$orig" .orig): all guards restored"; grep -E '^test result' <<<"$out" | head -1 | sed 's/^/         /'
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

use sealed_repo
nick "S1 only the agreed buy back price starts a return" \
  'must_carry(&env, &data, repo.notes.get(REPAY))?;' \
  'note(payload(&env, &data)?);'

nick "S2 an unwind pays the seller exactly its payment" \
  'must_carry(&env, &data, repo.notes.get(REFUND))?;' \
  'note(payload(&env, &data)?);'

nick "S3 the seller signs the opening itself" \
  'terms.seller.require_auth();
        terms.lender.require_auth();
        let now' \
  'terms.lender.require_auth();
        let now'

nick "S4 the lender signs the opening itself" \
  'terms.lender.require_auth();
        let now' \
  'let now'

nick "S5 each call belongs to one status" \
  'if repo.status == status {' \
  'if repo.status == status || true {'

nick "S6 a claim waits out the delivery window" \
  'if env.ledger().timestamp() <= repo.deliver_by {' \
  'if false {'

nick "S7 a claim proves the seller can receive" \
  'TokenClient::new(&env, &terms.shares).transfer(&terms.seller, &terms.seller, &1);' \
  ''

nick "S8 a default waits for grace to end" \
  'if env.ledger().timestamp() <= repo.grace_ends_at {' \
  'if env.ledger().timestamp() <= repo.matures_at {'

nick "S9 an unwind leaves the seller a week to claim" \
  'repo.deliver_by + CLAIM_SECS' \
  'repo.deliver_by'

nick "S10 a failed delivery pays the seller" \
  'Status::FailedDelivery => Some(repo.terms.seller.clone()),' \
  'Status::FailedDelivery => Some(repo.terms.lender.clone()),'

nick "S11 only the owner of the balance collects it" \
  'paid.require_auth();' \
  ''

nick "S12 the seller keeps one raw unit to claim with" \
  'if shares.balance(&terms.seller) < 1 {' \
  'if false {'

nick "S13 shares with a trustline are refused" \
  '|| !matches!(terms.shares.executable(), Some(Executable::Wasm(_)))' \
  ''

nick "S14 an early request does not shorten the term" \
  'now.max(repo.matures_at) + repo.terms.delivery_secs' \
  'now + repo.terms.delivery_secs'

nick "S15 a seller cannot refuse its own refund" \
  'if !matches!(terms.seller.executable(), None | Some(Executable::Account)) {' \
  'if false {'

nick "S16 the repo keeps the note that was proved" \
  'repo.notes.set(REPAY, proved);' \
  'let _ = proved;'
green

use sealed_cash sealed_repo
nick "C1 a repo receives only what it asked for" \
  'to.require_auth();' \
  ''
green

use proof_keys
nick "P1 a proof is checked against its inputs" \
  'storage::verify_proof(&env, circuit_type, &public_inputs, &proof)' \
  '{ let _ = (circuit_type, public_inputs, proof); true }'
green

use auditor_keys
nick "A1 an auditor id is given once" \
  '&(id + 1)' \
  '&id'
green
exit $survived
