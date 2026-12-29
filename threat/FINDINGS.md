# Overnight desk: adversarial audit

Scope: `contracts/desk` and `contracts/test_fund`. Everything outside `threat/` was read only.
Part 1 is Allowance mode at commit af36a4a (desk/src/lib.rs sha256 20fe0c22...759e). Line numbers in part 1 refer to that commit.
Part 3 is the sealed repo. Part 5 is `roll_part`.
Part 2 is Signed mode, from the DESK.md design and the uncommitted desk/src/lib.rs with sha256 91e08f5f...f407. Line numbers in part 2 refer to that file.

The table gives the state in the current contract (desk/src/lib.rs sha256 6fb8db6c...698f), read from `cargo test findings`. The sections below describe the versions they were found in.

| id | severity | state today |
|---|---|---|
| F-01 lender profits by failing when the bond is below the haircut | High | accepted: the desk has no price, so the app shows the seller what a failed lender leaves them with before they sign |
| S-01 early return request takes the bond from a lender who is away | High | fixed: delivery is never due before maturity |
| S-03 seller blocks itself on the token and takes the bond | High where the token allows it | open on such a token, no on-chain fix. Spiko's token gives a holder no on-chain way to do it |
| F-02 free round trips empty an offer | Medium | fixed: 100 rounds now cost 13.89 per 100,000 |
| F-03 repo opened with a lender who cannot deliver | Medium | fixed |
| F-04 call depth fakes a lender fault | Medium | fixed: Allowance mode takes only Stellar Asset Contracts |
| S-02 issuer pause during the delivery window | Medium | fixed for a lender who delivers before a claim. After a pause the two still race |
| S-04 holding cap passes the one unit proof | Medium where the token has a cap | open on such a token, no on-chain fix. Spiko's token has no cap |
| F-05 lender without shares recovers the bond | Low | fixed |
| F-06 cash issuer blocks the desk | Low, external | fixed for defaults: a repo cannot be closed against a seller while the desk is blocked |
| F-07, F-08 signatures that miss a state change | Low | handled in the app: it signs the full call for F-07 and retries for F-08. The contract tests stay red |
| S-05 seller cash waits in Returning without pay | Low | accepted by design, no test |
| F-09 I1 is not an equality | Info | fixed in DESK.md: the rule is now "at least". The test of the old equality stays red |

How to run:

```
cd threat/poc && ./sync.sh && cargo test sound      # attacks that failed, must be green
cd threat/poc && ./sync.sh && cargo test findings   # each test states the safe property. Red today: F-01, F-07, F-08, F-09, S-03, S-04, as the table explains
```

`sync.sh` copies the current contract source. Commit 86f302d holds the crate with the af36a4a source, where every F test is red. The crate now holds the current contract. `threat/fixes.patch` (against af36a4a) holds the fixes for F-02 to F-05 and `threat/fixes-signed.patch` (against 91e08f5f) those for S-01 and S-02. Each turned its tests green and left the sound tests green.

No Critical was found in either mode. No path was found that takes the desk's cash or another user's deposit.

## Part 1: Allowance mode findings, by money at risk

### F-01 High (economic): a lender profits by failing whenever the haircut is larger than the bond
- Where: terms rule in DESK.md; `repurchase` fault branch, lib.rs:446.
- Rule: the lender ends with shares worth V for price * (1 + bond). If price * (1 + bond) < V, failing beats honouring. Failing costs one `approve(desk, 0)`; the lender keeps the shares.
- Measured, 1,000 shares worth 1.00, price 0.95, bond 2%, rate 5%, 7 days: honouring earns the lender 0.92, failing earns 31.00. The seller loses 31.00.
- Break-even bond is V / price - 1: 2.05% at price 0.98, 5.27% at 0.95, 11.12% at 0.90. The 50% cap covers prices down to 0.667.
- The demo terms (price 1.00, bond 2%) are on the safe side by 2%.
- Test: `f01_lender_must_not_profit_from_failing`.
- Smallest fix: the contract cannot know V, so it cannot enforce this. Show "if the lender fails you end with price * (1 + bond) per share" beside every offer before the seller signs, and state the break-even in DESK.md. An on-chain option is a `min_keep` argument on `sell` that reverts when cash + bond is lower.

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
- Smallest fix: in Allowance mode require `asset.executable() == Some(Executable::StellarAsset)`. DESK.md already limits the mode to those shares.

### F-05 Low: a lender who sold the shares recovers the bond when the seller is frozen
- Where: lib.rs:408 is checked before the lender fault.
- Steps: the issuer freezes the seller, the lender disposes of the shares, repurchase returns SellerCannotReceive, grace ends, close_default credits the bond to the lender.
- This is the outcome DESK.md states in repurchase step 1, so it is a spec decision. The seller loses the bond they were owed.
- Test: `f05_lender_without_shares_must_not_recover_the_bond`.
- Fix if wanted: judge a lender whose balance or allowance is below the units before the seller check. Keep the seller check ahead of "lender not authorized", so a freeze of both still counts against nobody.

### F-06 Low (external trust, large amounts): the cash issuer can block the desk
- Where: lib.rs:419. Horizon on 2026-12-27: USDC on mainnet and on testnet has auth_revocable true and auth_clawback_enabled false.
- Steps: Circle freezes the desk's balance. Every repurchase reverts with token error 11, grace ends, and each repo closes as a default. Sellers lose the haircut and all cash in the desk is stuck until unfrozen.
- Test: `f06_cash_issuer_block_must_not_default_a_paying_seller`.
- Partial fix: make close_default revert while the desk is not authorized on the cash. Otherwise state the trust in DESK.md.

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
- Fix: write I1 as "cash balance >= ..." in DESK.md.

## Issuer actions while a repo is open

Measured by `issuer_actions_by_state`: 1,000 shares, price 0.95, bond 2%, before interest.

| action | status | seller cash | lender cash | lender shares | matches DESK.md |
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
- At commit 86f302d only: a hostile share token inside repurchase could not re-enter the desk, spend its cash, get it approved through `test_fund.onboard`, or make max_pay be pulled twice. Allowance mode now refuses such tokens, so these tests moved to Signed mode.
- A signature for `sell` does not work with another pay_to or another number of units.
- The seller pays exactly `owed` for any max_pay.
- Interest at the largest classic balance, top rate and longest life does not overflow.
- At the last grace second only repurchase works. One second later only close_default works.
- Views return at most 50 items for any argument.
- The approval outlives offer life, term and grace at 5 second ledgers, and still does down to about 1.2 seconds per ledger with today's 3,110,400 ledger maximum.

Run on testnet with `threat/testnet/footprint.sh` (own test cash, own shares, desk CB7AHD2PUDYIAX3Y4RTDYF2QR532ABSQBEUNGZLFQTOEZM7XETB2SKG6, wasm 815fb68b...51f4). A seller tampers with the resources of their own repurchase:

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

## Part 2: Signed mode findings

The core of the design holds. `deliver` reverts on any failure and does not guess who is at fault, and `claim_failed` makes the seller prove it can receive. Keep both. Judging a seller fault from a failed try_transfer plus a passing lender to lender probe would be Critical: the lender signs the call and can leave the transfer to the seller out of the signature, which produces exactly that picture.

### S-01 High: a seller can demand delivery at once and take the bond from a lender who is away
- Where: `request_return`, `repo.deliver_by = now + repo.delivery_secs`, lib.rs:524.
- Steps: sell into a 7 day offer with a 1 hour delivery window. In the same second call request_return. One hour and one second later call claim_failed. The seller gets the owed cash back plus the bond.
- Measured at price 1.00, bond 2%, 1,000 shares: the seller ends with 1,020 for 1,000 of shares, six days before maturity. A failed try costs the seller at most one day of interest. A lender must be able to sign within the window at any hour of the whole term.
- It pays only while price * (1 + bond) is above the share value, which is the case for the demo terms.
- Test: `s01_lender_must_not_owe_delivery_before_maturity`.
- Smallest fix, tested: `repo.deliver_by = now.max(repo.matures_at) + repo.delivery_secs`. An early return then depends on the lender's goodwill, and the seller's cash waits until then. If early return matters more, raise the minimum window from 1 hour to 1 day.

### S-02 Medium: an issuer pause during the window costs an honest lender the bond
- Where: `deliver`, DeliveryExpired check, lib.rs:548.
- Steps: the seller requests the return, the issuer pauses the token until after deliver_by, then unpauses. deliver is refused although nobody has claimed. The seller's proof now passes and claim_failed pays the bond.
- While the pause lasts the seller cannot claim either, because the one unit proof fails. That part works.
- Test: `s02_lender_must_be_able_to_deliver_after_a_pause_if_unclaimed`.
- Smallest fix, tested: let deliver work for as long as the repo is Returning. Remaining case: after the unpause the lender and the seller race, and a seller who claims first still takes the bond. DESK.md says "while now <= deliver_by" and would need the change.

### S-03 High where the token allows it: the seller blocks itself, then claims
- Where: `claim_failed`, lib.rs:571. The proof shows the seller can receive at claim time, not during the window.
- Steps, on a token where a holder can block and unblock its own account: request_return, block, wait for deliver_by, unblock, claim_failed. The seller gains the bond, 20 per 1,000. With the S-01 and S-02 fixes it still works, because unblock and claim can share one transaction.
- Test: `s03_seller_must_not_block_itself_and_take_the_bond`.
- Spiko at commit 60b7110, read in the source, not run: `renounce_role` panics for the whitelisted role, and only a holder of the whitelister role can revoke it. So the seller has no on-chain way to do this. Spiko's docs say an investor adds a wallet in their account settings. Whether they can also remove one there is UNPROVEN. If they can, this attack works on Spiko.
- No on-chain fix was found: the desk cannot tell a missing signature from a token's refusal, so it cannot record why a delivery failed. State it in DESK.md: Signed mode is safe only for tokens where a holder cannot change its own right to receive. Show lenders which tokens were checked.

### S-04 Medium where the token has a holding cap: the proof passes while delivery cannot
- Where: `claim_failed` moves one raw unit from the seller to itself, lib.rs:580.
- Steps: the seller buys shares up to the token's cap per holder. The transfer of the repo's units fails, the transfer of one unit to itself passes.
- Test: `s04_seller_at_a_holding_cap_must_not_take_the_bond`.
- Spiko's token at 60b7110 has no cap, read in the source. Same rule as S-03: name the condition and check each token.

### S-05 Low: the lender holds a free option while the seller's cash waits
- request_return takes the owed cash at once and stops interest. The lender may deliver in the last second of the window, up to 3 days later, and earns nothing for waiting, but the seller loses the use of both cash and shares. At 5% that is about 0.42 per 1,000 for 3 days. The S-01 fix makes this wait longer for early requests.
- F-01 applies here with less effort: the lender fails by doing nothing.

### The remaining case, stated plainly
If the seller cannot pass the proof for 7 days after deliver_by, for example because the issuer removed the seller or paused the token, anyone can close the repo. Measured: the seller gets the owed cash back and keeps the original cash, the lender keeps the shares and the bond. The seller loses the haircut, the same outcome as a frozen seller in Allowance mode. A lender who chose not to deliver gets the same result if the seller is blocked.

## Checked and found sound (Signed mode)
Run by a test in `signed.rs`:
- A lender who signs deliver without the share transfer gets nothing: everything reverts. The full signature works.
- At deliver_by only deliver works. One second later claim_failed works.
- The three ways out of Returning (deliver, claim, unwind) each pay exactly what the desk holds, once. A second exit, a second request and a repurchase are refused. max_pay above the debt goes back at once.
- A hostile token inside deliver and claim_failed cannot re-enter the desk, spend another lender's cash, or get the desk approved. Control: with every signature granted the same attack does move the cash.

## Part 3: Sealed repo

Scope: `contracts/sealed_repo`, `sealed_cash`, `proof_keys`, `auditor_keys` and the client in `web/src/lib/sealed`, reviewed on 2026-12-28 before the current deployment. No path was found that takes cash from the contract against its state rules. The seven High findings were all in the client: the contract cannot read an amount, so a party that signs without checking accepts whatever the other side put in.

| id | severity | what could happen | state today |
|---|---|---|---|
| C-01 seller does not check the code behind the repo address | High | a hostile contract answers with perfect terms and takes the shares | fixed: the client compares the code hash before anything else |
| C-02 seller reads one price and signs another | High | shares sold for one raw unit | fixed: the client opens the payment that it signs |
| C-03 public terms not compared, and calls signed unread | High | more shares, a shorter term, or a hostile share token | fixed: every term must equal the agreed one, and each party signs only the calls that the client names |
| C-04 lender does not check the refund | High | the lender loses the bond in an unwind | fixed: the client recomputes both notes and compares every byte |
| C-05 repo account names another auditor | High | the seller's client cannot pay and defaults | fixed: all three accounts must name the agreed auditor |
| C-06 a note that opens but can never be paid | High | the seller cannot buy back | fixed with C-04 |
| C-07 a stranger's dust makes a balance unprovable | High | the seller cannot buy back | fixed: the client counts every incoming payment since its last merge and checks its balance against the chain before each proof |
| C-08 a seller with a contract wallet blocks an unwind | Medium | the bond stays locked | fixed in the contract: `open` returns `BadParty` |
| C-09 a silent seller loses the bond 7 days after the deadline | Medium | the lender unwinds | accepted, same as the desk. The app shows the last day to claim |
| C-10 Circle freezes the sealed cash contract | Medium, external | USDC cannot enter or leave. Payments inside go on | accepted. Rule: keep the buy back amount in the sealed balance for the whole term |
| C-11 the share issuer removes, pauses or upgrades | Medium, external | as S-02, S-03 and S-04 | accepted. The app offers sealed repos only for the checked Spiko token |
| C-12 sealed keys live in the browser tab | Medium | a closed tab loses the sealed balance | open in the testnet app, which uses throwaway accounts |
| C-13 a stored note was the agreed one and not the proved one | Low | none found | fixed: the contract stores the note that the proof carried |

Each client check has a test that cheats in that one way (`web/test/agree.test.ts`), and each contract guard is in `bench/mutate.sh`.

The proofs are OpenZeppelin's. We did not review its circuits or its verifier. Its documentation states that the proofs carry no full zero-knowledge guarantee.

## Part 4: Treasury account

Scope: `contracts/treasury`, reviewed on 2026-12-28 before the recorded deployment. No path was found for a limited key to move cash or shares outside its limits: not with another auth tree, several entries, nested signers, or a key that is a contract. The host gives `__check_auth` the desk call first and its transfers after it, read in soroban-env-host 30.0.1 and also run.

| id | severity | what could happen | state today |
|---|---|---|---|
| K-01 a key past its date cannot deliver | Medium | the seller takes the bond of a repo the key had opened | fixed: the date limits posting, not delivery |
| K-02 offers outlive the key | Low | an offer stays open up to 7 days after the key's date | fixed: no offer ends after `until`, and grace counts toward the term limit |
| K-03 the lender in the call is not checked | Low | a key posts for another account that trusts this one | fixed: the lender must be this account |
| K-04 a stolen key trades inside its limits | by design | bonds, and shares bought at the highest price allowed | `contracts/METHODS.md` says how to set limits and what to do after a theft |

Each guard is in `bench/mutate.sh`.

## Part 5: Buy back part and roll the rest

Scope: `roll_part` in `contracts/desk/src/part.rs`, reviewed on 2026-12-28 before its deployment. No path was found that takes the desk's cash, splits shares unevenly, or rounds in the caller's favour.

| id | severity | what could happen | state today |
|---|---|---|---|
| P-01 a seller off the allowlist rolls everything | Low | a new lender, who signs nothing, gets a repo it cannot deliver, and can lose the bond if the issuer relists the seller after the deadline | fixed: with nothing bought back, one raw unit moves from the seller to itself in the same call |

Attacks that failed, each run: 716 random rolls with the same lender (its allowance always equalled its open and unsold units), 200 tiny rolls in one second (the seller's net was never positive), a lender's signature used for another repo, offer, split or payment, shares locked or oversold by one unit, every order of cancel, roll and close in one ledger, and a hostile share token. Control for the last one: with every signature granted the attack does move the cash.

Each guard is in `bench/mutate.sh`.

## Not checked
- This crate runs Signed mode only against a contract token written for the audit. Spiko's own Wasm is covered elsewhere: `contracts/desk/src/test/signed.rs` runs against it, and on testnet the seller to seller transfer (`09628a8f5dabf8c7ce6eff9c2c1e90d39c76c3e16a18f5687e68415fdba8c28c`) and a paid claim (`f4b114f316b018198938742448e4a93e0445751b4995d07b52fd6f8291883449`) both succeeded.
- The web app and the scripts were not audited.
- F-04 on the network, see above.
