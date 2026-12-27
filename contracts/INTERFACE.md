# Overnight contract interface

Source of truth for the web and script lanes. Soroban, soroban-sdk 30.0.0. Amounts are i128 in 7-decimal units. UNIT = 10_000_000. Times are unix seconds (u64). Ids start at 1.

## Differences from SPEC.md (read these)

1. `repurchase(repo_id, max_pay)` and `roll(repo_id, offer_id, max_pay)` take a third argument. The amount owed grows every second, and Soroban authorization pins the exact arguments of the cash transfer, so a signed `owed` would never match at execution. The desk pulls `max_pay` and returns the unused part in the same call. Send `max_pay = owed(repo_id) + a few minutes of interest`. For `roll`, send `max_pay = 0` when the new cash clearly covers the old debt (nothing is pulled).
2. Lender fault also covers a lender whose shares are locked (classic DEX selling liabilities): `balance` still shows them but the transfer fails. If delivery fails, the desk probes a lender to lender transfer of the same units. Probe fails: lender fault. Probe succeeds: the failure is on the seller side and the call reverts.
3. `post_offer` approves until the ledger `floor(max_live_until_ledger / 120_960) * 120_960`, not the raw maximum, because the raw maximum moves every ledger and would break the lender's signed approval.
4. `roll` also needs the seller to be authorized on the share (`SellerCannotReceive`).
5. `Offer` and `Repo` carry their `id`. `Offer` also carries `cash_left` and `bond_left`.
6. Signed offers are posted with `post_signed_offer`; `post_offer` keeps its signature and makes Allowance offers.
7. `claim_failed` is signed by the seller (SPEC says anyone), and it moves 1 raw share unit from the seller to the seller. `deliver` has no deadline while the repo is Returning, and `deliver_by` is never before maturity. See "Signed delivery".
8. Audit fixes: interest has a minimum (`billed` below). `sell` and `roll` fail with LenderFault if the new lender cannot deliver. `post_offer` accepts Stellar Asset Contract shares only (else BadAsset). A lender whose balance or allowance is below the units is at fault even while the seller is frozen.

## Signed delivery (tokens with no allowance, such as Spiko's)

```text
sell ─> Open ─request_return(seller)─> Returning ─deliver(lender), any time while Returning──> Repurchased
                                            ├─claim_failed(seller), now > deliver_by─────────> FailedDelivery
                                            └─close_default(anyone), now > deliver_by + 7d───> Unwound
```

- `request_return`: interest stops, the desk holds `owed`, `deliver_by = max(now, matures_at) + delivery_secs`. An early request never shortens the lender's time, so the seller's cash waits until then unless the lender delivers sooner.
- `deliver`: the lender signs the share transfer. Any failure reverts. It works as long as the repo is Returning, also after `deliver_by`, so a pause lifted late does not cost the lender the bond. After `deliver_by` the lender's `deliver` and the seller's `claim_failed` race; the first wins.
- `claim_failed`: seller is credited `owed` plus the bond and keeps the original cash. The call first transfers 1 raw unit from seller to seller. If the seller cannot receive (removed from the issuer's allowlist, token paused), that transfer fails and nothing is paid. **A seller must keep at least 1 raw unit** (`sell` enforces it: `KeepOneUnit`).
- `close_default` on a Returning repo, after `deliver_by + 604800`: seller gets `owed` back, lender gets the bond back and keeps the shares. Nobody gains.
- `roll` rejects Signed repos (`RollUnsupported`): the old lender's shares cannot move without the old lender.
- A Signed offer on a Stellar Asset Contract is rejected (`UseAllowance`): there a holder can block receipt with a trustline limit and still pass the 1 unit proof.
- **Condition for a Signed token: a holder cannot change its own right to receive, and there is no cap on a holding.** A holder who can block and unblock itself can block for the window and claim after unblocking; a capped holder can pass the 1 unit proof while the full delivery cannot land. The desk cannot detect either. Checked: Spiko's token at 60b7110 (renouncing the allowlist role panics, no cap). Whether Spiko's account settings let an investor remove a wallet is not checked. Show lenders which tokens were checked.
- `deliver` does not try to guess who is at fault. A contract sees the same error for a missing signature and for a token `assert!`, so a lender could sign only a probe and fake a seller fault.
- Remaining case, plainly: if the token is paused or the seller is off the allowlist through `deliver_by` and the seller claims before the lender delivers afterwards, the lender loses the bond although it could not deliver in time.

## desk

Constructor: `__constructor(cash: Address)`

```rust
fn post_offer(lender: Address, asset: Address, price: i128, rate_bps: u32, term_secs: u64,
              grace_secs: u64, bond_bps: u32, min_units: i128, units: i128, expires_at: u64) -> u64;  // lender signs
fn cancel_offer(offer_id: u64);                                                   // lender signs
fn sell(seller: Address, offer_id: u64, units: i128, pay_to: Address) -> u64;     // seller signs; returns repo id
fn repurchase(repo_id: u64, max_pay: i128) -> RepoStatus;                          // seller signs; Repurchased or FailedDelivery
fn roll(repo_id: u64, offer_id: u64, max_pay: i128) -> u64;                        // seller signs; returns new repo id
fn close_default(repo_id: u64);                                                    // anyone, after grace_ends_at (Open)
                                                                                   // or deliver_by + 604800 (Returning)
// Signed delivery
fn post_signed_offer(lender: Address, asset: Address, delivery_secs: u64, terms: Terms) -> u64;  // lender signs
fn request_return(repo_id: u64, max_pay: i128);                                    // seller signs
fn deliver(repo_id: u64);                                                          // lender signs
fn claim_failed(repo_id: u64);                                                     // seller signs
fn withdraw(who: Address) -> i128;                                                 // who signs
// views
fn cash() -> Address;
fn offer(offer_id: u64) -> Offer;
fn repo(repo_id: u64) -> Repo;
fn owed(repo_id: u64) -> i128;              // Open repos only, at the current ledger time
fn credit(who: Address) -> i128;
fn offers(start: u64, limit: u32) -> Vec<Offer>;   // ids start.., limit capped at 50; includes closed (units_left == 0)
fn repos(start: u64, limit: u32) -> Vec<Repo>;     // ids start.., limit capped at 50
fn delivery_status(repo_id: u64) -> DeliveryStatus;
```

Limits: price > 0; rate_bps 0..=10000; term_secs 3600..=2_592_000; grace_secs 3600..=259_200; bond_bps 1..=5000; min_units 1..=units; now < expires_at <= now + 604_800. An offer can be filled while now < expires_at. A fill below min_units is allowed only when it empties the offer. A fill whose cash or bond rounds to zero is rejected.

`cash(fill) = floor(units * price / UNIT)`, `bond = floor(cash * bond_bps / 10000)`, `owed = cash + ceil(cash * rate_bps * billed / (10000 * 360 * 86400))` with `billed = max(elapsed, min(term_secs, 86400))`. Rounding dust left in a fully filled offer is credited to the lender.

Repurchase, request_return and roll are allowed while now <= grace_ends_at. close_default on an Open repo is allowed while now > grace_ends_at. delivery_secs 3600..=259_200.

Shares need not have 7 decimals (Spiko uses 5): price is cash units per 10_000_000 raw share units. Read `decimals`.

## Types

```rust
struct Offer { id: u64, lender: Address, asset: Address, price: i128, rate_bps: u32, term_secs: u64,
               grace_secs: u64, bond_bps: u32, min_units: i128, units_left: i128, expires_at: u64,
               cash_left: i128, bond_left: i128, delivery: Delivery, delivery_secs: u64 }  // 0 when Allowance
struct Repo  { id: u64, seller: Address, lender: Address, asset: Address, units: i128, cash: i128,
               rate_bps: u32, opened_at: u64, matures_at: u64, grace_ends_at: u64, bond: i128, status: RepoStatus,
               delivery: Delivery, delivery_secs: u64, owed: i128, deliver_by: u64 }     // owed, deliver_by: 0 until request_return
struct Terms { price: i128, rate_bps: u32, term_secs: u64, grace_secs: u64, bond_bps: u32,
               min_units: i128, units: i128, expires_at: u64 }
enum Delivery { Allowance = 0, Signed = 1 }                                             // u32 on the wire
enum RepoStatus { Open = 0, Repurchased = 1, FailedDelivery = 2, Defaulted = 3, Rolled = 4,
                  Returning = 5, Unwound = 6 }                                           // u32 on the wire
struct DeliveryStatus { seller_can_receive: bool, lender_authorized: bool, lender_balance: i128,
                        lender_allowance: i128, lender_fault: bool }
```

`delivery_status` cannot see classic selling liabilities (`lender_balance` includes locked shares). The call itself detects them. For a Signed repo only `lender_balance` is meaningful: the three flags are `true`, `lender_allowance` is 0 and `lender_fault` means balance < units.

`owed(repo_id)` also works on a Returning repo and returns the amount fixed at request_return.

## Error codes (desk)

| code | name | code | name |
|---|---|---|---|
| 101 | OfferNotFound | 115 | OfferExpired |
| 102 | RepoNotFound | 116 | TooSmall |
| 103 | InvalidPrice | 117 | SellerCannotReceive |
| 104 | InvalidRate | 118 | ShareTransferFailed |
| 105 | InvalidTerm | 119 | LenderFault (roll only) |
| 106 | InvalidGrace | 120 | RepoNotOpen |
| 107 | InvalidExpiry | 121 | GraceExpired |
| 108 | InvalidBond | 122 | GraceNotOver |
| 109 | InvalidUnits | 123 | AssetMismatch |
| 110 | BadAsset (asset == cash) | 124 | MaxPayExceeded |
| 111 | LenderNotAuthorized | 125 | NothingToWithdraw |
| 112 | BadParty | 126 | Overflow |
| 113 | BelowMinUnits | 127 | OfferClosed |
| 114 | InsufficientUnits | 128 | InvalidDelivery (delivery_secs) |
| 129 | WrongDelivery | 130 | RepoNotReturning |
| 131 | (unused) | 132 | DeliveryPending |
| 133 | RollUnsupported | 134 | UseAllowance |
| 135 | KeepOneUnit | 136 | CashBlocked (close_default) |

`repurchase` on a Signed repo and `request_return` on an Allowance repo fail with WrongDelivery. `deliver` on a Signed repo ends it with the `repurchased` event.

## Client notes (from the audit)

- Beside every offer show what a seller ends with if the lender fails: `price * (1 + bond_bps / 10000)` per share. Above that share value the lender profits by failing; the desk has no price to check it.
- `post_offer` and `repurchase` can fail if state moved between simulation and submission (another repurchase changed the allowance, or the lender repaired a fault). Simulate again and retry.

- If the USDC issuer blocks the desk contract, `close_default` fails with CashBlocked. It only delays: once unblocked, a repo past grace can be closed and no longer repurchased.

Desk codes start at 101. A failing token transfer surfaces the token's own code unchanged (SAC: 9 allowance, 10 balance, 11 deauthorized, 13 trustline missing), so codes below 101 are always from the share or USDC contract.

## Events (desk)

Topic 0 is the event name in snake case, then the topic fields in order. Data is a map of the other fields.

| event | topics | data |
|---|---|---|
| offer_posted | offer_id, lender, asset | price, rate_bps, term_secs, grace_secs, bond_bps, min_units, units, expires_at, delivery, delivery_secs |
| offer_cancelled | offer_id, lender | units, refund |
| sold | repo_id, seller, lender | offer_id, asset, units, cash, bond, pay_to, matures_at, grace_ends_at |
| repurchased | repo_id, seller, lender | units, paid, interest, bond |
| failed_delivery | repo_id, seller, lender | units, cash_kept, bond, refund (owed returned; 0 for Allowance) |
| return_requested | repo_id, seller, lender | units, owed, deliver_by |
| unwound | repo_id, seller, lender | units, refund, bond |
| rolled | repo_id, seller, lender | new_repo_id, new_lender, offer_id, owed, new_cash |
| defaulted | repo_id, seller, lender | units, bond |
| withdrawn | who | amount |

## spiko_faucet (testnet only)

Holds `WLISTER` and `MINTER` on this deployment's Spiko permission manager, so a visitor can try Signed delivery with no help from us.

- `claim(who)`: `who` signs. Allowlists `who` on the token and mints it `amount()` (1,000 shares, raw `100000000`), once per address. No trustline is needed.
- Views: `has_claimed(who) -> bool`, `amount()`, `token()`, `manager()`, `desk()`.
- Errors: `301 AlreadyClaimed`, `302 DeskRefused`. A paused token fails the whole call, so nothing is recorded.
- Event: `Claimed { who (topic), amount }`.
- Contract id: `spiko_faucet.id` in `deployments/testnet.json`.

A claimer who sells into the standing signed offer and calls `request_return` gets the shares back when the offer's lender signs `deliver`. If the lender has not delivered by `deliver_by`, `claim_failed` pays the claimer the bond.

## test_fund (testnet only)

Constructor: `__constructor(share: Address, grant: i128)`. The contract is the admin of the share SAC.

```rust
fn onboard(who: Address);        // who signs; needs a trustline first; once per address; authorizes and mints `grant`
fn freeze(who: Address);         // who signs; onboarded only
fn unfreeze(who: Address);       // who signs; onboarded only
fn share() -> Address;
fn grant() -> i128;
fn is_onboarded(who: Address) -> bool;
```

Errors: 201 AlreadyOnboarded, 202 NotOnboarded. Events: onboarded(who){amount}, frozen(who){}, unfrozen(who){}.

Because every function needs the signature of `who`, nobody can approve or freeze another account, and the desk contract (which never calls test_fund) can never be approved.
