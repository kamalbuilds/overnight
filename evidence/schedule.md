# When Spiko executes a redemption

Read on 2026-12-28 at 13:06 UTC from Spiko's own documentation.

| Fund | Cut-off, Paris time | Execution, Paris time |
|---|---|---|
| USTBL (Spiko T-Bills Dollar) | 11:30 AM on business days | 4 PM to 8 PM |
| SAFO (Spiko Dollar) | 3 PM on business days | 4 PM to 8 PM |

[Orders Lifecycle](https://docs.spiko.io/embedded/distributor_api_recipes/order_lifecycle):

> All Spiko funds have a daily execution schedule, meaning orders are executed on every business day.

> Spiko T-Bills Euro executes between 11:30 AM and 12 PM (Paris time), and all other funds execute between 4 PM and 8 PM (Paris time).

> After cutoff: Orders are deferred to the next business day's execution

[Transfers & Redemptions](https://docs.spiko.io/documentation/tokenization/transfers) sends holders to that page for "the cutoff and NAV rules of each fund". It also says:

> On-chain redemptions follow the daily execution of the fund, like any other redemption.

> Today, the only pair available is Spiko Dollar (SAFO) for USDC, on Ethereum.

The product pages give the same cut-offs: [T-Bills](https://docs.spiko.io/documentation/product_overview/tbills/spiko_MMFs) and [Smart Cash](https://docs.spiko.io/documentation/product_overview/smart_cash/funds).

## What follows

A USTBL order placed on a Friday after 11:30 AM in Paris is executed on Monday between 4 PM and 8 PM, more than 76 hours after the cut-off. For SAFO the cut-off is 3 PM and the wait is at least 73 hours. When Monday is not a business day, the wait is longer. The day the money reaches a bank account is a separate question, and we make no claim about it.

## Holders move shares while the fund is closed

These two USTBL transfers on Stellar mainnet are from Sunday 27 December 2026. Neither side is Spiko's redemption contract.

| Time, UTC | Shares | Transaction |
|---|---|---|
| 18:12:23 | 753,708.69066 | [372e768f](https://stellar.expert/explorer/public/tx/372e768fb7ff4b5bfb5e02ba9de86febda03ad2aab35d9f9090a72aea0b018d2) |
| 18:14:08 | 76,755.32659 | [cf186700](https://stellar.expert/explorer/public/tx/cf186700ffd4a2532c64b9f25aa71ba2cdc82af6fafe4f230415ba35cbb00b99) |

Read with `getTransaction` on `https://mainnet.sorobanrpc.com` on 2026-12-28 at 13:10 UTC. The second transfer is sent by the account that received the first.
