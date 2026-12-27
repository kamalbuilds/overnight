# Overnight desk: adversarial audit

Scope: `contracts/desk` and `contracts/test_fund`. Everything outside `audit/` was read only.
Part 1 is Allowance mode at commit af36a4a (desk/src/lib.rs sha256 20fe0c22...759e). Line numbers in part 1 refer to that commit.

How to run:

```
cd audit/poc && ./sync.sh && cargo test sound      # attacks that failed, must be green
cd audit/poc && ./sync.sh && cargo test findings   # each test states the safe property, red = finding open
```

`sync.sh` copies the current contract source. `audit/poc/src/lib.rs` as first committed is the audited af36a4a source. `audit/fixes.patch` holds the fixes for F-02 to F-05. With it applied, those tests turned green and all sound tests stayed green.

No Critical was found in Allowance mode. No path was found that takes the desk's cash or another user's deposit.

## Part 1: Allowance mode findings, by money at risk

### F-01 High (economic): a lender profits by failing whenever the haircut is larger than the bond
- Where: terms rule in SPEC.md; `repurchase` fault branch, lib.rs:446.
- Rule: the lender ends with shares worth V for price * (1 + bond). If price * (1 + bond) < V, failing beats honouring. Failing costs one `approve(desk, 0)`; the lender keeps the shares.
- Measured, 1,000 shares worth 1.00, price 0.95, bond 2%, rate 5%, 7 days: honouring earns the lender 0.92, failing earns 31.00. The seller loses 31.00.
- Break-even bond is V / price - 1: 2.05% at price 0.98, 5.27% at 0.95, 11.12% at 0.90. The 50% cap covers prices down to 0.667.
- The demo terms (price 1.00, bond 2%) are on the safe side by 2%.
- Test: `f01_lender_must_not_profit_from_failing`.
- Smallest fix: the contract cannot know V, so it cannot enforce this. Show "if the lender fails you end with price * (1 + bond) per share" beside every offer before the seller signs, and state the break-even in SPEC.md. An on-chain option is a `min_keep` argument on `sell` that reverts when cash + bond is lower.

### F-02 Medium: anyone with one lot of shares can empty any offer for free
- Where: `owed_at`, lib.rs:720. Zero elapsed seconds means zero interest.
- Steps: sell a lot, repurchase it in the same ledger, repeat. A 1,000 share lot emptied a 100,000 share offer in 100 rounds. The attacker paid 0 beyond network fees and the lender earned 0. The lender's cash becomes a credit that they must withdraw and post again.
- No principal is lost. The desk can be kept without liquidity.
- Test: `f02_round_trip_must_not_empty_an_offer_for_free`.
- Smallest fix: charge at least min(term, 1 day) of interest.

### F-03 Medium: `sell` and `roll` open a repo that has already failed
- Where: lib.rs:378 (sell) and lib.rs:510 (roll). Neither checks that the new lender can deliver.
- Steps: a lender with a live offer revokes or lowers the allowance. A seller sells and calls repurchase in the same second. The seller keeps price and bond. At price 1.00 and bond 2% the lender loses 20 per 1,000 to a seller who did nothing; at a haircut above the bond the seller is the one who loses, as in F-01.
- Tests: `f03_sell_must_reject_a_lender_who_cannot_deliver`, `f03_roll_must_reject_a_lender_who_cannot_deliver`.
- Smallest fix: after `open_repo`, return LenderFault if `delivery(..).lender_fault`.

### F-04 Medium: a seller can fake a lender fault with call depth when the share is not a Stellar Asset Contract
- Where: post_offer accepts any contract that answers `authorized`, lib.rs:268; fault inference from two failed transfers, lib.rs:441.
- Steps: the share token calls a compliance hook inside transfer. The seller is a contract that calls repurchase through a chain of contracts. At the right depth the desk's reads fit under the host's 100 frame limit, but the hook inside transfer_from does not. That error can be caught, so both the delivery and the lender to lender probe fail and the honest lender is judged at fault. Seen at a chain of 97: the seller holds price + bond, the lender loses the bond.
- Not possible with a Stellar Asset Contract: its transfer makes no further call, so it succeeds wherever the reads do.
- Test: `f04_call_depth_must_not_make_a_lender_fault`. It runs on the native host with resource limits off. Whether 97 nested Wasm calls fit in a network transaction is UNPROVEN.
- Smallest fix: in Allowance mode require `asset.executable() == Some(Executable::StellarAsset)`. SPEC.md already limits the mode to those shares.

### F-05 Low: a lender who sold the shares recovers the bond when the seller is frozen
- Where: lib.rs:408 is checked before the lender fault.
- Steps: the issuer freezes the seller, the lender disposes of the shares, repurchase returns SellerCannotReceive, grace ends, close_default credits the bond to the lender.
- This is the outcome SPEC.md states in repurchase step 1, so it is a spec decision. The seller loses the bond they were owed.
- Test: `f05_lender_without_shares_must_not_recover_the_bond`.
- Fix if wanted: judge a lender whose balance or allowance is below the units before the seller check. Keep the seller check ahead of "lender not authorized", so a freeze of both still counts against nobody.

### F-06 Low (external trust, large amounts): the cash issuer can block the desk
- Where: lib.rs:419. Horizon on 2026-12-27: USDC on mainnet and on testnet has auth_revocable true and auth_clawback_enabled false.
- Steps: Circle freezes the desk's balance. Every repurchase reverts with token error 11, grace ends, and each repo closes as a default. Sellers lose the haircut and all cash in the desk is stuck until unfrozen.
- Test: `f06_cash_issuer_block_must_not_default_a_paying_seller`.
- Partial fix: make close_default revert while the desk is not authorized on the cash. Otherwise state the trust in SPEC.md.

### F-07 Low: a repurchase signed while the lender is at fault reverts if the lender repairs first
- Where: lib.rs:419. The simulated signature has no cash transfer in it.
- Test: `f07_fault_signature_must_survive_a_lender_repair`, with a control where the same signature works.
- Fix (client): always sign the tree that includes `cash.transfer(seller, desk, max_pay)`, and do not wait for the last minutes of grace.

### F-08 Low: a repurchase between simulation and submission makes post_offer revert
- Where: lib.rs:295. The signed approve carries the old allowance sum.
- Test: `f08_post_offer_must_survive_a_repurchase_in_between`, with a control. No money moves.
- Fix (client): simulate again and retry.

### F-09 Info: I1 is not an equality
- Anyone can send cash to the desk. Test: `f09_i1_must_hold_after_a_donation`. The surplus stays in the desk forever.
- Fix: write I1 as "cash balance >= ..." in SPEC.md.

## Issuer actions while a repo is open

Measured by `issuer_actions_by_state`: 1,000 shares, price 0.95, bond 2%, before interest.

| action | status | seller cash | lender cash | lender shares | matches SPEC.md |
|---|---|---|---|---|---|
| lender frozen | FailedDelivery | +969 | -969 | 1,000 frozen | yes |
| lender clawed back | FailedDelivery | +969 | -969 | 0 | yes |
| seller frozen until grace ends | Defaulted | +950 | -950 | 1,000 | yes |
| both frozen until grace ends | Defaulted | +950 | -950 | 1,000 frozen | yes |

The lender carries the issuer's actions on the lender, including the loss of the bond without any wrong act. The seller carries the issuer's actions on the seller, up to the haircut. An issuer who colludes with a seller can take price + bond from a lender, so a lender must trust the issuer.

## Checked and found sound (Allowance mode)

Run by a test in `sound.rs`:
- Lender limit at the balance and buying liabilities filling the rest are not read as a fault. The lender to lender probe passes.
- Seller low limit, buying liabilities on the seller's line, and a removed trustline never pay the bond.
- Two repos, two sellers, one lender, a cancelled offer, and an allowance equal to the exact sum: every order delivers.
- A hostile share token called inside repurchase cannot re-enter the desk, spend the desk's cash, or get the desk approved through `test_fund.onboard`.
- A hostile token that uses the seller's signed cash transfer first makes the call revert. max_pay is not pulled twice.
- A signature for `sell` does not work with another pay_to or another number of units.
- The seller pays exactly `owed` for any max_pay.
- Interest at the largest classic balance, top rate and longest life does not overflow.
- At the last grace second only repurchase works. One second later only close_default works.
- Views return at most 50 items for any argument.
- The approval outlives offer life, term and grace at 5 second ledgers, and still does down to about 1.2 seconds per ledger with today's 3,110,400 ledger maximum.

Run on testnet with `audit/testnet/footprint.sh` (own test cash, own shares, desk CB7AHD2PUDYIAX3Y4RTDYF2QR532ABSQBEUNGZLFQTOEZM7XETB2SKG6, wasm 815fb68b...51f4). A seller tampers with the resources of their own repurchase:

| transaction | result | repo after |
|---|---|---|
| lender trustline removed from the footprint, 9a40cf006afc3edf8b431c5169b87ab1c90051795946e98f628d967f155d6357 | Trapped | Open |
| lender trustline declared read only, 9e92cfe7bda3cabbe4f2e45d37dec64d48fe15da295aa9501850605a33394814 | Trapped | Open |
| instruction limit cut to 60%, 591b1df4180105a1123cdd731a3fc3e33152db26f025724863ef12c193df696b | ResourceLimitExceeded | Open |
| untouched control, 2356ffa0fdcc9e43c40730ec50a420443f3aa50444c2edbc2b16c477c685dfee | success | Repurchased |

Read in the code, not run:
- Offers cannot change after posting and ids are never reused, so signing an offer id fixes the terms.
- An archived entry fails the transaction before it runs, so it is not read as zero.
- `asset == cash` is refused in post_offer.
