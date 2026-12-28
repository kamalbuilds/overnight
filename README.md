# Overnight

**Sell your fund shares for USDC now. Buy the same shares back later at a price fixed today.**

Overnight is a repo desk for permissioned fund shares on Stellar. An outright sale gives you cash and ends your position. Overnight brings the position back: the same number of shares returns at a price fixed on day one. If the lender cannot return them, you keep the cash and take the lender's bond.

Shares go straight from one approved holder's wallet to another. The contract holds only cash, so the fund issuer never has to approve a contract.

![A finished repo on testnet: nine confirmed steps, the seller has all 1,000 shares back, the desk contract holds zero](web/shots/spiko-done-1200.png)

*One full repo in the app, on testnet, with our own deployment of Spiko's fund token.*

## Sellers and lenders

- **The seller:** a treasury or fund desk that holds tokenized fund shares and needs USDC before the fund pays out a redemption.
- **The lender:** another approved holder with idle USDC that wants a short, secured return.

The first target is Spiko's dollar funds. On Stellar mainnet USTBL has 453 holders and SAFO 1,250, and every holder account can sign with its own key. USTBL shares have moved between holders 198 times ([counts, method and two transfers to open](evidence/holders.md), read 2026-12-28).

Spiko already offers instant withdrawal, but [for euros only](https://docs.spiko.io/documentation/account_management/deposits_withdrawals): up to €500,000 a day to a bank account. Overnight serves the holder who needs dollars, on chain, and wants the position back.

## The problem

An approved share can only sit in an approved wallet. A lending pool that takes shares as collateral needs the issuer to approve its contract. Without that the transfer fails with `Error(Contract, #11): balance is deauthorized`. On testnet, the same deposit [succeeds while the issuer approves the contract](https://stellar.expert/explorer/testnet/tx/30b89a06ca14a964616b6ec0ac3123d2b4dd2ae6f152ae9908d2f09eb7285f01) and [fails once approval is withdrawn](https://stellar.expert/explorer/testnet/tx/37b2cb825bc49c4e49aa6a03215e11c168e15d361cd0aeebb61b8dbe6a7b9339). `node bench/refusal.mjs` repeats it with new accounts.

A repo needs no pool. Title passes to the lender, and a fixed price brings it back.

Repo already exists on Stellar: [Ascend](https://ascend.gl/blog/first-institutional-repo-on-stellar) completed an institutional one, with the collateral in a smart contract opened for that client. In Overnight the shares never enter a contract. They move between two holders the issuer has already approved.

## How it works

1. **The lender posts an offer.** They name a price, a rate and a term, and lock the cash plus a bond.
2. **The seller sells.** Shares go to the lender and USDC goes to the seller, or straight to a supplier, in one transaction.
3. **The seller buys back.** They pay the price plus interest for the time used, and the same number of shares returns.
4. **They can roll instead.** Shares pass from the old lender to a new one, and the seller settles only the difference.

| If this happens | Then |
|---|---|
| The lender cannot return the shares | The seller keeps the cash and takes the lender's bond |
| The seller does not buy back in time | The lender keeps the shares and gets the bond back |
| The seller is frozen by the issuer | It never counts against the lender |
| The lender's USDC account breaks | The buy back still works. Lender proceeds wait in the contract |

There is no price oracle, no liquidation, no admin key, no upgrade path and no fee. The lender's own bid is the price.

### Two ways to return shares

- **Allowance:** for Stellar Asset Contract shares. The lender's approval lets the desk return the shares when the seller pays.
- **Signed delivery:** for tokens without allowances, such as Spiko's. The seller requests the return, and the lender signs the delivery or loses the bond. It is safe only for tokens where a holder cannot change its own right to receive. [contracts/METHODS.md](contracts/METHODS.md) gives the exact conditions.

## Deployed on testnet

| Contract | Address |
|---|---|
| Desk | [CCPP35Q7SJ4LIPMM6SH5V2WMSWZJRLSXAVHUZRPQ2C3Z457DYM22RCQN](https://stellar.expert/explorer/testnet/contract/CCPP35Q7SJ4LIPMM6SH5V2WMSWZJRLSXAVHUZRPQ2C3Z457DYM22RCQN) |
| Test fund (approves visitors and mints test shares) | [CAZVIYO3IQCLYSA2EUS44FRU6NC3XQ544OJH26EL3AY44XW2FFPZPMCN](https://stellar.expert/explorer/testnet/contract/CAZVIYO3IQCLYSA2EUS44FRU6NC3XQ544OJH26EL3AY44XW2FFPZPMCN) |
| Test share | [CCSIILTHTCPDXVSSPNXJWZ2MLUVRMSJYUWBJWZ3ZIVGIZRTDLPQHVSN2](https://stellar.expert/explorer/testnet/contract/CCSIILTHTCPDXVSSPNXJWZ2MLUVRMSJYUWBJWZ3ZIVGIZRTDLPQHVSN2) |
| Spiko faucet (allowlists visitors on our Spiko deployment) | [CAUPMB7MNEWQGFIC57BBSF6VVDIWBK2CJENRYTRH5GDNTBEA3BSGVYEJ](https://stellar.expert/explorer/testnet/contract/CAUPMB7MNEWQGFIC57BBSF6VVDIWBK2CJENRYTRH5GDNTBEA3BSGVYEJ) |
| Spiko token, built from Spiko's source | [CASXLHOU2RCCXETDP4R3GGCK676GL7UG2OT2XR5XPDHRMD74QHUBCTNZ](https://stellar.expert/explorer/testnet/contract/CASXLHOU2RCCXETDP4R3GGCK676GL7UG2OT2XR5XPDHRMD74QHUBCTNZ) |

| What happened | Transaction |
|---|---|
| Sell shares, open a repo | [3f06b237](https://stellar.expert/explorer/testnet/tx/3f06b237d54e2fed4b0b22ae0a9a5ff961331a0eb090b4afd837a7e3a81099da) |
| Buy the same shares back | [504b99e1](https://stellar.expert/explorer/testnet/tx/504b99e1e882a13a5a0715dcc8b043fae5d2f644f4fd81b0532b25f773222f53) |
| Roll from one lender to another | [093a50e5](https://stellar.expert/explorer/testnet/tx/093a50e5958a9f05b2ebf1013e6b2e10f930d12edce8944265978e694c1cb1e7) |
| Lender is frozen, seller takes the bond | [e290c42f](https://stellar.expert/explorer/testnet/tx/e290c42ffc60f7d8f7109b72962c8a936a1a8a446facdee3a8e875e1cd03a4fd) |
| Lender locks the shares elsewhere, seller takes the bond | [d38d3029](https://stellar.expert/explorer/testnet/tx/d38d3029c6b9d68235cde57e49f1fc98687e9011c96fa7dc642c84b3560075d5) |
| Seller never buys back, lender keeps the shares | [b02f6c9f](https://stellar.expert/explorer/testnet/tx/b02f6c9f796524a40360d212da3881b0e6f90b5fbd24f69c827b5f591f86a6f7) |
| Lender never delivers, seller claims the bond | [f4b114f3](https://stellar.expert/explorer/testnet/tx/f4b114f316b018198938742448e4a93e0445751b4995d07b52fd6f8291883449) |
| A tampered buy back fails | [0b1c7fbf](https://stellar.expert/explorer/testnet/tx/0b1c7fbf6c52cf6d27b5f4509b081847b272f8aca6dbad07abb26503956c2bd5) |
| Spiko token: sell | [ef5feb18](https://stellar.expert/explorer/testnet/tx/ef5feb1852338e7bb355ffb8a5696a1384b1cd5760d702a92c30e0fb803d2ac8) |
| Spiko token: lender delivers the shares back | [9e4b6164](https://stellar.expert/explorer/testnet/tx/9e4b6164fc3cd69938b09efc89b76e797009ca046eb2f24ac44bbeec64fcdda2) |

Every transaction is in [deployments/testnet.json](deployments/testnet.json).

## From a clone

You need Rust through rustup, Stellar CLI 30, Node 22 or newer, `jq`, `curl`, `git` and GNU `timeout`.

**Run the whole thing on testnet with fresh accounts:**

```sh
bench/build-spiko.sh && bench/demo.sh
```

It deploys the contracts, plays the scenarios and rewrites `deployments/testnet.json` with your own transactions. Two of them wait for a deadline: a seller who never buys back, and a lender who never delivers. About two hours later, close both with:

```sh
bench/demo.sh finish
```

**Check the recorded deployment, without keys:**

```sh
stellar contract build && bench/build-spiko.sh && node bench/verify.mjs
```

It checks each transaction, compares the deployed code with your local build, and confirms that the desk holds zero shares. It exits 1 on any mismatch.

**Run the tests:**

```sh
bench/build-spiko.sh && cargo test
```

**Run the web app:**

```sh
cd web && npm ci && npm run dev
```

Open **Try it**. It needs no wallet: throwaway testnet accounts play every party. One run uses the Spiko token with signed delivery. The other uses a classic asset and goes through a sale, a buy back, a roll and a lender who fails.

## Where to look in the code

| Path | What is there |
|---|---|
| `contracts/desk` | The repo desk |
| `contracts/test_fund` | Plays the fund issuer on testnet: approves visitors and mints test shares |
| `contracts/spiko_faucet` | Lets a testnet visitor onto the allowlist of our Spiko deployment |
| `contracts/METHODS.md` | Functions, errors, events and token conditions |
| `contracts/MUTATIONS.md` | Guards removed one at a time, and the tests that catch each |
| `threat/FINDINGS.md` | Our internal adversarial review, with the state of each finding today and its tests |
| `web` | The app. Static, with no backend |

## Spiko shares and the test fund

- The desk contract, its transactions and Circle's testnet USDC are real testnet objects.
- `TESTFUND` is a test share that we issue. It has the same three issuer controls as a regulated fund share: approval, freeze and clawback.
- The Spiko token on testnet is **our own deployment** of [Spiko's public source](https://github.com/spiko-tech/stellar-contracts) at commit `60b7110`, unmodified. Its shares have no value. Spiko has not reviewed or endorsed Overnight.
- The standing offers on the desk are ours.
- No Spiko holder has used Overnight, and we have not asked Spiko whether its fund terms allow a repo.
- Overnight runs on testnet. The review in `threat/` is our own work, not a third-party audit.
- A lender who fails keeps the shares and has paid the price plus the bond. The app shows the seller that amount before they sign, so they can compare it with what the shares are worth to them.
