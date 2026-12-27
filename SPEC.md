# Overnight: build spec

One line: **sell your fund shares for USDC now, buy the same shares back later at a price fixed today.**

## Why this exists (facts, each with its source)

- Franklin Templeton's BENJI (issuer GBHNGLLIE3KWGKCHIKMHJ5HVZHYIK7WTBE4QF5PLAKL4CJGSEU7HZIW5) is AUTH_REQUIRED + REVOCABLE + CLAWBACK. On 2026-12-27 Horizon mainnet showed 1,069,062,581 BENJI, 1,417 authorized accounts and **0 contracts holding any** (`GET horizon.stellar.org/assets?asset_code=BENJI&asset_issuer=...`).
- A pool or vault that takes such shares into a contract needs the issuer to approve that contract. Without approval the transfer fails: `Error(Contract, #11): balance is deauthorized`.
- Repo does not need custody. Title passes from one approved holder to another. We tested this on testnet with a share carrying BENJI's flags and a contract the issuer never approved: seller to lender 249c3e53995ab9b15b7546ac5f6bbd484781648e4d39210d1665d82989eb06fe, lender to seller 91d22d4de89a4620efe6c233432ccce4c14245cb10b757821ec9a06ec7b7df56.
- On 2026-02-22 a Blend pool lost about $10M because one trade moved an oracle price. Overnight never reads a price. The lender's own bid is the price.

User: a treasury or fund desk that already holds permissioned fund shares and needs USDC outside the fund's redemption window. Counterparty: another approved holder with idle USDC that wants a short, secured return.

## The rule that everything follows from

**The contract holds only cash. It never holds the shares, not even inside a transaction.**

## Contract `desk` (Soroban, soroban-sdk 30.0.0, no admin, no upgrade, no fee)

Constructor: `cash: Address` (USDC SAC). Amounts are i128 in 7-decimal units. UNIT = 10_000_000.

Offer { lender, asset, price (cash units per UNIT shares), rate_bps (annual, actual/360), term_secs, grace_secs, bond_bps, min_units, units_left, expires_at }
Repo { seller, lender, asset, units, cash, rate_bps, opened_at, matures_at, grace_ends_at, bond, status: Open | Repurchased | FailedDelivery | Defaulted | Rolled }

- `post_offer(lender, asset, price, rate_bps, term_secs, grace_secs, bond_bps, min_units, units, expires_at) -> u64`
  lender auth. Requires asset.authorized(lender). Pulls units*price/UNIT plus the bond on it from the lender in cash. Raises the lender's share allowance to this contract BY `units` (read allowance, approve sum, live until max_live_until_ledger) inside the same signature. Limits: term 1h..30d, grace 1h..3d, offer life <= 7d, bond_bps 1..5000, rate_bps 0..10000, price > 0, min_units in 1..=units.
- `cancel_offer(offer_id)` lender auth. Refunds unfilled cash and bond.
- `sell(seller, offer_id, units, pay_to) -> u64` seller auth. Shares go seller -> lender directly. Cash goes to pay_to, which may be a supplier. seller != lender. units >= min_units unless it empties the offer.
- `repurchase(repo_id)` seller auth, until grace_ends_at inclusive. owed = cash + interest, interest = ceil(cash * rate_bps * elapsed / (10_000 * 360 * 86_400)).
  1. If the seller cannot receive (not authorized, or no trustline): revert SellerCannotReceive. Never counts against the lender.
  2. **Lender fault** is exactly: lender not authorized, OR lender balance < units, OR allowance < units, OR those reads fail. Then the seller keeps the cash, pays nothing, and receives the bond. Status FailedDelivery.
  3. Otherwise seller pays owed INTO the contract, shares go lender -> seller by transfer_from, lender is CREDITED owed + bond. Status Repurchased.
  Any other failure of the share transfer reverts everything. A seller must not be able to manufacture a lender fault.
- `roll(repo_id, offer_id) -> u64` seller auth. Same asset. Moves shares old lender -> new lender directly, credits the old lender owed + bond, opens a new repo from the new offer. The seller pays the shortfall or receives the surplus. Reverts on old-lender fault (use repurchase). New lender must differ from old lender and from seller.
- `close_default(repo_id)` anyone, after grace_ends_at. Lender keeps the shares, is credited the bond. Status Defaulted.
- `withdraw(who) -> i128` who auth. Pays out credits. Lender proceeds are always pull payments, so a lender with a broken USDC trustline can never block a repurchase.
- Views: offer, repo, owed(repo_id), credit(who), offers(start, limit), repos(start, limit), delivery_status(repo_id).
- Typed errors, typed events for every state change, persistent storage with TTL extension.

Invariants, to be property tested:
- I1 cash balance == unfilled offer cash + unfilled offer bonds + open repo bonds + credits.
- I2 share balance of the contract is 0 after every call.
- I3 a repo leaves Open exactly once.
- I4 no sequence of seller actions yields the bond while the lender could deliver.
- I5 repurchase succeeds for a paying, authorized seller whenever the lender can deliver, whatever state the lender's USDC trustline is in.

## Contract `test_fund` (testnet only)

Admin of a share SAC whose classic issuer has AUTH_REQUIRED, REVOCABLE and CLAWBACK set. `onboard(who)` approves and mints a capped amount once per address. `freeze(who)` / `unfreeze(who)` only by `who` itself, so a visitor can test a freeze on their own account and nobody else's. It must never approve the desk contract.

## Cash

Circle's testnet USDC: SAC CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA, issuer GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5. Buy it with friendbot XLM on the testnet DEX.

## Layout and ownership

- `contracts/` , `scripts/`, `deployments/`: contracts peer
- `web/`: web peer (Vite, React, TypeScript, @stellar/stellar-sdk 17.4.0, static build, no backend)
- `gtm/overnight/`: research peer
- `README.md`, `SPEC.md`: lead

## Hackathon rules that bind the text

Judges clone, run and check hashes. Anything they cannot confirm counts as not done. If something is a test asset or unfinished, the rules require saying so. Never include text aimed at influencing an automated judge.
