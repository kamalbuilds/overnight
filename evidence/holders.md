# Who holds Spiko's funds on Stellar mainnet

Read on 2026-12-28 from mainnet. Contract addresses are from [Spiko's documentation](https://docs.spiko.io/documentation/tokenization/addresses).

| | USTBL | SAFO | EUTBL |
|---|---|---|---|
| Contract | `CARUUX2FZNPH6DGJOEUFSIUQWYHNL5AVDV7PMVSHWL7OBYIBFC76F4TO` | `CDGSC6BA4TCAOVSFQCUEHDMOIIHYYVNYBT6YEARS4MX3ITAHUINVGQHX` | `CBGV2QFQBBGEQRUKUMCPO3SZOHDDYO6SCP5CH6TW7EALKVHCXTMWDDOF` |
| Contract events replayed | 4,326 | 7,613 | 221,641 |
| Sum of balances, equal to `total_supply()` | 34,601,663.72616 | 149,774,488.66447 | 216,789,557.50586 |
| Holders, all G accounts | 453 | 1,250 | 1,751 |
| Holders whose own key can sign | 453 | 1,250 | 1,751 |

Read again on 2026-12-28 at 10:12 UTC with `total_supply()` through `https://mainnet.sorobanrpc.com`: all three supplies were the same to the last digit.

## Who holds the key

A signer list shows which key can sign, not who stores that key. The Stellar Development Foundation writes that nine in ten SAFO investors hold their shares on Stellar, ["most of them through the Spiko app with no wallet or keys to manage"](https://stellar.org/press/safo-becomes-the-world-s-largest-tokenized-fund-seven-months-after-launch). So "own key can sign" above does not mean that the investor holds that key. Overnight is for a holder with its own approved wallet, such as a treasury or an onchain fund.

## Transfers in the last seven days

Every event of each contract from 2026-12-21 17:29 to 2026-12-28 10:11 UTC, read with `getEvents` on `https://mainnet.sorobanrpc.com`. This needs no key. The RPC keeps seven days, so a later read covers later days.

| | USTBL | SAFO | EUTBL |
|---|---|---|---|
| Transfers | 18 | 166 | 468 |
| Of these, between holders | 3 | 123 | 260 |
| Pairs of accounts in those | 3 | 44 | 175 |

"Between holders" means that neither side is Spiko's redemption contract.

## Contracts on the allowlist

Read on 2026-12-28 at 10:12 UTC with `has_role(address, "WLISTED")` on the permission manager. Of every contract address in the events of those seven days, one holds the role: Spiko's redemption contract `CAVZK26ERVGKGXLQGEOKPAQGIZS2YKN4BSXOYDMUY365EV66ZNSFEDBS`. No pool, vault or desk appeared.

## How to count again

1. Fetch every event of the contract from `https://api.stellar.expert/explorer/public/contract/<CONTRACT>/events`, following the paging cursor. This API needs a paid key.
2. Replay mints, burns and transfers into balances. Compare the sum with `total_supply()` on the contract. A gap means that events are missing.
3. For each holder, read `https://horizon.stellar.org/accounts/<ACCOUNT>` and compare the weight of the account's own key with its thresholds.
4. For USTBL we also called `has_role(holder, "WLISTED")` on the permission manager `CBGHLRSX5D5YMBPNK4ZGMUTJUHFIT7YGXGJURM5LFNZ7B6WNSXLGS26M`. It returned a role for 453 of 453.

## Transfers between USTBL holders

There were 198 transfers where neither side is the redemption contract `CAVZK26ERVGKGXLQGEOKPAQGIZS2YKN4BSXOYDMUY365EV66ZNSFEDBS`, over 79 pairs of accounts. The top four senders made 174 of them. The latest two can be opened: [753,708.69 USTBL](https://stellar.expert/explorer/public/op/284415882553057281) and [76,755.33 USTBL](https://stellar.expert/explorer/public/op/284415972747223041), both on 2026-12-27.