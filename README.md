# Overnight

**Sell your fund shares for USDC on Friday. Buy the same shares back on Monday, at a price fixed today.**

Redeem Spiko's dollar funds after the Friday cut-off, and the order is not executed until Monday evening. The desk takes the sale at any hour, and you keep your position.

**Live on testnet: [overnight-repo.vercel.app](https://overnight-repo.vercel.app/)**

**Watch the demo:** https://www.youtube.com/watch?v=LV4F_j26NcM

![The Overnight home page: 100 test shares sold for 99.00 USDC, bought back after 3 days for 99.04125 USDC, with the lender's 2.97 USDC bond](docs/home-1440.png)

Overnight is a repo desk for permissioned fund shares on Stellar. An outright sale gives you cash and ends your position. Overnight brings the position back: the same number of shares returns at a price fixed on day one. If the lender cannot return them, you keep the cash and take the lender's bond.

Repo already exists on Stellar: [Ascend](https://ascend.gl/blog/first-institutional-repo-on-stellar) completed an institutional one, with the collateral in a smart contract opened for that client. Overnight joins three things for a holder who wants the position back: **a buy back price fixed on day one, a lender's bond behind the return, and no contract for the fund issuer to approve.** The shares go straight from one approved holder's wallet to another, and the contract holds only cash. It runs on Spiko's public token code, unmodified.

## You need dollars on Friday afternoon

| | Friday afternoon | Monday |
|---|---|---|
| Redeem with the fund | The order waits | Executed between 4 PM and 8 PM Paris time |
| Sell on the desk | 99.00 USDC in your wallet, in the same transaction | Buy the same 100 shares back for 99.04125 USDC |

Three days of cash cost 0.04125 USDC, 5% a year. These are the terms of our standing three day offer on the desk, for 100 test shares. The [home page](https://overnight-repo.vercel.app/) computes them from the live offer. The lender's bond is 2.97 USDC. The same number of shares comes back, so what they gain over the weekend is yours.

[Spiko's order schedule](https://docs.spiko.io/embedded/distributor_api_recipes/order_lifecycle) sets the cut-off at 11:30 AM Paris time for USTBL and 3 PM for SAFO. Later orders "are deferred to the next business day's execution". Quotes and time read: [evidence/schedule.md](evidence/schedule.md). A repo sold into that offer and finished: [sale](https://stellar.expert/explorer/testnet/tx/9e081dbc3bfdd9d2c98ca2ecf6c8490a822e807273fd728a3f91831b18a89ad3), [return](https://stellar.expert/explorer/testnet/tx/a2f79f1295afe57bce5335527834a7acb7fa7c0e413c36b8c36580ea6ba24664).

![The Try it page after a finished run: nine confirmed steps, 100 shares sold and the same 100 back for a cash cost of 0.0005788 USDC, the desk contract holds 0.00 shares](web/shots/spiko-done-1200.png)

*A finished run of A fund token, start to finish, on testnet, with our own deployment of Spiko's fund token.*

## How to run

```sh
bench/judge.sh
```

One command, from a clone, with Node 22 or newer and nothing else. It creates new testnet accounts, plays five repos and prints every contract ID and transaction hash:

1. A finished one, on Spiko's token: sale, return request, delivery, payment. The shares come back.
2. A failed one, on our test share: the issuer freezes the lender, so the seller keeps the cash and takes the bond.
3. One that ends in parts: the seller buys some shares back and rolls the rest to a second lender, in one transaction.
4. A sealed one, on Spiko's token: the price, buy back price and bond are not published in readable form, and an auditor key reads them.
5. One where the lender is a treasury account. Its limited key posts the offer and delivers, and is refused everything else.

It takes about seven minutes. `bench/judge.sh quick` plays the first two in one. Or open [Try it](https://overnight-repo.vercel.app/try), choose **A fund token, start to finish** and press **Play every step**. It runs all nine steps on Spiko's token in under two minutes, without a wallet, and shows each transaction as testnet confirms it.

## Verify on testnet

| Contract | Address |
|---|---|
| Desk | [CCL3DL6CZQIRYWP5F4NLIU7YWD6U3735JVZSZ24I3ZQCKSPT7FDI7WAJ](https://stellar.expert/explorer/testnet/contract/CCL3DL6CZQIRYWP5F4NLIU7YWD6U3735JVZSZ24I3ZQCKSPT7FDI7WAJ) |
| Desk that rolls part of a repo | [CDBMECHZRPKD2PYU7PMDJBPITYEZ3FXXZV2OC5O77OCFRSJ7CGJVHDWG](https://stellar.expert/explorer/testnet/contract/CDBMECHZRPKD2PYU7PMDJBPITYEZ3FXXZV2OC5O77OCFRSJ7CGJVHDWG) |
| Spiko token, built from Spiko's source | [CBEQ72DWG4UN2XPCNDPOEOJOOGBC2AOZ4NGIZJ5CZ24YNLKQC5R2XEUD](https://stellar.expert/explorer/testnet/contract/CBEQ72DWG4UN2XPCNDPOEOJOOGBC2AOZ4NGIZJ5CZ24YNLKQC5R2XEUD) |
| Spiko faucet (allowlists visitors on our Spiko deployment) | [CBYNPZ3RISL7BXHM4QWEG2H6L4FJAJ3W7EODR5FNISBSWVNSWYOANA2T](https://stellar.expert/explorer/testnet/contract/CBYNPZ3RISL7BXHM4QWEG2H6L4FJAJ3W7EODR5FNISBSWVNSWYOANA2T) |
| One sealed repo, finished | [CAUL3TQ2X2K5KC6RYSLAJKCQIMXXCT4DCZPFN6E35YKXH5L5EJDI3PPS](https://stellar.expert/explorer/testnet/contract/CAUL3TQ2X2K5KC6RYSLAJKCQIMXXCT4DCZPFN6E35YKXH5L5EJDI3PPS) |
| Sealed cash (OpenZeppelin's confidential token over testnet USDC) | [CB6EZIBD3E2ZCBMYJDRLF6ZYX7MX642YZH433RMDMCFMBF7MXZJVEJTK](https://stellar.expert/explorer/testnet/contract/CB6EZIBD3E2ZCBMYJDRLF6ZYX7MX642YZH433RMDMCFMBF7MXZJVEJTK) |
| Proof keys, auditor keys | [CAXXWWCB4FTCULA4YTEF47V4AHSXBQ7VZUGI46KJMDHHGEEPEI4EBLQQ](https://stellar.expert/explorer/testnet/contract/CAXXWWCB4FTCULA4YTEF47V4AHSXBQ7VZUGI46KJMDHHGEEPEI4EBLQQ), [CCRWD7AWGVX4YAZ2DPMXLZ4MOOOPVKTK7WDZAFSEN75S4UXXZV733FNU](https://stellar.expert/explorer/testnet/contract/CCRWD7AWGVX4YAZ2DPMXLZ4MOOOPVKTK7WDZAFSEN75S4UXXZV733FNU) |
| Treasury account with a limited key, after its run | [CBEQZPURGXOMILRRYQXADXO3QQ6MITD2H72UH57OH5ZPGBEBNFDITCH2](https://stellar.expert/explorer/testnet/contract/CBEQZPURGXOMILRRYQXADXO3QQ6MITD2H72UH57OH5ZPGBEBNFDITCH2) |
| Test fund and its share, for the classic asset run | [CDSTTAPRBUEDODTZ2FIBHYENK4ZMLXZL7NIYKYV6KLRP3QW5ZIVT2XE5](https://stellar.expert/explorer/testnet/contract/CDSTTAPRBUEDODTZ2FIBHYENK4ZMLXZL7NIYKYV6KLRP3QW5ZIVT2XE5), [CDDVTE25N7P4VYLPEITNL5EFRH77ETEKRQETEFH7FHUVBH2H4GVIVXIH](https://stellar.expert/explorer/testnet/contract/CDDVTE25N7P4VYLPEITNL5EFRH77ETEKRQETEFH7FHUVBH2H4GVIVXIH) |

| Open these six | Transaction |
|---|---|
| Spiko token: shares go wallet to wallet, USDC goes to the seller | [cab239ea](https://stellar.expert/explorer/testnet/tx/cab239ea4fc72f20630f36b84ba8950f4c56ae964e39ca65f102bbd06d90dcaa) |
| Spiko token: the lender delivers the same shares back | [10208a3c](https://stellar.expert/explorer/testnet/tx/10208a3cef60626fc3c01d367fec1d7b104773d5e3779fcfd46e0432d7892381) |
| Part back, rest rolled: 4 shares return and 6 move to a second lender, for 4.0000579 USDC net | [e496a740](https://stellar.expert/explorer/testnet/tx/e496a740217f6fd3932b1fc43ed57b11accc8567f9e2f88fa88778bf54c529f1) |
| The lender never delivered: the seller claims its payment back and the bond | [fc2310d6](https://stellar.expert/explorer/testnet/tx/fc2310d64ae4978b153d2042e8c8038f0715e3f6d0a51dd801093c2ebae39d4c) |
| A contract the issuer has not approved tries to take shares, and fails | [c0753dfb](https://stellar.expert/explorer/testnet/tx/c0753dfbab0edf42f726b47c52063fc1163c7f7cf9b4c49ae023cbc5d0eb240c) |
| Sealed repo: 10 shares move in public, the price is an encrypted amount. The auditor key of that run reads 9.8000 USDC | [c1afd70b](https://stellar.expert/explorer/testnet/tx/c1afd70b8bcc448c2e5e923921d681fc21ba79e19374af9661ea8933fc74ef86) |

`node bench/verify.mjs` checks every recorded transaction, checks that the code on chain is the wasm in [deployments/wasm](deployments/wasm), compares it with your local build, and confirms that neither desk nor the sealed repo holds a share or is on the allowlist. It needs no keys and exits 1 on any mismatch. Build first: `stellar contract build && bench/build-spiko.sh`.

The deployed wasm is a macOS arm64 build, and CI rebuilds it from source on every push and matches it with the chain: [![wasm](https://github.com/kamalbuilds/overnight/actions/workflows/wasm.yml/badge.svg)](https://github.com/kamalbuilds/overnight/actions/workflows/wasm.yml)

## What the desk adds in this version

- **Cheaper fault checks.** `sell`, `roll` and `roll_part` read the lender's side of the delivery and skip a lookup the call does not need. On testnet a sale costs 1,659,432 CPU instructions (first version 1,703,348) and a roll 2,516,772 (first version 2,627,685). A `delivery_status` call on Spiko's token costs 0.58 million instructions in the test host, down from 1.44 million. `fault_checks_read_less` holds each of the three under a ceiling.
- **Counts for integrators.** `offer_count()` and `repo_count()` return how many offers and repos the desk has, so a client finds the newest id with one read.

## Who needs it

- **The seller:** a holder with its own approved wallet, such as a treasury or an onchain fund, that needs USDC before the fund pays out a redemption.
- **The lender:** another approved holder with idle USDC that wants a short, secured return.

Overnight is for a holder who needs dollars for a few days, wants the position back, and does not want to wait for the issuer to approve a contract.

| Stellar mainnet | USTBL | SAFO | Read |
|---|---|---|---|
| Holders | 453 | 1,250 | 2026-12-28 |
| Holders whose own key can sign | 453 | 1,250 | 2026-12-28 |
| Shares issued | 34,601,663 | 149,774,488 | 2026-12-28 10:12 UTC |
| Transfers between holders, 7 days | 3 | 123 | 2026-12-21 17:29 to 2026-12-28 10:11 UTC |
| Transfers between holders, all time | 198 | | 2026-12-28 |

The Stellar Development Foundation writes that nine in ten SAFO investors hold their shares on Stellar, ["most of them through the Spiko app with no wallet or keys to manage"](https://stellar.org/press/safo-becomes-the-world-s-largest-tokenized-fund-seven-months-after-launch). A key that can sign is therefore not always a key the investor holds. Overnight is for a holder with its own approved wallet, such as a treasury or an onchain fund.

Sources, method and transfers to open: [evidence/holders.md](evidence/holders.md).

Spiko's own instant withdrawal is [for euros only, up to €500,000 a day, to a bank account](https://docs.spiko.io/documentation/account_management/deposits_withdrawals). Its dollar funds execute redemptions once per business day. Holders do move shares outside that schedule: on Sunday 27 December 2026 two USTBL transfers between wallets carried [753,708](https://stellar.expert/explorer/public/tx/372e768fb7ff4b5bfb5e02ba9de86febda03ad2aab35d9f9090a72aea0b018d2) and [76,755](https://stellar.expert/explorer/public/tx/cf186700ffd4a2532c64b9f25aa71ba2cdc82af6fafe4f230415ba35cbb00b99) shares. Overnight serves the holder who needs dollars, on chain, and wants the position back.

## The problem

An approved share can only sit in an approved wallet. A lending pool that takes shares as collateral needs the issuer to approve its contract. Without that the transfer fails with `Error(Contract, #11): balance is deauthorized`. On testnet, the same deposit [succeeds while the issuer approves the contract](https://stellar.expert/explorer/testnet/tx/b5b71858a579f225254c53b5e20ce9a6b29c1f2eba1fd52aa9e36c23148aa746) and [fails once approval is withdrawn](https://stellar.expert/explorer/testnet/tx/c0753dfbab0edf42f726b47c52063fc1163c7f7cf9b4c49ae023cbc5d0eb240c). `node bench/refusal.mjs` repeats it with new accounts.

A repo needs no pool. Title passes to the lender, and a fixed price brings it back.

## How it works

1. **The lender posts an offer.** They name a price, a rate and a term, and lock the cash plus a bond.
2. **The seller sells.** Shares go to the lender and USDC goes to the seller, or straight to a supplier, in one transaction.
3. **The seller buys back.** They pay the price plus interest for the time used, and the same number of shares returns.
4. **They can roll instead.** Shares pass from the old lender to a new one, and the seller settles only the difference. They can also buy part back and roll the rest.

| If this happens | Then |
|---|---|
| The lender cannot return the shares | The seller keeps the cash and takes the lender's bond |
| The seller does not buy back in time | The lender keeps the shares and gets the bond back |
| The seller is frozen by the issuer | It never counts against the lender |
| The lender's USDC account breaks | The buy back still works. Lender proceeds wait in the contract |

### If the lender fails

It happened in [fc2310d6](https://stellar.expert/explorer/testnet/tx/fc2310d64ae4978b153d2042e8c8038f0715e3f6d0a51dd801093c2ebae39d4c). The seller had sold 10 shares for 10.00 USDC and paid 10.0000579 USDC to get them back. The lender missed the deadline. The seller's claim returned that payment and moved the lender's 0.20 USDC bond to the seller. The seller ended with 10.20 USDC instead of the shares, and the lender ended with the shares.

So the bond covers the seller only while the shares are worth less than the price plus the bond. The app shows that amount per share before the seller signs.

### More rules

There is no price oracle, no liquidation, no admin key, no upgrade path and no fee. The lender's own bid is the price.

With allowance delivery, a lender who cancels an offer cancels first and then lowers the approval to the units of its open repos. `cancel_offer` returns the unsold cash and bond and leaves the approval as the lender set it, and the desk spends it only for the units of an open repo. While the offer is open a sale can land at any moment and needs its own units approved, so the approval comes down once the cancel has closed the offer. `cancelling_first_then_lowering_the_approval_keeps_every_repo_whole` holds that order.

With signed delivery, a seller who has not claimed within 7 days of the lender's deadline can lose the bond: either party may then unwind the repo.

### Two ways to return shares

- **Allowance:** for Stellar Asset Contract shares. The lender's approval lets the desk return the shares when the seller pays.
- **Signed delivery:** for tokens without allowances, such as Spiko's. The seller requests the return, and the lender signs the delivery or loses the bond. It is safe only for tokens where a holder cannot change its own right to receive. [contracts/METHODS.md](contracts/METHODS.md) gives the exact conditions.

## Buy back part, roll the rest

On Monday you may have cash for part of the shares and need the rest of the money for longer. One transaction does both, on Spiko's token and on classic assets. From [e496a740](https://stellar.expert/explorer/testnet/tx/e496a740217f6fd3932b1fc43ed57b11accc8567f9e2f88fa88778bf54c529f1), on Spiko's token:

| Before | In one transaction | After |
|---|---|---|
| 10 shares with lender A at 5% | 4 shares return to the seller, 6 go from lender A to lender B | 6 shares with lender B at 4%, for a longer term |
| Lender A is owed 10.0000579 USDC | Lender B's offer pays 6.00, the seller pays the net 4.0000579 | Lender A can collect the debt in full and its bond |

The new offer can have another rate, term and price, and can come from the same lender. The old lender is always paid for the whole repo, so there is no pro rata split to round. Shares returned plus shares rolled equal shares sold. A property test plays random repos twice, once with this call and once by buying everything back and selling the rest, and requires every balance to match.

On Spiko's token the old lender signs the same call, because only a holder can move its shares. It runs on its own desk contract, next to the main desk. Neither has an upgrade path. Pick **Repay part, move the rest** on the [Try it page](https://overnight-repo.vercel.app/try/roll).

## Sealed repo: keep the price off the public record

A public repo shows everyone what a fund desk paid for cash. In a sealed repo the price, the buy back price and the bond move on [OpenZeppelin's confidential token](https://github.com/OpenZeppelin/stellar-contracts/tree/bb10b0a51dd331e6cacb6adf7bf87b706e413a12/packages/confidential).

| Reader | What they read in [c1afd70b](https://stellar.expert/explorer/testnet/tx/c1afd70b8bcc448c2e5e923921d681fc21ba79e19374af9661ea8933fc74ef86) |
|---|---|
| The issuer, or anyone without a key | 10 shares moved from one approved holder to another, and an encrypted amount |
| The auditor both parties named | The payment: 9.8000 USDC |
| The seller and the lender, each with its own key | The price, the buy back price and the bond |

The contract enforces amounts it cannot read. Both parties agree the buy back at opening as a commitment. The contract accepts only a payment that carries the same commitment: one unit less fails with `WrongAmount`. Every final state gives the whole balance to one party, so paying out needs no amount either. When a lender missed the delivery deadline, the seller [claimed](https://stellar.expert/explorer/testnet/tx/75664d33354d916762ad9cffb8b1a552119f20a479514b644e2de96443f3fa9f) and [collected](https://stellar.expert/explorer/testnet/tx/e2cf5b074bae8d92b41ee0258c77790b59935f866d3775003681eb822452325f) its 9.81 USDC payment and the 0.50 USDC bond, still as one sealed amount. When a seller did not buy back, [anyone could close the repo](https://stellar.expert/explorer/testnet/tx/9f3fadccd1c8323d51af303bfa225d1b1600573d6c1c0ce8eb52f1cd32221257) and the lender kept the shares. There is one contract per repo, and only that contract can move its balance. [contracts/METHODS.md](contracts/METHODS.md#sealed_repo-one-contract-per-repo) has the rules and what each party checks before it signs.

What this gives, exactly: the amounts are not published in readable form, and both parties and the auditor can read them. Accounts, dates, share counts, and USDC moved into or out of a sealed balance are public. [OpenZeppelin states](https://github.com/OpenZeppelin/stellar-contracts/blob/bb10b0a51dd331e6cacb6adf7bf87b706e413a12/packages/confidential/README.md) that its proofs carry no full zero-knowledge guarantee, so do not rely on a sealed repo for secrecy against analysis.

## Treasury account: a key that can only post offers

A treasury should not hand its full key to whoever posts offers all day. In Overnight the lender can be an account contract with one owner key and limited keys. The owner signs the limits once, for example: seven days, 15 USDC in total, only this share, at most 1.00 USDC a share, at least 4% a year.

| The limited key | Result on testnet |
|---|---|
| Posts an offer inside its limits | [1d2774ec](https://stellar.expert/explorer/testnet/tx/1d2774ec69ca85ef2956590ae3490fd6ed50bb002a9db68f011b6fe26c529b51) |
| Delivers the shares after the seller paid | [5ef5f3d0](https://stellar.expert/explorer/testnet/tx/5ef5f3d0d17818561b3a8a5401dbee07710cbcb468550fc047f0884b8cf43c3a) |
| Offers 1% above the price limit | refused, `OutsideLimits` |
| Locks more cash than its total | refused, `OverLimit` |
| Sends cash or shares anywhere else | refused, `NotAllowed` |

It uses delegated signing for account contracts ([CAP-71](https://github.com/stellar/stellar-protocol/blob/master/core/cap-0071.md)). The desk contract did not change. The issuer allowlists the treasury account, as it would any holder, and never the desk or the key. [contracts/METHODS.md](contracts/METHODS.md#treasury-an-account-contract-for-a-lender) says what a stolen key can cost and how to set the limits.

## First version

The first deployment stays on testnet exactly as it was, with its own history of repos and offers. Its contracts:

| Contract | Address |
|---|---|
| Desk | [CCPP35Q7SJ4LIPMM6SH5V2WMSWZJRLSXAVHUZRPQ2C3Z457DYM22RCQN](https://stellar.expert/explorer/testnet/contract/CCPP35Q7SJ4LIPMM6SH5V2WMSWZJRLSXAVHUZRPQ2C3Z457DYM22RCQN) |
| Desk that rolls part of a repo | [CCTJKLNFOCP3FCDGVIR7HJPJGJ6YR2GK73Q5OWB7W242V3OK2I3ZK3WL](https://stellar.expert/explorer/testnet/contract/CCTJKLNFOCP3FCDGVIR7HJPJGJ6YR2GK73Q5OWB7W242V3OK2I3ZK3WL) |
| Spiko token | [CASXLHOU2RCCXETDP4R3GGCK676GL7UG2OT2XR5XPDHRMD74QHUBCTNZ](https://stellar.expert/explorer/testnet/contract/CASXLHOU2RCCXETDP4R3GGCK676GL7UG2OT2XR5XPDHRMD74QHUBCTNZ) |
| Spiko faucet | [CAUPMB7MNEWQGFIC57BBSF6VVDIWBK2CJENRYTRH5GDNTBEA3BSGVYEJ](https://stellar.expert/explorer/testnet/contract/CAUPMB7MNEWQGFIC57BBSF6VVDIWBK2CJENRYTRH5GDNTBEA3BSGVYEJ) |
| Sealed repo, sealed cash | [CARK26SO5IR6IRKFUAGGFYVI5RGJUGIX6IX5MXRT5JERQ2EU3IF4QWGM](https://stellar.expert/explorer/testnet/contract/CARK26SO5IR6IRKFUAGGFYVI5RGJUGIX6IX5MXRT5JERQ2EU3IF4QWGM), [CDH3QBTKMBR6YEIMTD55BLAZ6E3HHWFLTD72BBK7CDVU7P4YO2EAGJQN](https://stellar.expert/explorer/testnet/contract/CDH3QBTKMBR6YEIMTD55BLAZ6E3HHWFLTD72BBK7CDVU7P4YO2EAGJQN) |
| Proof keys, auditor keys | [CD5RKOELTJQH5V6RDQ2OAZ5OPJTWMVEAX4L3UH2732TQXPI7RKNOII3C](https://stellar.expert/explorer/testnet/contract/CD5RKOELTJQH5V6RDQ2OAZ5OPJTWMVEAX4L3UH2732TQXPI7RKNOII3C), [CAHALHBPYJJDCOHC5D2DUJDPCBT75SQHAW5VBZY56WCR36AVQHDWQOAK](https://stellar.expert/explorer/testnet/contract/CAHALHBPYJJDCOHC5D2DUJDPCBT75SQHAW5VBZY56WCR36AVQHDWQOAK) |
| Treasury account | [CCETQIGAOAMSNYDKDXZ47NVZWTKDTQPXLJTDRJOXW4GUAUPFUPBPABQ5](https://stellar.expert/explorer/testnet/contract/CCETQIGAOAMSNYDKDXZ47NVZWTKDTQPXLJTDRJOXW4GUAUPFUPBPABQ5) |
| Test fund and its share | [CAZVIYO3IQCLYSA2EUS44FRU6NC3XQ544OJH26EL3AY44XW2FFPZPMCN](https://stellar.expert/explorer/testnet/contract/CAZVIYO3IQCLYSA2EUS44FRU6NC3XQ544OJH26EL3AY44XW2FFPZPMCN), [CCSIILTHTCPDXVSSPNXJWZ2MLUVRMSJYUWBJWZ3ZIVGIZRTDLPQHVSN2](https://stellar.expert/explorer/testnet/contract/CCSIILTHTCPDXVSSPNXJWZ2MLUVRMSJYUWBJWZ3ZIVGIZRTDLPQHVSN2) |

Transactions below belong to those contracts. The records of that deployment are in [deployments/first-version](deployments/first-version).

| First version | Transaction |
|---|---|
| A repo sold into a standing offer and finished: sale (desk) | [cc4711e5](https://stellar.expert/explorer/testnet/tx/cc4711e541fb5ec2a70f6de1e558c378cd4fb9ab203a0b2907b4b8a237829181) |
| The same repo: the lender delivers the shares back (desk) | [e7b0d6ab](https://stellar.expert/explorer/testnet/tx/e7b0d6ab9e45d19aefba975b170d29692b55bafd8757dada90a86006b965bddb) |
| Spiko token: shares go wallet to wallet, USDC goes to the seller (desk) | [ef5feb18](https://stellar.expert/explorer/testnet/tx/ef5feb1852338e7bb355ffb8a5696a1384b1cd5760d702a92c30e0fb803d2ac8) |
| Spiko token: the lender delivers the same shares back (desk) | [9e4b6164](https://stellar.expert/explorer/testnet/tx/9e4b6164fc3cd69938b09efc89b76e797009ca046eb2f24ac44bbeec64fcdda2) |
| Part back, rest rolled, for 4.0000579 USDC net (roll desk) | [e0360b62](https://stellar.expert/explorer/testnet/tx/e0360b62cbad3cefbf711466c6f2b6981e2c7e6aa8e17f13f38ffeda9216ba2a) |
| The lender never delivered: the seller claims its payment and the bond (desk) | [f4b114f3](https://stellar.expert/explorer/testnet/tx/f4b114f316b018198938742448e4a93e0445751b4995d07b52fd6f8291883449) |
| A seller who never buys back: anyone closes the repo (desk) | [b02f6c9f](https://stellar.expert/explorer/testnet/tx/b02f6c9f796524a40360d212da3881b0e6f90b5fbd24f69c827b5f591f86a6f7) |
| A frozen lender: the bond goes to the seller (desk) | [e290c42f](https://stellar.expert/explorer/testnet/tx/e290c42ffc60f7d8f7109b72962c8a936a1a8a446facdee3a8e875e1cd03a4fd) |
| A tampered buy back that fails (desk) | [0b1c7fbf](https://stellar.expert/explorer/testnet/tx/0b1c7fbf6c52cf6d27b5f4509b081847b272f8aca6dbad07abb26503956c2bd5) |
| A roll from one lender to another (desk) | [093a50e5](https://stellar.expert/explorer/testnet/tx/093a50e5958a9f05b2ebf1013e6b2e10f930d12edce8944265978e694c1cb1e7) |
| A deposit into a contract the issuer has not approved, refused (desk) | [37b2cb82](https://stellar.expert/explorer/testnet/tx/37b2cb825bc49c4e49aa6a03215e11c168e15d361cd0aeebb61b8dbe6a7b9339) |
| The same deposit while the issuer approved the contract (desk) | [30b89a06](https://stellar.expert/explorer/testnet/tx/30b89a06ca14a964616b6ec0ac3123d2b4dd2ae6f152ae9908d2f09eb7285f01) |
| Sealed repo: shares move in public, the price is an encrypted amount (sealed repo of that run) | [c677586b](https://stellar.expert/explorer/testnet/tx/c677586bbda8bf50094f47009bd2dd2b2974a5ae35880a20e8796317490a0ab0) |
| Sealed repo: the seller claims after a missed delivery (sealed repo of that run) | [306e2103](https://stellar.expert/explorer/testnet/tx/306e210387a721e80e3e774f335ed9e41c677d6f3536806399e89f51765a6f51) |
| Sealed repo: the seller collects payment and bond (sealed repo of that run) | [ced8779f](https://stellar.expert/explorer/testnet/tx/ced8779fab7fcafbe1eaa18f44642992a0c3552907e296b5bac12524e5cfacc5) |
| Sealed repo: anyone closes a default, the lender keeps the shares (sealed repo of that run) | [c2065d82](https://stellar.expert/explorer/testnet/tx/c2065d822f5575652fc74975140c327ff8ead4dd7992479345cd96096267b3f4) |
| Treasury key posts an offer inside its limits (treasury) | [41919eae](https://stellar.expert/explorer/testnet/tx/41919eae5df90d206a921df2d299e754e23e06d6c5299499778df3a13ef9f6e1) |
| Treasury key delivers the shares (treasury) | [08dbcbdd](https://stellar.expert/explorer/testnet/tx/08dbcbdd0b8df2f2df02125be8c29f382dc27a98e8f6c6441c9111750f066a0a) |

## Work on it

The tests catch 67 of 67 guard removals. `bench/mutate.sh` takes one check out of a contract at a time and requires a test to fail. [contracts/MUTATIONS.md](contracts/MUTATIONS.md) records each one with the tests that caught it.

The contracts need Rust through rustup, Stellar CLI 30, Node 22 or newer, `jq`, `curl`, `git` and GNU `timeout`.

| To | Run |
|---|---|
| Run the contract tests | `bench/build-spiko.sh && cargo test` |
| Remove each guard and see a test fail | `bench/mutate.sh` |
| Run the app on your machine | `cd web && npm ci && npm run dev` |
| Deploy your own desk and play every scenario | `bench/build-spiko.sh && bench/demo.sh` |
| Close the two repos of that run that wait for a deadline, about two hours later | `bench/demo.sh finish` |

`bench/demo.sh` rewrites `deployments/testnet.json` with your own transactions. Our record there also holds a roll from one lender to another ([4669588b](https://stellar.expert/explorer/testnet/tx/4669588b2934cbf8959020dc5582ec18d171cf718e6462486bfeb6e2be9bd7a7)), a seller who never buys back ([a9bf46c8](https://stellar.expert/explorer/testnet/tx/a9bf46c8f45d5b34bc42bf70bfa37ed483266429910e95b2a4d5bed0a2e5a174)), a frozen lender ([584c3d41](https://stellar.expert/explorer/testnet/tx/584c3d4134ec345b529374de510087473f0521f364d9afea406c58880acd9e4a)) and a tampered buy back that fails ([069dfce1](https://stellar.expert/explorer/testnet/tx/069dfce10c6d034f68455ae870ddbc9adab729d74878e98b16ab8f3120825a6f)). The sealed repo and the treasury account have their own records in `deployments/`.

## Where to look in the code

| Path | What is there |
|---|---|
| `contracts/desk` | The repo desk |
| `contracts/desk/src/part.rs` | Buy back part and roll the rest. `contracts/desk_roll` builds the desk with it |
| `contracts/sealed_repo` | One repo with sealed cash, one contract each |
| `contracts/sealed_cash`, `contracts/proof_keys`, `contracts/auditor_keys` | OpenZeppelin's confidential token over USDC, its verification keys, and the auditor list |
| `contracts/treasury` | An account contract for a lender, with limited keys |
| `web/src/lib/sealed` | Keys, proofs, and the checks each party makes before it signs |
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
