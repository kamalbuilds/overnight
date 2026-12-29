#!/usr/bin/env bash
# Breaks one guard at a time in a scratch copy and expects the tests to go red,
# then runs the untouched copy and expects green. Exit 1 if any mutation survives.
#   bench/mutate.sh              every contract
#   bench/mutate.sh treasury     one contract
set -euo pipefail
cd "$(dirname "$0")/.."
export CARGO_TARGET_DIR="$PWD/target/desk-scratch" PROPTEST_MAX_SHRINK_ITERS=0
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cp -R Cargo.toml Cargo.lock rust-toolchain.toml contracts "$work"/
[ -f target/spiko/token.wasm ] || bench/build-spiko.sh
mkdir "$work/target"
cp -R target/spiko "$work/target/"
survived=0 only=${1:-}
use() { # contract crate to edit, crate whose tests cover it (default: the same), file (default: lib.rs)
  pkg=${2:-$1} src="$work/contracts/$1/src/${3:-lib.rs}" orig="$work/$1.orig" skip=
  [ -z "$only" ] || [ "$only" = "$1" ] || [ "$only" = "$pkg" ] || skip=1
  cp "$src" "$orig"
}

exercise() { (cd "$work" && cargo test -p "$pkg" 2>&1); }

nick() { # name, exact source text, replacement
  [ -z "$skip" ] || return 0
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

nick "M8 a cancelled offer takes back the allowance of its unsold units" \
  'release_allowance(&env, &offer, units);' \
  ''

nick "M9 the allowance left after a cancel is never negative" \
  '(share.allowance(&offer.lender, &desk) - units).max(0)' \
  '(share.allowance(&offer.lender, &desk) - units)'

green() { # restores the crate under test and expects its tests to pass
  [ -z "$skip" ] || return 0
  cp "$orig" "$src"
  if out=$(exercise); then echo "GREEN  $pkg: all guards restored"; grep -E '^test result' <<<"$out" | head -1 | sed 's/^/         /'
  else echo "$out" | tail -30; exit 1; fi
}
green

use desk desk_roll part.rs
nick "R1 a repo rolls once" \
  'if repo.status != RepoStatus::Open {' \
  'if false {'

nick "R2 the seller signs" \
  'repo.seller.require_auth();' \
  ''

nick "R3 a lender whose shares need its signature signs the call (Signed)" \
  'repo.lender.require_auth();' \
  ''

nick "R4 no roll after grace" \
  'if now > repo.grace_ends_at {' \
  'if false {'

nick "R5 a negative part cannot come back" \
  'units_back < 0 || ' \
  ''

nick "R6 a seller off the allowlist cannot roll everything (Signed)" \
  'shares.transfer(&next.seller, &next.seller, &1);' \
  ''

nick "R7 the new offer is for the same share" \
  'if offer.asset != repo.asset {' \
  'if false {'

nick "R8 a seller does not roll into its own offer" \
  'if offer.lender == repo.seller {' \
  'if false {'

nick "R9 a frozen seller cannot roll" \
  'if repo.delivery == Delivery::Allowance && !authorized(&env, &repo.asset, &repo.seller) {' \
  'if false {'

nick "R10 a lender that cannot deliver is not paid by a roll" \
  'if lender_side(&env, &repo).lender_fault {' \
  'if false {'

nick "R11 the old lender is paid in full" \
  'cash.checked_add(max_pay).ok_or(Error::Overflow)? < owed' \
  'cash.checked_add(max_pay).ok_or(Error::Overflow)? < 0'

nick "R12 a negative payment is refused" \
  'max_pay < 0 || ' \
  ''

nick "R13 the new lender can give the shares back" \
  'if lender_side(&env, &next).lender_fault {' \
  'if false {'

nick "R14 the seller keeps one raw unit to claim with (Signed)" \
  '.balance(&next.seller) < 1' \
  '.balance(&next.seller) < 0'

nick "R15 a refused share transfer reverts" \
  'return Err(Error::ShareTransferFailed);' \
  ''

nick "R16 the shares that come back are the shares asked for" \
  'hand_over(&env, &repo, &repo.seller, units_back)?;' \
  'hand_over(&env, &repo, &repo.seller, units_back - units_back.min(1))?;'

nick "R17 every share that stays out moves to the new lender" \
  'hand_over(&env, &repo, &offer.lender, units_rolled)?;' \
  'hand_over(&env, &repo, &offer.lender, units_rolled - 1)?;'

nick "R18 the surplus goes back to the seller, to the unit" \
  'pay(&env, &repo.seller, cash + max_pay - owed);' \
  'pay(&env, &repo.seller, cash + max_pay - owed + 1);'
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
        // The cash' \
  'terms.lender.require_auth();
        // The cash'

nick "S4 the lender signs the opening itself" \
  'terms.lender.require_auth();
        // The cash' \
  '// The cash'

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

use treasury
nick "T1 a key that is not the owner has limits" \
  'if signer != Self::owner(env.clone()) {' \
  'if false {'

nick "T2 the attached signer must have signed" \
  'env.custom_account().delegate_auth(&signer);' \
  ''

nick "T3 one signer at a time" \
  'if signers.len() == 1' \
  ''

nick "T4 a key stops at its date" \
  'if env.ledger().timestamp() > limits.until {' \
  'if false {'

nick "T5 a key works on one desk" \
  'call.contract != desk || moved' \
  'moved'

nick "T6 a key delivers only the asset it trades" \
  'if moved.contract == limits.asset {' \
  'if true {'

nick "T7 a key pays only in cash" \
  '|| moved.contract != Treasury::cash(env.clone())' \
  ''

nick "T8 a key pays only the desk" \
  '|| arg::<Address>(env, &moved, 1)? != desk' \
  ''

nick "T9 a key trades one asset" \
  'arg::<Address>(env, &call, 1)? != limits.asset
        ||' \
  ''

nick "T10 a key cannot overpay for shares" \
  '|| terms.price > limits.max_price' \
  ''

nick "T11 a key cannot stake a large bond" \
  '|| terms.bond_bps > limits.max_bond_bps' \
  ''

nick "T12 a key cannot lend below the owner's rate" \
  '|| terms.rate_bps < limits.min_rate_bps' \
  ''

nick "T13 a key cannot lend for longer than allowed" \
  '|| terms.term_secs.saturating_add(terms.grace_secs) > limits.max_term_secs' \
  ''

nick "T14 an offer ends no later than the key" \
  '|| terms.expires_at > limits.until' \
  ''

nick "T15 a key posts only for this account" \
  '|| arg::<Address>(env, &call, 0)? != env.current_contract_address()' \
  ''

nick "T16 a key cannot promise a faster delivery than allowed" \
  '|| arg::<u64>(env, &call, 2)? < limits.min_delivery_secs' \
  ''

nick "T17 the cash limit is a limit" \
  '|| amount > limits.cash' \
  ''

nick "T18 the cash limit counts down" \
  'limits.cash -= amount;' \
  ''

nick "T19 only the owner sets limits" \
  'owner.require_auth();
        if key' \
  'if key'

nick "T20 the desk call is the root" \
  '(2, Some(Context::Contract(a)), Some(Context::Contract(b))) => (a, b),' \
  '(2, Some(Context::Contract(a)), Some(Context::Contract(b))) => if a.contract == desk { (a, b) } else { (b, a) },'
green
exit $survived
