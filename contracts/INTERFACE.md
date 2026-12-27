# Overnight contract interface

Source of truth for the web and script lanes. Soroban, soroban-sdk 30.0.0. Amounts are i128 in 7-decimal units. UNIT = 10_000_000. Times are unix seconds (u64). Ids start at 1.

## Differences from SPEC.md (read these)

1. `repurchase(repo_id, max_pay)` and `roll(repo_id, offer_id, max_pay)` take a third argument. The amount owed grows every second, and Soroban authorization pins the exact arguments of the cash transfer, so a signed `owed` would never match at execution. The desk pulls `max_pay` and returns the unused part in the same call. Send `max_pay = owed(repo_id) + a few minutes of interest`. For `roll`, send `max_pay = 0` when the new cash clearly covers the old debt (nothing is pulled).
2. Lender fault also covers a lender whose shares are locked (classic DEX selling liabilities): `balance` still shows them but the transfer fails. If delivery fails, the desk probes a lender to lender transfer of the same units. Probe fails: lender fault. Probe succeeds: the failure is on the seller side and the call reverts.
3. `post_offer` approves until the ledger `floor(max_live_until_ledger / 120_960) * 120_960`, not the raw maximum, because the raw maximum moves every ledger and would break the lender's signed approval.
4. `roll` also needs the seller to be authorized on the share (`SellerCannotReceive`).
5. `Offer` and `Repo` carry their `id`. `Offer` also carries `cash_left` and `bond_left`.

## desk

Constructor: `__constructor(cash: Address)`

```rust
fn post_offer(lender: Address, asset: Address, price: i128, rate_bps: u32, term_secs: u64,
              grace_secs: u64, bond_bps: u32, min_units: i128, units: i128, expires_at: u64) -> u64;  // lender signs
fn cancel_offer(offer_id: u64);                                                   // lender signs
fn sell(seller: Address, offer_id: u64, units: i128, pay_to: Address) -> u64;     // seller signs; returns repo id
fn repurchase(repo_id: u64, max_pay: i128) -> RepoStatus;                          // seller signs; Repurchased or FailedDelivery
fn roll(repo_id: u64, offer_id: u64, max_pay: i128) -> u64;                        // seller signs; returns new repo id
fn close_default(repo_id: u64);                                                    // anyone, after grace_ends_at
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

`cash(fill) = floor(units * price / UNIT)`, `bond = floor(cash * bond_bps / 10000)`, `owed = cash + ceil(cash * rate_bps * elapsed / (10000 * 360 * 86400))`. Rounding dust left in a fully filled offer is credited to the lender.

Repurchase and roll are allowed while now <= grace_ends_at. close_default is allowed while now > grace_ends_at.

## Types

```rust
struct Offer { id: u64, lender: Address, asset: Address, price: i128, rate_bps: u32, term_secs: u64,
               grace_secs: u64, bond_bps: u32, min_units: i128, units_left: i128, expires_at: u64,
               cash_left: i128, bond_left: i128 }
struct Repo  { id: u64, seller: Address, lender: Address, asset: Address, units: i128, cash: i128,
               rate_bps: u32, opened_at: u64, matures_at: u64, grace_ends_at: u64, bond: i128, status: RepoStatus }
enum RepoStatus { Open = 0, Repurchased = 1, FailedDelivery = 2, Defaulted = 3, Rolled = 4 }  // u32 on the wire
struct DeliveryStatus { seller_can_receive: bool, lender_authorized: bool, lender_balance: i128,
                        lender_allowance: i128, lender_fault: bool }
```

`delivery_status` cannot see classic selling liabilities (`lender_balance` includes locked shares). The call itself detects them.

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
| 114 | InsufficientUnits | | |

Desk codes start at 101. A failing token transfer surfaces the token's own code unchanged (SAC: 9 allowance, 10 balance, 11 deauthorized, 13 trustline missing), so codes below 101 are always from the share or USDC contract.

## Events (desk)

Topic 0 is the event name in snake case, then the topic fields in order. Data is a map of the other fields.

| event | topics | data |
|---|---|---|
| offer_posted | offer_id, lender, asset | price, rate_bps, term_secs, grace_secs, bond_bps, min_units, units, expires_at |
| offer_cancelled | offer_id, lender | units, refund |
| sold | repo_id, seller, lender | offer_id, asset, units, cash, bond, pay_to, matures_at, grace_ends_at |
| repurchased | repo_id, seller, lender | units, paid, interest, bond |
| failed_delivery | repo_id, seller, lender | units, cash_kept, bond |
| rolled | repo_id, seller, lender | new_repo_id, new_lender, offer_id, owed, new_cash |
| defaulted | repo_id, seller, lender | units, bond |
| withdrawn | who | amount |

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
