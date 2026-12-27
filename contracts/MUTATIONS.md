# Mutation checks

`scripts/mutate.sh` breaks one desk guard at a time in a scratch copy, runs `cargo test -p desk`, then runs the untouched copy. It exits 1 if any mutation survives. Output of the run that produced this file:

```text
RED    M1 seller-receive check (a frozen seller must not cost the lender the bond)
         test::property::random_operation_sequences_hold_the_invariants
         test::seller_frozen_reverts_and_never_counts_against_the_lender
         test::seller_without_a_share_trustline_reverts
         test result: FAILED. 31 passed; 3 failed; 0 ignored; 0 measured; 0 filtered out; finished in 2.49s
RED    M2 seller-side transfer failure reverts (seller cannot manufacture a lender fault)
         test::property::random_operation_sequences_hold_the_invariants
         test::seller_with_a_low_trustline_limit_reverts
         test result: FAILED. 32 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 7.16s
RED    M3 max_pay covers what is owed (desk stays solvent)
         test::property::random_operation_sequences_hold_the_invariants
         test::repurchase_pulls_max_pay_and_returns_the_rest
         test result: FAILED. 32 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.33s
RED    M4 close_default waits for grace to end
         test::close_default_only_after_grace
         test::property::random_operation_sequences_hold_the_invariants
         test result: FAILED. 32 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 28.95s
RED    M5 a repo leaves Open once (no second bond)
         test::close_default_only_after_grace
         test::lender_clawed_back_pays_the_bond
         test::lender_frozen_pays_the_bond
         test::lender_locking_shares_in_a_dex_offer_pays_the_bond
         test::lender_revoking_the_allowance_pays_the_bond
         test::lender_who_sold_the_shares_pays_the_bond
         test::property::random_operation_sequences_hold_the_invariants
         test::repurchase_pulls_max_pay_and_returns_the_rest
         test result: FAILED. 26 passed; 8 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.30s
GREEN  all guards restored
         test result: ok. 34 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 93.17s
```

| mutation | guard removed | what breaks without it |
|---|---|---|
| M1 | `SellerCannotReceive` check in `repurchase` | a frozen seller could end the repo against the lender |
| M2 | revert when the lender can still move the units | a seller with a full trustline takes the bond |
| M3 | `max_pay >= owed` | the lender is credited cash the desk never received |
| M4 | grace check in `close_default` (moved to maturity) | the lender takes shares and bond while the seller may still repurchase |
| M5 | `RepoNotOpen` check in `repurchase` | a bond is paid twice from other users' cash |
