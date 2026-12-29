import { Asset, Operation } from '@stellar/stellar-sdk';
import { plain } from './format.ts';

/** The most XLM one test USDC may cost, against about 0.63 on the testnet DEX. It stands in for a quote, so funding needs no pathfinder. */
export const MAX_XLM = 2;

export const buyOp = (address: string, asset: Asset, amount: string) =>
  Operation.pathPaymentStrictReceive({
    sendAsset: Asset.native(),
    sendMax: (Number(amount) * MAX_XLM).toFixed(7),
    destination: address,
    destAsset: asset,
    destAmount: amount,
    path: [],
  });

/** What a wallet lacks, as operations for one signature: the trustlines it has not got, and the test USDC it is short of. */
export function walletOps(address: string, usdc: Asset, share: Asset, have: { usdc: bigint | null; share: bigint | null }, target: bigint) {
  const short = target - (have.usdc ?? 0n);
  return [
    ...(have.usdc === null ? [Operation.changeTrust({ asset: usdc })] : []),
    ...(short > 0n ? [buyOp(address, usdc, plain(short))] : []),
    ...(have.share === null ? [Operation.changeTrust({ asset: share })] : []),
  ];
}
