// What each party checks before it signs the opening. The other party is not trusted:
// every value it sent is compared with the agreed deal, or derived again and compared.
import { scValToNative, xdr } from '@stellar/stellar-sdk';
import { UserError } from '../errors.ts';
import {
  type Keys, type Note, addressField, decodePoint, encodePoint, fromBytes, keysFor, makeNote, openNote, repoSecret, samePoint,
} from './crypto.ts';

export type Sealed = { cash: string; repoWasm: string; auditorId: number; auditorKey: Uint8Array };

export type SealedTerms = {
  lender: string;
  seller: string;
  shares: string;
  units: bigint;
  cash: string;
  open_by: bigint;
  term_secs: bigint;
  grace_secs: bigint;
  delivery_secs: bigint;
};
export type SealedRepo = {
  terms: SealedTerms;
  status: number;
  notes: { bond?: Note; price?: Note; repay?: Note; refund?: Note };
  matures_at: bigint;
  grace_ends_at: bigint;
  deliver_by: bigint;
};
/** An account on the confidential token, as the chain has it. */
export type CashAccount = {
  spending_public_key: Uint8Array;
  viewing_public_key: Uint8Array;
  spendable_commitment: Uint8Array;
  receiving_commitment: Uint8Array;
  auditor_id: number;
};
/** The whole deal, as the two parties agreed it with each other. */
export type Agreed = Omit<SealedTerms, 'cash'> & { price: bigint; bond: bigint; buyBack: bigint };
/** The two later payments, fixed at opening. */
export type Later = { repay: Note; refund: Note };
/** What the chain says about one repo. */
export type Seen = { wasm: string; repo: SealedRepo; account: CashAccount; seller: CashAccount; lender: CashAccount };

const stop = (what: string): never => {
  throw new UserError(`${what} Do not sign.`);
};

/** The key of the repo's own account, from one party's key and the other's public viewing key. */
export function repoKeys(s: Sealed, mine: Keys, otherPvk: Uint8Array, repo: string): Keys {
  return keysFor(repoSecret(mine.vk, decodePoint(otherPvk), repo), addressField(s.cash));
}

function sameRepo(s: Sealed, seen: Seen, agreed: Agreed) {
  if (seen.wasm !== s.repoWasm) stop('This address does not run the sealed repo contract.');
  const { price: _p, bond: _b, buyBack: _k, ...terms } = agreed;
  for (const [k, want] of Object.entries({ ...terms, cash: s.cash }))
    if (seen.repo.terms[k as keyof SealedTerms] !== want) stop(`The repo has another value for "${k}" than you agreed.`);
  for (const a of [seen.account, seen.seller, seen.lender])
    if (a.auditor_id !== s.auditorId) stop('An account of this repo names another auditor.');
}

/** A note can open and still be one that its payer cannot produce, so it is made again and compared. */
const sameNote = (a: Note, b: Note) =>
  (['commitment', 'r_e_point', 'sigma', 'v_tilde'] as const).every((k) => samePoint(a[k], b[k]));

const carries = (vk: bigint, note: Note | undefined, amount: bigint) => {
  try {
    return !!note && openNote(vk, note).v === amount;
  } catch {
    return false;
  }
};

/** `price` is the payment the seller is about to sign for, not a description of it. */
export function checkForSeller(s: Sealed, id: string, seller: Keys, seen: Seen, agreed: Agreed, price: xdr.ScVal, later: Later) {
  sameRepo(s, seen, agreed);
  const repo = repoKeys(s, seller, seen.lender.viewing_public_key, id);
  if (!samePoint(encodePoint(repo.y), seen.account.spending_public_key))
    stop('The account of this repo does not use the key you share with the lender.');
  const { bond } = seen.repo.notes;
  if (!bond || !samePoint(bond.commitment, seen.account.receiving_commitment) || !carries(repo.vk, bond, agreed.bond))
    stop('The agreed bond is not in this repo.');
  const { payload } = scValToNative(xdr.ScVal.fromXdr(scValToNative(price) as Uint8Array));
  if (!carries(seller.vk, { ...payload, commitment: payload.c_transfer }, agreed.price)) stop('The lender does not pay the agreed price.');
  if (!sameNote(later.repay, makeNote(seller.vk, repo.pvk, agreed.buyBack, fromBytes(later.repay.sigma))))
    stop('You could not make the buy back payment that this repo asks for.');
  if (!sameNote(later.refund, makeNote(repo.vk, seller.pvk, agreed.buyBack, fromBytes(later.refund.sigma))))
    stop('The refund is not the amount you would pay.');
}

export function checkForLender(s: Sealed, id: string, lender: Keys, seen: Seen, agreed: Agreed, later: Later) {
  sameRepo(s, seen, agreed);
  const repo = repoKeys(s, lender, seen.seller.viewing_public_key, id);
  if (!carries(repo.vk, later.repay, agreed.buyBack)) stop('The seller did not fix the agreed buy back price.');
  const refund = makeNote(repo.vk, decodePoint(seen.seller.viewing_public_key), agreed.buyBack, fromBytes(later.refund.sigma));
  if (!sameNote(later.refund, refund)) stop('The refund is not the agreed buy back price.');
}
