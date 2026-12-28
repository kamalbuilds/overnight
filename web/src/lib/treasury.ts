// A treasury's own account contract on the desk. The owner can do anything with it. A limited key
// posts offers inside the owner's limits and signs sold shares back, and nothing else.
import { Address, Operation, nativeToScVal } from '@stellar/stellar-sdk';
import { DEPLOYMENT, TREASURY, USDC } from '../config.ts';
import { addr, i128, invoke, invokeFor, pushSigned, u64, view, type Progress, type Signer } from './chain.ts';
import { getRepo, signedOfferArgs, type OfferTerms } from './desk.ts';
import { UserError } from './errors.ts';
import { bondFor, cashFor } from './format.ts';

export type Limits = {
  asset: string;
  /** cash the key may still lock, bonds included */
  cash: bigint;
  max_price: bigint;
  min_rate_bps: number;
  max_bond_bps: number;
  max_term_secs: bigint;
  min_delivery_secs: bigint;
  until: bigint;
};

const code = () => {
  if (!TREASURY || !DEPLOYMENT) throw new UserError('This build has no treasury account to deploy.');
  return { wasm: TREASURY.treasury.wasm_hash, desk: DEPLOYMENT.desk, faucet: DEPLOYMENT.spikoFaucet };
};

/** Deploys a treasury account. Resolves to its address as `value`. */
export const openTreasury = (owner: Signer, progress?: Progress) => {
  const { wasm, desk } = code();
  return pushSigned(
    owner,
    Operation.createCustomContract({
      address: new Address(owner.address),
      wasmHash: Uint8Array.from(wasm.match(/../g)!, (h) => parseInt(h, 16)),
      constructorArgs: [addr(owner.address), addr(desk), addr(USDC.sac)],
    }),
    true,
    progress,
  );
};

export const getLimits = (treasury: string, key: string) => view<Limits | null | undefined>(treasury, 'limits', [addr(key)]);

export function allowKey(owner: Signer, treasury: string, key: string, l: Limits, progress?: Progress) {
  const limits = nativeToScVal(l, {
    type: {
      asset: ['symbol', 'address'], cash: ['symbol', 'i128'], max_price: ['symbol', 'i128'], min_rate_bps: ['symbol', 'u32'],
      max_bond_bps: ['symbol', 'u32'], max_term_secs: ['symbol', 'u64'], min_delivery_secs: ['symbol', 'u64'], until: ['symbol', 'u64'],
    },
  });
  return invoke(owner, treasury, 'allow', [addr(key), limits], progress);
}
export const revokeKey = (owner: Signer, treasury: string, key: string, progress?: Progress) =>
  invoke(owner, treasury, 'revoke', [addr(key)], progress);

/** `signer` is the owner or a limited key. The treasury contract decides whether the key may do it. */
export function postFor(treasury: string, signer: Signer, t: OfferTerms, deliverySecs: number, progress?: Progress) {
  const { desk } = code();
  const cash = cashFor(t.units, t.price);
  const paid = { contract: USDC.sac, fn: 'transfer', args: [addr(treasury), addr(desk), i128(cash + bondFor(cash, t.bond_bps))] };
  return invokeFor(treasury, signer, desk, 'post_signed_offer', signedOfferArgs(treasury, t, deliverySecs), [paid], progress);
}
export async function deliverFor(treasury: string, signer: Signer, id: bigint, progress?: Progress) {
  const repo = await getRepo(id);
  const back = { contract: repo.asset, fn: 'transfer', args: [addr(treasury), addr(repo.seller), i128(repo.units)] };
  return invokeFor(treasury, signer, code().desk, 'deliver', [u64(id)], [back], progress);
}
export const withdrawFor = (treasury: string, signer: Signer, progress?: Progress) =>
  invokeFor(treasury, signer, code().desk, 'withdraw', [addr(treasury)], [], progress);
export const claimFor = (treasury: string, signer: Signer, progress?: Progress) =>
  invokeFor(treasury, signer, code().faucet, 'claim', [addr(treasury)], [], progress);
export const sendFrom = (treasury: string, signer: Signer, token: string, to: string, amount: bigint, progress?: Progress) =>
  invokeFor(treasury, signer, token, 'transfer', [addr(treasury), addr(to), i128(amount)], [], progress);
