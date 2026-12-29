# Overnight contract interface

Source of truth for the web and script lanes. Soroban, soroban-sdk 30.0.0. Amounts are i128 in 7-decimal units. UNIT = 10_000_000. Times are unix seconds (u64). Ids start at 1.

## Differences from DESK.md (read these)

1. `repurchase(repo_id, max_pay)` and `roll(repo_id, offer_id, max_pay)` take a third argument. The amount owed grows every second, and Soroban authorization pins the exact arguments of the cash transfer, so a signed `owed` would never match at execution. The desk pulls `max_pay` and returns the unused part in the same call. Send `max_pay = owed(repo_id) + a few minutes of interest`. For `roll`, send `max_pay = 0` when the new cash clearly covers the old debt (nothing is pulled).
2. Lender fault also covers a lender whose shares are locked (classic DEX selling liabilities): `balance` still shows them but the transfer fails. If delivery fails, the desk probes a lender to lender transfer of the same units. Probe fails: lender fault. Probe succeeds: the failure is on the seller side and the call reverts.
3. `post_offer` approves until the ledger `floor(max_live_until_ledger / 120_960) * 120_960`, not the raw maximum, because the raw maximum moves every ledger and would break the lender's signed approval.
4. `roll` also needs the seller to be authorized on the share (`SellerCannotReceive`).
5. `Offer` and `Repo` carry their `id`. `Offer` also carries `cash_left` and `bond_left`.
6. Signed offers are posted with `post_signed_offer`; `post_offer` keeps its signature and makes Allowance offers.
7. `claim_failed` is signed by the seller, and it moves 1 raw share unit from the seller to the seller. `deliver` has no deadline while the repo is Returning, and `deliver_by` is never before maturity. See "Signed delivery".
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
- `roll` rejects Signed repos (`RollUnsupported`): the old lender's shares cannot move without the old lender. `roll_part` on `desk_roll` takes both signatures.
- A Signed offer on a Stellar Asset Contract is rejected (`UseAllowance`): there a holder can block receipt with a trustline limit and still pass the 1 unit proof.
- **Condition for a Signed token: a holder cannot change its own right to receive, and there is no cap on a holding.** A holder who can block and unblock itself can block for the window and claim after unblocking; a capped holder can pass the 1 unit proof while the full delivery cannot land. The desk cannot detect either. Checked: Spiko's token at 60b7110 (renouncing the allowlist role panics, no cap). Whether Spiko's account settings let an investor remove a wallet is not checked. Show lenders which tokens were checked.
- `deliver` does not try to guess who is at fault. A contract sees the same error for a missing signature and for a token `assert!`, so a lender could sign only a probe and fake a seller fault.
- Remaining case, plainly: if the token is paused or the seller is off the allowlist through `deliver_by` and the seller claims before the lender delivers afterwards, the lender loses the bond although it could not deliver in time.

## desk

Constructor: `__constructor(cash: Address)`

```rust
fn post_offer(lender: Address, asset: Address, price: i128, rate_bps: u32, term_secs: u64,
              grace_secs: u64, bond_bps: u32, min_units: i128, units: i128, expires_at: u64) -> u64;  // lender signs
fn cancel_offer(offer_id: u64);                                                   // lender signs; refunds the unsold cash and bond, leaves the lender's approval as the lender set it; cancel first, then lower it to the units of the open repos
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
fn offer_count() -> u64;                    // the last offer id, 0 before the first offer
fn repo_count() -> u64;                     // the last repo id, 0 before the first repo
fn offers(start: u64, limit: u32) -> Vec<Offer>;   // ids start.., limit capped at 50; includes closed (units_left == 0)
fn repos(start: u64, limit: u32) -> Vec<Repo>;     // ids start.., limit capped at 50
fn delivery_status(repo_id: u64) -> DeliveryStatus;
```

Limits: price > 0; rate_bps 0..=10000; term_secs 3600..=2_592_000; grace_secs 3600..=259_200; bond_bps 1..=5000; min_units 1..=units; now < expires_at <= now + 604_800. An offer can be filled while now < expires_at. A fill below min_units is allowed only when it empties the offer. A fill whose cash or bond rounds to zero is rejected.

`cash(fill) = floor(units * price / UNIT)`, `bond = floor(cash * bond_bps / 10000)`, `owed = cash + ceil(cash * rate_bps * billed / (10000 * 360 * 86400))` with `billed = max(elapsed, min(term_secs, 86400))`. Rounding dust left in a fully filled offer is credited to the lender.

Repurchase, request_return and roll are allowed while now <= grace_ends_at. close_default on an Open repo is allowed while now > grace_ends_at. delivery_secs 3600..=259_200.

Shares need not have 7 decimals (Spiko uses 5): price is cash units per 10_000_000 raw share units. Read `decimals`.

## desk_roll

The same source as `desk` with one more function, built as its own crate, so the code of the desk that is already deployed stays byte for byte the same. Everything above holds for it too. The two desks share no state: an offer or a repo belongs to the desk it was opened on. Address and hashes: `deployments/roll.json`.

```rust
fn roll_part(repo_id: u64, offer_id: u64, units_back: i128, max_pay: i128) -> u64;  // seller signs, and for Signed repos
                                                                                   // the old lender too; returns the new repo id
```

- Ends an Open repo. `units_back` shares go to the seller and `repo.units - units_back` go to the lender of `offer_id`, straight from the old lender. `units_back` is 0 to `repo.units - 1`; to buy everything back use `repurchase` or `request_return`.
- The old lender is credited `owed(repo_id)` for the whole repo plus its bond, whatever the split. Nothing is divided pro rata, so nothing is rounded beyond the two formulas above: `owed` rounds up, the new `cash` rounds down.
- The seller's net is `cash(units_rolled) - owed`. If negative, the desk pulls `max_pay` and returns the unused part. If the new cash covers the debt, send `max_pay = 0`.
- The result equals buying everything back and selling `units_rolled` into the same offer in the same second. A property test compares the two.
- The new offer may have another rate, term, price or bond, and may come from the same lender. In that case the shares are moved from the lender to itself, which shows that they are free to move.
- Works for Signed repos, which `roll` rejects: the old lender signs the same call, and its signature covers the exact transfers. A lender that will not sign leaves the repo as it was, and `request_return` stays open to the seller.
- Allowed while now <= grace_ends_at. Fails with LenderFault if the old lender cannot give the shares or the new one could not give them back, and with KeepOneUnit if a Signed seller would keep nothing to claim with. With `units_back = 0` on a Signed repo the seller also signs a transfer of 1 raw unit to itself, which shows that it can still receive.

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
| part_rolled (desk_roll) | repo_id, seller, lender | units_back, units_rolled, new_repo_id, new_lender, offer_id, owed, new_cash |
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

## sealed_repo (one contract per repo)

A repo whose price, buy back price and bond move on a confidential token. The shares move wallet to wallet in public, as with Signed delivery. The contract is an account on the cash token and never holds shares. There is no admin, no upgrade and no fee.

```text
create ─> Created ─fund(lender)─> Funded ─open(both)─> Open ─request_return(seller)─> Returning ─deliver(lender)────> Repurchased
                                    └─cancel(lender)─> Cancelled  └─close_default─> Defaulted    ├─claim_failed(seller)─> FailedDelivery
                                                                                                  └─unwind(a party)──────> Unwound
```

```rust
fn __constructor(terms: Terms);                        // the lender deploys it
fn register(auditor_id: u32, data: Bytes);             // lender signs; opens the repo's account on the cash token
fn fund(data: Bytes);                                  // lender signs; the bond
fn open(data: Bytes, repay: Note, refund: Note);       // both sign; shares and price change hands
fn request_return(data: Bytes);                        // seller signs, until grace_ends_at
fn deliver();                                          // lender signs, while Returning
fn claim_failed();                                     // seller signs, after deliver_by
fn close_default();                                    // anyone, after grace_ends_at
fn unwind(data: Bytes);                                // after deliver_by + 604800; only a party can prove data
fn cancel();                                           // lender signs, while Funded
fn collect(data: Bytes);                               // the party that owns the balance signs
fn repo() -> Repo;

struct Terms { lender: Address, seller: Address, shares: Address, units: i128, cash: Address,
               open_by: u64, term_secs: u64, grace_secs: u64, delivery_secs: u64 }
struct Note  { commitment: BytesN<64>, r_e_point: BytesN<64>, sigma: BytesN<32>, v_tilde: BytesN<32> }
struct Repo  { terms: Terms, status: Status, notes: Map<Symbol, Note>,   // bond, price, repay, refund
               matures_at: u64, grace_ends_at: u64, deliver_by: u64 }
enum Status  { Created = 0, Funded = 1, Open = 2, Returning = 3, Repurchased = 4, FailedDelivery = 5,
               Defaulted = 6, Unwound = 7, Cancelled = 8 }
```

`data` is the XDR of the cash token's `TransferData` or `RegisterData`: the payload and its proof.

**How a contract enforces an amount that it cannot read**

- A payment's commitment is fixed by its amount and its blinding. The token checks the proof that the payment carries that commitment. The parties agree the commitments of the buy back (`repay`) and of its refund (`refund`) at opening. The contract accepts those two payments only if they carry them, else `WrongAmount`.
- Every final state gives the whole balance to one party, so `collect` needs no amount: Repurchased, Defaulted, Unwound and Cancelled pay the lender. FailedDelivery pays the seller its own payment and the bond.
- Seller and lender each derive the key of the repo's account from their own viewing key and the other's public one. Either can prove a payout. Only the contract can authorize one, and only to the party that the state names.
- `sealed_cash` lets a contract receive only in a call that it made itself. A stranger cannot change a repo's balance.

**What each party checks before it signs `open`**

The contract cannot tell a wrong amount from a right one at opening. The client (`web/src/lib/sealed/agree.ts`) stops unless all of this holds:

- The address runs the published `sealed_repo` code, and every public term is the agreed one.
- All three accounts name the agreed auditor, and the repo's account has the key that the two parties share.
- Seller: the agreed bond is in the repo, the payment in `data` carries the agreed price, and `repay` and `refund` are the notes that the seller can pay and receive.
- Lender: `repay` and `refund` carry the agreed buy back price.
- Each party signs only the calls named in the client, not whatever a simulation returns.

**Rules for the parties**

- The buy back price is one fixed amount. It does not grow with time and an early return costs the same.
- Keep the buy back amount in the sealed balance for the whole term. Circle can freeze an address. If it froze the sealed cash contract, sealed payments between accounts would still settle, and moving USDC in or out would wait.
- A seller who cannot receive shares cannot claim. After `deliver_by` plus 7 days either party can unwind: the seller gets its payment back and the lender the bond.
- A seller who does not claim within those 7 days can lose the bond to an unwind.
- The seller must be an account with its own key, not a contract (`BadParty`).
- The same token condition as Signed delivery holds: a holder cannot change its own right to receive, and there is no cap on a holding.
- A lost sealed key means a lost sealed balance. An address registers once.

**What is public and what is not**

| Public | Encrypted, readable by both parties and the auditor |
|---|---|
| Both addresses, share token, share count, dates, status | Price |
| That a payment happened, and between whom | Buy back price |
| USDC moved into or out of the sealed balance | Bond |

[OpenZeppelin states](https://github.com/OpenZeppelin/stellar-contracts/blob/bb10b0a51dd331e6cacb6adf7bf87b706e413a12/packages/confidential/README.md) that its proofs carry no full zero-knowledge guarantee. The amounts are not published in readable form. That is the whole claim.

| code | name | code | name |
|---|---|---|---|
| 401 | BadParty | 409 | OfferExpired |
| 402 | BadAsset | 410 | GraceExpired |
| 403 | InvalidUnits | 411 | GraceNotOver |
| 404 | InvalidTerm | 412 | DeliveryPending |
| 405 | InvalidGrace | 413 | KeepOneUnit |
| 406 | InvalidDelivery | 414 | BadPayment |
| 407 | InvalidExpiry | 415 | WrongAmount |
| 408 | WrongStatus | | |

Codes from 3500 come from the cash token. 3506 means that the proof does not match the payer's current balance.

| event | topics | data |
|---|---|---|
| funded | lender, seller | shares, units |
| opened | lender, seller | units, matures_at, grace_ends_at |
| return_requested | lender, seller | deliver_by |
| closed | status, paid | |

## sealed_cash, proof_keys, auditor_keys

- `sealed_cash` is OpenZeppelin's `ConfidentialToken` over Circle's USDC with one rule added (above). It has no admin, no freeze and no clawback of its own.
- `proof_keys` holds OpenZeppelin's five verification keys, set once in the constructor. Nobody can replace one.
- `auditor_keys`: `add_key(point) -> u32` is open to anyone, `get_key(id)`. A key cannot be replaced.

## treasury (an account contract for a lender)

A lender that is an organization, with one owner key and any number of limited keys. The desk calls `require_auth` on it like on any lender. The contract holds no signature logic: the transaction attaches one signer to its auth entry, and `__check_auth` delegates to that signer ([CAP-71](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0071.md), protocol 27). No admin, no upgrade, no fee.

```rust
fn __constructor(owner: Address, desk: Address, cash: Address);
fn allow(key: Address, limits: Limits);                // owner signs; replaces earlier limits
fn revoke(key: Address);                               // owner signs
fn limits(key: Address) -> Option<Limits>;
fn owner() -> Address;  fn desk() -> Address;  fn cash() -> Address;

struct Limits { asset: Address, cash: i128, max_price: i128, min_rate_bps: u32, max_bond_bps: u32,
                max_term_secs: u64, min_delivery_secs: u64, until: u64 }
```

| Signer | May sign for the treasury |
|---|---|
| Owner | Anything |
| Limited key | `post_signed_offer` on the one desk, for the one asset, inside its limits |
| Limited key | `deliver` on the one desk, for the one asset. Also after `until`: a missed delivery costs the bond |
| Anyone else | Nothing |

- `cash` is what the key may still lock, bonds included. It counts down with every offer. A finished or cancelled offer does not raise it.
- `max_price` is in the unit of the desk: cash per 10,000,000 raw share units.
- `max_term_secs` covers term and grace together. No offer ends after `until`.
- The transfer that the desk makes inside each call is part of what the key signs. The same transfer outside the desk call is refused.
- Give an owner key that you control. The owner cannot be replaced.
- Allow only a token that you trust. `deliver` on a hostile token is not safe for any lender.

**What a stolen key can cost.** Its thief can post offers inside the limits and sell into them. The treasury then holds shares bought at up to `max_price`, and loses the bond of any repo that nobody delivers in time. Set `max_price` below the value of the share, keep `max_bond_bps` small, and set `min_delivery_secs` to a day or more, so that the owner has time to deliver. After a theft: `revoke` the key, then `cancel_offer` on each open offer.

| code | name | code | name |
|---|---|---|---|
| 501 | OneSigner | 505 | OutsideLimits |
| 502 | UnknownKey | 506 | OverLimit |
| 503 | KeyExpired | 507 | BadLimits |
| 504 | NotAllowed | | |

The network reports a refusal by an account contract as `Error(Auth, InvalidAction)`. The code is in the diagnostic events.

| event | topics | data |
|---|---|---|
| key_allowed | key | limits |
| key_revoked | key | |
