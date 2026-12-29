# Mutation checks

`bench/mutate.sh` breaks one guard at a time in a scratch copy, runs that contract's tests, then runs the untouched copy. It exits 1 if any mutation survives. `bench/mutate.sh treasury` runs one contract. Output of the runs that produced this file, one per contract:

```text
RED    M1 seller-receive check (a frozen seller must not cost the lender the bond)
         test::property::random_operation_sequences_hold_the_invariants
         test::seller_frozen_reverts_and_never_counts_against_the_lender
         test::seller_without_a_share_trustline_reverts
         test result: FAILED. 56 passed; 3 failed; 0 ignored; 0 measured; 0 filtered out; finished in 23.21s
RED    M2 seller-side transfer failure reverts (seller cannot manufacture a lender fault)
         test::property::random_operation_sequences_hold_the_invariants
         test::seller_with_a_low_trustline_limit_reverts
         test result: FAILED. 57 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 23.15s
RED    M3 max_pay covers what is owed (desk stays solvent)
         test::property::random_operation_sequences_hold_the_invariants
         test::repurchase_pulls_max_pay_and_returns_the_rest
         test result: FAILED. 57 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 22.92s
RED    M4 close_default waits for grace to end
         test::close_default_only_after_grace
         test::property::random_operation_sequences_hold_the_invariants
         test::signed::an_open_signed_repo_defaults_like_any_other
         test result: FAILED. 56 passed; 3 failed; 0 ignored; 0 measured; 0 filtered out; finished in 22.96s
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
         test result: FAILED. 50 passed; 9 failed; 0 ignored; 0 measured; 0 filtered out; finished in 23.03s
RED    M6 claim_failed waits out the delivery window (Signed)
         test::signed::a_missed_delivery_refunds_the_seller_and_pays_the_bond
         test::signed::an_early_request_does_not_bring_the_deadline_before_maturity
         test::signed::property::random_signed_sequences_hold_the_invariants
         test result: FAILED. 56 passed; 3 failed; 0 ignored; 0 measured; 0 filtered out; finished in 67.60s
RED    M7 claim_failed proves the seller can receive (Signed)
         test::signed::a_seller_who_cannot_receive_cannot_claim_the_bond
         test::signed::property::random_signed_sequences_hold_the_invariants
         test result: FAILED. 57 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 68.80s
RED    M8 a cancelled offer takes back the allowance of its unsold units
         test::v2::cancel_takes_back_the_allowance_of_the_unsold_units
         test result: FAILED. 58 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 67.92s
RED    M9 the allowance left after a cancel is never negative
         test::v2::cancel_still_refunds_when_the_allowance_cannot_be_released
         test result: FAILED. 58 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 67.73s
GREEN  desk: all guards restored
         test result: ok. 59 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 68.29s
RED    R1 a repo rolls once
         test::part::part_comes_back_and_the_rest_moves_to_a_new_lender
         test::part::random_sequences_with_partial_rolls_hold_the_invariants
         test::part::random_signed_sequences_with_partial_rolls_hold_the_invariants
         test::part::spiko_guards
         test result: FAILED. 65 passed; 4 failed; 0 ignored; 0 measured; 0 filtered out; finished in 69.64s
RED    R2 the seller signs
         test::part::a_token_without_allowance_rolls_in_part_or_whole
         test::part::guards
         test::part::one_call_equals_buying_back_and_selling_the_rest
         test::part::part_comes_back_and_the_rest_moves_to_a_new_lender
         test::part::random_sequences_with_partial_rolls_hold_the_invariants
         test::part::random_signed_sequences_with_partial_rolls_hold_the_invariants
         test::part::spiko_guards
         test::part::the_same_lender_can_take_the_rest_at_other_terms
         test::part::the_seller_signs_and_without_allowance_the_old_lender_too
         test result: FAILED. 60 passed; 9 failed; 0 ignored; 0 measured; 0 filtered out; finished in 70.09s
RED    R3 a lender whose shares need its signature signs the call (Signed)
         test::part::a_token_without_allowance_rolls_in_part_or_whole
         test::part::one_call_equals_buying_back_and_selling_the_rest
         test::part::random_signed_sequences_with_partial_rolls_hold_the_invariants
         test::part::spiko_guards
         test::part::the_seller_signs_and_without_allowance_the_old_lender_too
         test result: FAILED. 64 passed; 5 failed; 0 ignored; 0 measured; 0 filtered out; finished in 68.90s
RED    R4 no roll after grace
         test::part::guards
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 69.98s
RED    R5 a negative part cannot come back
         test::part::guards
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 70.35s
RED    R6 a seller off the allowlist cannot roll everything (Signed)
         test::part::spiko_guards
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 73.72s
RED    R7 the new offer is for the same share
         test::part::guards
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 129.53s
RED    R8 a seller does not roll into its own offer
         test::part::guards
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 105.01s
RED    R9 a frozen seller cannot roll
         test::part::guards
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 105.38s
RED    R10 a lender that cannot deliver is not paid by a roll
         test::part::guards
         test::part::spiko_guards
         test result: FAILED. 67 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 139.10s
RED    R11 the old lender is paid in full
         test::part::part_comes_back_and_the_rest_moves_to_a_new_lender
         test::part::random_sequences_with_partial_rolls_hold_the_invariants
         test::part::random_signed_sequences_with_partial_rolls_hold_the_invariants
         test result: FAILED. 66 passed; 3 failed; 0 ignored; 0 measured; 0 filtered out; finished in 96.45s
RED    R12 a negative payment is refused
         test::part::a_surplus_is_paid_out_and_nothing_is_pulled
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 98.60s
RED    R13 the new lender can give the shares back
         test::part::guards
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 100.73s
RED    R14 the seller keeps one raw unit to claim with (Signed)
         test::part::spiko_guards
         test result: FAILED. 68 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 96.32s
RED    R15 a refused share transfer reverts
         test::part::guards
         test::part::random_sequences_with_partial_rolls_hold_the_invariants
         test result: FAILED. 67 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 94.63s
RED    R16 the shares that come back are the shares asked for
         test::part::a_surplus_is_paid_out_and_nothing_is_pulled
         test::part::a_token_without_allowance_rolls_in_part_or_whole
         test::part::guards
         test::part::one_call_equals_buying_back_and_selling_the_rest
         test::part::part_comes_back_and_the_rest_moves_to_a_new_lender
         test::part::random_sequences_with_partial_rolls_hold_the_invariants
         test::part::random_signed_sequences_with_partial_rolls_hold_the_invariants
         test::part::the_same_lender_can_take_the_rest_at_other_terms
         test::part::the_seller_signs_and_without_allowance_the_old_lender_too
         test result: FAILED. 60 passed; 9 failed; 0 ignored; 0 measured; 0 filtered out; finished in 94.26s
RED    R17 every share that stays out moves to the new lender
         test::part::a_surplus_is_paid_out_and_nothing_is_pulled
         test::part::a_token_without_allowance_rolls_in_part_or_whole
         test::part::guards
         test::part::one_call_equals_buying_back_and_selling_the_rest
         test::part::part_comes_back_and_the_rest_moves_to_a_new_lender
         test::part::random_sequences_with_partial_rolls_hold_the_invariants
         test::part::random_signed_sequences_with_partial_rolls_hold_the_invariants
         test::part::the_seller_signs_and_without_allowance_the_old_lender_too
         test result: FAILED. 61 passed; 8 failed; 0 ignored; 0 measured; 0 filtered out; finished in 93.55s
RED    R18 the surplus goes back to the seller, to the unit
         test::part::a_surplus_is_paid_out_and_nothing_is_pulled
         test::part::a_token_without_allowance_rolls_in_part_or_whole
         test::part::guards
         test::part::one_call_equals_buying_back_and_selling_the_rest
         test::part::part_comes_back_and_the_rest_moves_to_a_new_lender
         test::part::random_sequences_with_partial_rolls_hold_the_invariants
         test::part::random_signed_sequences_with_partial_rolls_hold_the_invariants
         test::part::the_same_lender_can_take_the_rest_at_other_terms
         test result: FAILED. 61 passed; 8 failed; 0 ignored; 0 measured; 0 filtered out; finished in 93.89s
GREEN  desk_roll: all guards restored
         test result: ok. 69 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 120.30s
RED    F1 the faucet never allowlists the desk
         test::the_desk_is_never_allowlisted
         test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.26s
RED    F2 one claim per address
         test::one_signature_allowlists_and_mints_once
         test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.24s
RED    F3 only the address itself can claim
         test::nobody_claims_for_someone_else
         test result: FAILED. 3 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.25s
GREEN  spiko_faucet: all guards restored
         test result: ok. 4 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.25s
RED    S1 only the agreed buy back price starts a return
         test::a_buy_back_must_be_the_agreed_amount
         test::property::random_sequences_match_a_model_with_readable_amounts
         test result: FAILED. 18 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 5.45s
RED    S2 an unwind pays the seller exactly its payment
         test::a_seller_the_issuer_removed_gets_its_payment_back_and_not_the_bond
         test::property::random_sequences_match_a_model_with_readable_amounts
         test result: FAILED. 18 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 15.35s
RED    S3 the seller signs the opening itself
         test::a_buy_back_must_be_the_agreed_amount
         test::a_default_leaves_the_lender_the_shares_and_the_bond
         test::a_late_delivery_counts_until_the_seller_claims
         test::a_missed_delivery_pays_the_seller_its_payment_and_the_bond
         test::a_payment_that_does_not_balance_moves_nothing
         test::a_repo_returns_the_shares_and_pays_the_lender
         test::a_repo_stores_the_note_that_was_proved
         test::a_seller_the_issuer_removed_gets_its_payment_back_and_not_the_bond
         test::an_offer_ends
         test::nobody_can_send_a_repo_money_it_did_not_ask_for
         test::opening_takes_both_signatures
         test::property::random_sequences_match_a_model_with_readable_amounts
         test::the_lender_takes_an_unused_bond_back
         test::the_repo_account_obeys_the_repo_only
         test::the_seller_keeps_one_raw_unit
         test result: FAILED. 5 passed; 15 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.22s
RED    S4 the lender signs the opening itself
         test::a_buy_back_must_be_the_agreed_amount
         test::a_default_leaves_the_lender_the_shares_and_the_bond
         test::a_late_delivery_counts_until_the_seller_claims
         test::a_missed_delivery_pays_the_seller_its_payment_and_the_bond
         test::a_payment_that_does_not_balance_moves_nothing
         test::a_repo_returns_the_shares_and_pays_the_lender
         test::a_repo_stores_the_note_that_was_proved
         test::a_seller_the_issuer_removed_gets_its_payment_back_and_not_the_bond
         test::an_offer_ends
         test::nobody_can_send_a_repo_money_it_did_not_ask_for
         test::opening_takes_both_signatures
         test::property::random_sequences_match_a_model_with_readable_amounts
         test::the_lender_takes_an_unused_bond_back
         test::the_repo_account_obeys_the_repo_only
         test::the_seller_keeps_one_raw_unit
         test result: FAILED. 5 passed; 15 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.21s
RED    S5 each call belongs to one status
         test::a_late_delivery_counts_until_the_seller_claims
         test::a_missed_delivery_pays_the_seller_its_payment_and_the_bond
         test::a_repo_is_funded_once_by_its_lender
         test::opening_takes_both_signatures
         test::property::random_sequences_match_a_model_with_readable_amounts
         test::the_lender_takes_an_unused_bond_back
         test result: FAILED. 14 passed; 6 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.36s
RED    S6 a claim waits out the delivery window
         test::a_missed_delivery_pays_the_seller_its_payment_and_the_bond
         test::property::random_sequences_match_a_model_with_readable_amounts
         test result: FAILED. 18 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.46s
RED    S7 a claim proves the seller can receive
         test::a_seller_the_issuer_removed_gets_its_payment_back_and_not_the_bond
         test result: FAILED. 19 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 31.35s
RED    S8 a default waits for grace to end
         test::a_default_leaves_the_lender_the_shares_and_the_bond
         test result: FAILED. 19 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 30.58s
RED    S9 an unwind leaves the seller a week to claim
         test::a_seller_the_issuer_removed_gets_its_payment_back_and_not_the_bond
         test result: FAILED. 19 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 30.69s
RED    S10 a failed delivery pays the seller
         test::a_missed_delivery_pays_the_seller_its_payment_and_the_bond
         test::property::random_sequences_match_a_model_with_readable_amounts
         test result: FAILED. 18 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 12.75s
RED    S11 only the owner of the balance collects it
         test::a_default_leaves_the_lender_the_shares_and_the_bond
         test::a_missed_delivery_pays_the_seller_its_payment_and_the_bond
         test::a_repo_returns_the_shares_and_pays_the_lender
         test::a_seller_the_issuer_removed_gets_its_payment_back_and_not_the_bond
         test result: FAILED. 16 passed; 4 failed; 0 ignored; 0 measured; 0 filtered out; finished in 30.62s
RED    S12 the seller keeps one raw unit to claim with
         test::the_seller_keeps_one_raw_unit
         test result: FAILED. 19 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 32.66s
RED    S13 shares with a trustline are refused
         test::terms_out_of_range_make_no_repo
         test result: FAILED. 19 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 34.01s
RED    S14 an early request does not shorten the term
         test::a_missed_delivery_pays_the_seller_its_payment_and_the_bond
         test::property::random_sequences_match_a_model_with_readable_amounts
         test result: FAILED. 18 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 27.99s
RED    S15 a seller cannot refuse its own refund
         test::a_seller_with_code_cannot_open
         test result: FAILED. 19 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 30.72s
RED    S16 the repo keeps the note that was proved
         test::a_repo_stores_the_note_that_was_proved
         test result: FAILED. 19 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 30.91s
GREEN  sealed_repo: all guards restored
         test result: ok. 20 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 31.04s
RED    C1 a repo receives only what it asked for
         test::nobody_can_send_a_repo_money_it_did_not_ask_for
         test result: FAILED. 19 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 30.65s
GREEN  sealed_repo: all guards restored
         test result: ok. 20 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 30.63s
RED    P1 a proof is checked against its inputs
         test::a_proof_does_not_pass_as_another_circuit
         test::a_real_transfer_proof_holds_for_its_own_inputs_only
         test result: FAILED. 1 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.05s
GREEN  proof_keys: all guards restored
         test result: ok. 3 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.52s
RED    A1 an auditor id is given once
         test::keys_get_their_own_id_and_stay
         test result: FAILED. 1 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s
GREEN  auditor_keys: all guards restored
         test result: ok. 2 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.02s
RED    T1 a key that is not the owner has limits
         test::a_key_stops_at_its_date_and_when_it_is_revoked
         test::a_limited_key_can_do_nothing_else
         test::a_limited_key_delivers_only_the_asset_it_trades
         test::a_limited_key_does_not_work_on_another_desk
         test::a_limited_key_runs_a_repo_from_offer_to_delivery
         test::an_offer_outside_the_limits_is_refused
         test::only_one_known_signer_who_signed_is_accepted
         test::the_cash_limit_counts_every_offer_and_its_bond
         test result: FAILED. 2 passed; 8 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.06s
RED    T2 the attached signer must have signed
         test::only_one_known_signer_who_signed_is_accepted
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T3 one signer at a time
         test::only_one_known_signer_who_signed_is_accepted
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T4 a key stops at its date
         test::a_limited_key_signs_only_the_two_calls_as_the_desk_makes_them
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.09s
RED    T5 a key works on one desk
         test::a_limited_key_signs_only_the_two_calls_as_the_desk_makes_them
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.09s
RED    T6 a key delivers only the asset it trades
         test::a_limited_key_delivers_only_the_asset_it_trades
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T7 a key pays only in cash
         test::a_limited_key_signs_only_the_two_calls_as_the_desk_makes_them
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T8 a key pays only the desk
         test::a_limited_key_signs_only_the_two_calls_as_the_desk_makes_them
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T9 a key trades one asset
         test::an_offer_outside_the_limits_is_refused
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T10 a key cannot overpay for shares
         test::an_offer_outside_the_limits_is_refused
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T11 a key cannot stake a large bond
         test::an_offer_outside_the_limits_is_refused
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.07s
RED    T12 a key cannot lend below the owner's rate
         test::an_offer_outside_the_limits_is_refused
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T13 a key cannot lend for longer than allowed
         test::an_offer_outside_the_limits_is_refused
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T14 an offer ends no later than the key
         test::an_offer_outside_the_limits_is_refused
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T15 a key posts only for this account
         test::a_limited_key_signs_only_the_two_calls_as_the_desk_makes_them
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.07s
RED    T16 a key cannot promise a faster delivery than allowed
         test::an_offer_outside_the_limits_is_refused
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.09s
RED    T17 the cash limit is a limit
         test::the_cash_limit_counts_every_offer_and_its_bond
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T18 the cash limit counts down
         test::a_limited_key_runs_a_repo_from_offer_to_delivery
         test::the_cash_limit_counts_every_offer_and_its_bond
         test result: FAILED. 8 passed; 2 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.07s
RED    T19 only the owner sets limits
         test::only_the_owner_sets_limits_and_only_sound_ones
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
RED    T20 the desk call is the root
         test::a_limited_key_signs_only_the_two_calls_as_the_desk_makes_them
         test result: FAILED. 9 passed; 1 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
GREEN  treasury: all guards restored
         test result: ok. 10 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.08s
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
| M8 | `release_allowance` call in `cancel_offer` | a cancelled offer leaves the lender's approval for its unsold units standing |
| M9 | `.max(0)` on the approval left after a cancel | a lender who already lowered its approval cannot cancel, and its cash stays locked |
| F1 | `DeskRefused` check in the faucet | the desk could be put on the token's allowlist and hold shares |
| F2 | once-per-address check | one address mints without limit and re-allowlists itself after removal |
| F3 | `who.require_auth()` | anyone allowlists and mints for any address |

The names of the R, S, C, P, A and T mutations say what their guard does. They cover `roll_part` in `desk_roll`, `sealed_repo`, `sealed_cash`, `proof_keys`, `auditor_keys` and `treasury`.

The checks that each party of a sealed repo makes in the app have their own cheating counterparties in `web/test/agree.test.ts`.
