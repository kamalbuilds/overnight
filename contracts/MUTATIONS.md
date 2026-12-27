# Mutation checks

`scripts/mutate.sh` breaks one guard at a time in a scratch copy, runs that contract's tests, then runs the untouched copy. It exits 1 if any mutation survives. Output of the run that produced this file:

```text
RED    M1 seller-receive check (a frozen seller must not cost the lender the bond)
         test::property::random_operation_sequences_hold_the_invariants
         test::seller_frozen_reverts_and_never_counts_against_the_lender
         test::seller_without_a_share_trustline_reverts
         test result: FAILED. 52 passed; 3 failed; 0 ignored; 0 measured; 0 filtered out; finished in 37.67s
RED    M2 seller-side transfer failure reverts (seller cannot manufacture a lender fault)
         test::property::random_operation_sequences_hold_the_invariants
         test::seller_with_a_low_trustline_limit_reverts
         test result: FAILED. 53 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 33.26s
RED    M3 max_pay covers what is owed (desk stays solvent)
         test::property::random_operation_sequences_hold_the_invariants
         test::repurchase_pulls_max_pay_and_returns_the_rest
         test result: FAILED. 53 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 45.44s
RED    M4 close_default waits for grace to end
         test::close_default_only_after_grace
         test::property::random_operation_sequences_hold_the_invariants
         test::signed::an_open_signed_repo_defaults_like_any_other
         test result: FAILED. 52 passed; 3 failed; 0 ignored; 0 measured; 0 filtered out; finished in 34.88s
RED    M5 a repo leaves Open once (no second bond)
         test::close_default_only_after_grace
         test::lender_clawed_back_pays_the_bond
         test::lender_frozen_pays_the_bond
         test::lender_locking_shares_in_a_dex_offer_pays_the_bond
         test::lender_revoking_the_allowance_pays_the_bond
         test::lender_who_sold_the_shares_pays_the_bond
         test::property::random_operation_sequences_hold_the_invariants
         test::repurchase_pulls_max_pay_and_returns_the_rest
         test::signed::request_return_stops_interest_and_holds_the_payment
         test result: FAILED. 46 passed; 9 failed; 0 ignored; 0 measured; 0 filtered out; finished in 31.91s
RED    M6 claim_failed waits out the delivery window (Signed)
         test::signed::a_missed_delivery_refunds_the_seller_and_pays_the_bond
         test::signed::an_early_request_does_not_bring_the_deadline_before_maturity
         test::signed::property::random_signed_sequences_hold_the_invariants
         test result: FAILED. 52 passed; 3 failed; 0 ignored; 0 measured; 0 filtered out; finished in 114.83s
RED    M7 claim_failed proves the seller can receive (Signed)
         test::signed::a_seller_who_cannot_receive_cannot_claim_the_bond
         test::signed::property::random_signed_sequences_hold_the_invariants
         test result: FAILED. 53 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 103.63s
GREEN  desk: all guards restored
         test result: ok. 55 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 94.84s
RED    F1 the faucet never allowlists the desk
         test::the_desk_is_never_allowlisted
         test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.30s
RED    F2 one claim per address
         test::one_signature_allowlists_and_mints_once
         test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.26s
RED    F3 only the address itself can claim
         test::nobody_claims_for_someone_else
         test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.26s
GREEN  spiko_faucet: all guards restored
         test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.25s
```

| mutation | guard removed | what breaks without it |
|---|---|---|
| M1 | `SellerCannotReceive` check in `repurchase` | a frozen seller could end the repo against the lender |
| M2 | revert when the lender can still move the units | a seller with a full trustline takes the bond |
| M3 | `max_pay >= owed` | the lender is credited cash the desk never received |
| M4 | grace check in `close_default` (moved to maturity) | the lender takes shares and bond while the seller may still repurchase |
| M5 | `RepoNotOpen` check in `repurchase` | a bond is paid twice from other users' cash |
| M6 | `deliver_by` check in `claim_failed` | a seller takes the bond before the lender's window closes |
| M7 | one-unit self-transfer in `claim_failed` | a seller who cannot receive takes the bond |
| F1 | `DeskRefused` check in the faucet | the desk could be put on the token's allowlist and hold shares |
| F2 | once-per-address check | one address mints without limit and re-allowlists itself after removal |
| F3 | `who.require_auth()` | anyone allowlists and mints for any address |
