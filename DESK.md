# Overnight: build spec

One line: **sell your fund shares for USDC now, buy the same shares back later at a price fixed today.**

## Why this exists (facts, each with its source)

- Permissioned fund shares can only sit in wallets the issuer has approved. A pool or vault that takes them into a contract needs the issuer to approve that contract. Without approval the transfer fails. Shown on testnet for a classic asset with AUTH_REQUIRED: `Error(Contract, #11): balance is deauthorized`.
- Repo does not need custody. Title passes from one approved holder to another. Tested on testnet with a contract the issuer never approved: seller to lender 249c3e53995ab9b15b7546ac5f6bbd484781648e4d39210d1665d82989eb06fe, back 91d22d4de89a4620efe6c233432ccce4c14245cb10b757821ec9a06ec7b7df56.
- **Spiko (SAFO, USTBL, EUTBL) is the first target.** Its docs say an investor can allowlist a wallet they hold themselves and that shares move freely between allowlisted wallets (docs.spiko.io/documentation/tokenization/transfers). Its Stellar token (github.com/spiko-tech/stellar-contracts, commit 60b7110) checks WHITELISTED_ROLE on both sides of `transfer` and has **no approve and no transfer_from**.
- **BENJI is not a target today and we never say it is.** All 1,417 authorized mainnet accounts have their own key at weight 0 and the same outside keys sign for them, so holders cannot sign for themselves.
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
- `cancel_offer(offer_id)` lender auth. Refunds unfilled cash and bond and leaves the lender's approval as the lender set it. The approval that `post_offer` raised stays until the lender lowers it with `approve` on the share. The desk spends it only for the units of an open repo. Cancel first, then lower the approval to the units of your open repos: once the offer is closed no sale can land, so every buy back finds its units approved.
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
- I1 cash balance >= (equal, unless someone donates cash to the desk) unfilled offer cash + unfilled offer bonds + open and returning repo bonds + owed cash held for returning repos + credits.
- I2 share balance of the contract is 0 after every call.
- I3 a repo leaves Open exactly once.
- I4 no sequence of seller actions yields the bond while the lender could deliver.
- I5 repurchase succeeds for a paying, authorized seller whenever the lender can deliver, whatever state the lender's USDC trustline is in.

## Two ways to return the shares (added 2026-12-27)

An offer carries `delivery`: Allowance or Signed.
- **Allowance**: for Stellar Asset Contract shares. As described above.
- **Signed**: for tokens with no allowance, such as Spiko's. post_offer takes no allowance and must not call approve, allowance or authorized.
  1. `request_return(repo_id, max_pay)` seller auth, until grace_ends_at. Interest stops. The desk holds the owed cash. Status Returning, deliver_by = max(now, matures_at) + delivery_secs (offer field, 1h..3d). An early request is allowed, but the lender owes delivery only from maturity, so a seller cannot demand it while the lender is away (audit S-01).
  2. `deliver(repo_id)` lender auth, for as long as the repo is Returning, so an issuer pause that ends after deliver_by does not cost an honest lender the bond unless someone claimed first (audit S-02). Shares go lender -> seller under the lender's signature. Lender is credited owed + bond. Status Repurchased.
  3. `claim_failed(repo_id)` seller auth, after deliver_by. The seller is credited the owed cash back plus the bond and keeps the original cash. Status FailedDelivery.
  A seller who cannot receive must not profit. Decide how deliver proves a seller-side failure, using the lender to lender probe where the token allows it, and write down the remaining case plainly.
  roll for a Signed repo needs the old lender's signature. If that cannot be done safely, reject roll for Signed repos with a typed error.
- Prove Signed mode against **Spiko's own token and permission-manager contracts built from their source**, unmodified, on testnet. Check their licence first: if there is none, build from a separate clone outside this repo, commit none of their code, and record the commit and wasm hash.
- **Token conditions for Signed mode** (audit S-03, S-04). It is safe only for a token where a holder cannot change its own right to receive and where no holding cap exists. Otherwise a seller can block the delivery and take the bond. Spiko source at 60b7110 meets both on chain. The web app names the checked tokens and warns on any other.
- Shares may not have 7 decimals (Spiko uses 5). Price stays "cash units per 10_000_000 raw share units". Clients must read `decimals`.

## What a failed return is worth (audit F-01)

The desk reads no price, so it cannot know the share value V. A lender who fails keeps the shares and has paid price * (1 + bond). Failing pays the lender whenever V is above that, so the break-even bond is V / price - 1: 2.05% at price 0.98, 5.27% at 0.95. The app shows the seller "if the lender fails you end with price * (1 + bond) per share" beside every offer, before signing. Offer terms never change after posting, so the signature fixes that number.

## Sealed repo (added 2026-12-28)

A second way to run the same trade, for desks that do not want the price of their cash on the public record. The desk above does not change.

- One contract per repo, on OpenZeppelin's confidential token at commit bb10b0a, unmodified behind one added rule (`sealed_cash`). The repo contract is an account on that token, so the rule holds: the contract holds only cash, never shares, and the issuer never approves it.
- Why one contract each: a balance on the token is one commitment. With one repo per balance, every final state gives the whole balance to one party, and no payout needs an amount that the contract cannot read.
- Two payments need an amount check: the buy back and its refund after an unwind. Both parties fix their commitments at opening. The contract compares.
- The seller and the lender derive the repo's account key from each other's viewing keys, so either can prove a payout. Only the contract authorizes one.
- Interest is fixed at opening, because a growing amount has no fixed commitment.
- An auditor named at registration can read every payment. The contract does not choose the auditor.
- Claim limit: amounts are not published in readable form. OpenZeppelin states that the proofs carry no full zero-knowledge guarantee, so no text here or in the app promises more.

Invariants, property tested in `contracts/sealed_repo/src/test/property.rs` with a model that can read the amounts:
- S1 the share balance of the repo is 0 after every call.
- S2 a repo reaches one final state, once, and that state names one owner of the whole balance.
- S3 no value appears or disappears across the seller, the lender and the repo.
- S4 a seller gets the bond only after the lender missed the deadline.

## Treasury account (added 2026-12-28)

A lender that is an organization should not need its full key to post an offer. `contracts/treasury` is an account contract. The desk does not know about it and did not change.

- The owner key signs anything. A limited key signs offers and deliveries only: one desk, one asset, a total of cash, a price ceiling, a rate floor, a bond ceiling, a term ceiling, a last day.
- Signing is CAP-71 delegation: one auth entry for the treasury, with the owner or the key attached as its signer.
- The issuer allowlists the treasury account, because it is the holder. It still never allowlists the desk. The limited key can hold no share.
- Why bounds on the terms, and not only a cash total: without them a stolen key could buy shares from its thief at any price.

## Contract `test_fund` (testnet only)

Admin of a share SAC whose classic issuer has AUTH_REQUIRED, REVOCABLE and CLAWBACK set. `onboard(who)` approves and mints a capped amount once per address. `freeze(who)` / `unfreeze(who)` only by `who` itself, so a visitor can test a freeze on their own account and nobody else's. It must never approve the desk contract.

## Cash

Circle's testnet USDC: SAC CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA, issuer GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5. Buy it with friendbot XLM on the testnet DEX.

## Layout and ownership

- `contracts/` , `bench/`, `deployments/`: contracts peer
- `web/`: web peer (Vite, React, TypeScript, @stellar/stellar-sdk 17.4.0, static build, no backend)
- `README.md`, `DESK.md`: lead

## Hackathon rules that bind the text

Judges clone, run and check hashes. Anything they cannot confirm counts as not done. If something is a test asset or unfinished, the rules require saying so. Never include text aimed at influencing an automated judge.