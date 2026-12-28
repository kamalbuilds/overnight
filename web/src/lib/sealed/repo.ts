// Calls for a sealed repo: a repo whose price, interest and bond are carried by the confidential cash token.
import { Address, Operation, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { addr, eventsOf, i128, invoke, invokeTogether, pushSigned, u32, view, type Progress, type Sent, type Signer } from '../chain.ts';
import { UserError } from '../errors.ts';
import {
  auditTransfer,
  type Keys, type Note, type Opening, EMPTY, addressField, decodePoint, encodePoint, fold, fromBytes, keysFor, makeNote, openNote,
  randomField, ready, repoSecret, samePoint, spentBlind, transferValues, withdrawValues,
} from './crypto.ts';
import { proveRegister, proveTransfer, proveWithdraw } from './prove.ts';

export type Sealed = { cash: string; repoWasm: string; auditorId: number; auditorKey: Uint8Array };

export const SEALED_STATUS = [
  'Created', 'Funded', 'Open', 'Returning', 'Repurchased', 'FailedDelivery', 'Defaulted', 'Unwound', 'Cancelled',
] as const;
export type SealedStatus = (typeof SEALED_STATUS)[number];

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

/** One party on the confidential token. `spend` is what its on-chain balance commitment opens to. */
export type Party = { signer: Signer; keys: Keys; spend: Opening };

const bytes = (b: Uint8Array) => nativeToScVal(b);
const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(
    Object.keys(fields)
      .sort()
      .map((k) => new xdr.ScMapEntry({ key: nativeToScVal(k, { type: 'symbol' }), val: fields[k] })),
  );
const byteStruct = (o: Record<string, Uint8Array>) =>
  struct(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, bytes(v)])));
/** The token takes a payload and its proof as the XDR of one struct. */
const envelope = (payload: Record<string, Uint8Array>, proof: Uint8Array) =>
  bytes(struct({ payload: byteStruct(payload), proof: bytes(proof) }).toXdr());
const noteArg = ({ commitment, r_e_point, sigma, v_tilde }: Note) => byteStruct({ commitment, r_e_point, sigma, v_tilde });

type OnChain = {
  spending_public_key: Uint8Array;
  viewing_public_key: Uint8Array;
  spendable_commitment: Uint8Array;
  receiving_commitment: Uint8Array;
};
export const cashAccount = (s: Sealed, who: string) => view<OnChain>(s.cash, 'confidential_balance', [addr(who)]);
export const getSealed = (id: string) => view<SealedRepo>(id, 'repo');

async function registerData(s: Sealed, keys: Keys, who: string) {
  const proof = await proveRegister(keys, addressField(s.cash), addressField(who));
  return envelope({ y: encodePoint(keys.y), pvk: encodePoint(keys.pvk) }, proof);
}

export async function joinCash(s: Sealed, signer: Signer, progress?: Progress): Promise<{ party: Party; sent: Sent }> {
  await ready();
  const keys = keysFor(randomField(), addressField(s.cash));
  const data = await registerData(s, keys, signer.address);
  const sent = await invoke(signer, s.cash, 'register', [addr(signer.address), u32(s.auditorId), data], progress);
  return { party: { signer, keys, spend: EMPTY }, sent };
}

/** The amount of a deposit is public. What happens to it afterwards is not. */
export async function sealCash(s: Sealed, p: Party, amount: bigint, progress?: Progress): Promise<Sent> {
  const who = addr(p.signer.address);
  const sent = await invoke(p.signer, s.cash, 'deposit', [who, who, i128(amount)], progress);
  await mergeIn(s, p, { v: amount, r: 0n });
  return sent;
}

/** Folds what the account received into what it can spend. */
export async function mergeIn(s: Sealed, p: Party, received: Opening, progress?: Progress): Promise<Sent> {
  const sent = await invoke(p.signer, s.cash, 'merge', [addr(p.signer.address)], progress);
  p.spend = fold(p.spend, received);
  return sent;
}

/** The amount and the receiver of a withdrawal are public. */
export async function unsealCash(s: Sealed, p: Party, amount: bigint, progress?: Progress): Promise<Sent> {
  const { rE, next, payload } = withdrawValues(p.keys, p.spend, amount, decodePoint(s.auditorKey), randomField());
  const proof = await proveWithdraw({
    from: p.keys, spend: p.spend, amount, rE, payload, tokenField: addressField(s.cash), auditor: s.auditorKey,
  });
  const who = addr(p.signer.address);
  const sent = await invoke(p.signer, s.cash, 'withdraw', [who, who, i128(amount), envelope(payload, proof)], progress);
  p.spend = next;
  return sent;
}

async function payment(s: Sealed, from: Keys, spend: Opening, toPvk: Uint8Array, amount: bigint, sigma = randomField()) {
  const auditor = decodePoint(s.auditorKey);
  const { rE, next, note, payload } = transferValues(
    from, spend, decodePoint(toPvk), amount, { from: auditor, to: auditor }, sigma,
  );
  const proof = await proveTransfer({
    from, spend, toPvk, amount, rE, payload, tokenField: addressField(s.cash),
    auditors: { from: s.auditorKey, to: s.auditorKey },
  });
  return { data: envelope(payload, proof), next, note };
}

/** The key of the repo's own account, from one party's key and the other's public viewing key. */
export function repoKeys(s: Sealed, mine: Keys, otherPvk: Uint8Array, repo: string): Keys {
  return keysFor(repoSecret(mine.vk, decodePoint(otherPvk), repo), addressField(s.cash));
}

export type Proposal = {
  seller: string;
  shares: string;
  units: bigint;
  open_by: bigint;
  term_secs: bigint;
  grace_secs: bigint;
  delivery_secs: bigint;
};

/** The lender deploys the repo, gives it an account and locks the bond in it. */
export async function proposeSealed(
  s: Sealed, lender: Party, t: Proposal, bond: bigint, step?: (name: string, sent: Sent) => void, progress?: Progress,
): Promise<string> {
  const me = lender.signer.address;
  const u64 = (v: bigint) => nativeToScVal(v, { type: 'u64' });
  const terms = struct({
    lender: addr(me), seller: addr(t.seller), shares: addr(t.shares), units: i128(t.units), cash: addr(s.cash),
    open_by: u64(t.open_by), term_secs: u64(t.term_secs), grace_secs: u64(t.grace_secs), delivery_secs: u64(t.delivery_secs),
  });
  const deployed = await pushSigned(
    lender.signer,
    Operation.createCustomContract({
      address: new Address(me),
      wasmHash: Uint8Array.from(s.repoWasm.match(/../g)!.map((h) => parseInt(h, 16))),
      constructorArgs: [terms],
    }),
    true,
    progress,
  );
  const id = String(deployed.value);
  step?.('create', deployed);
  const seller = await cashAccount(s, t.seller);
  const keys = repoKeys(s, lender.keys, seller.viewing_public_key, id);
  step?.('register', await invoke(lender.signer, id, 'register', [u32(s.auditorId), await registerData(s, keys, id)], progress));
  const paid = await payment(s, lender.keys, lender.spend, encodePoint(keys.pvk), bond);
  step?.('fund', await invoke(lender.signer, id, 'fund', [paid.data], progress));
  lender.spend = paid.next;
  return id;
}

/** The two later payments, agreed at opening. */
export type Later = { repay: Note; refund: Note };

/** The seller fixes the commitment of its own buy back payment, and of the refund it would get. */
export async function sellerTerms(s: Sealed, seller: Party, id: string, buyBack: bigint): Promise<Later> {
  const { terms } = await getSealed(id);
  const lender = await cashAccount(s, terms.lender);
  const repo = repoKeys(s, seller.keys, lender.viewing_public_key, id);
  return {
    repay: makeNote(seller.keys.vk, repo.pvk, buyBack, randomField()),
    refund: makeNote(repo.vk, seller.keys.pvk, buyBack, randomField()),
  };
}

export type Price = { data: xdr.ScVal; note: Note; next: Opening };
/** The lender's payment of the price, proved but not sent. */
export async function preparePrice(s: Sealed, lender: Party, seller: string, price: bigint): Promise<Price> {
  const to = await cashAccount(s, seller);
  return payment(s, lender.keys, lender.spend, to.viewing_public_key, price);
}

/** What the seller must check before signing. Reads the bond from the chain, not from the lender. */
export async function sellerReads(s: Sealed, seller: Party, id: string, price: Note, later: Later) {
  const repo = await getSealed(id);
  const [lender, account] = await Promise.all([cashAccount(s, repo.terms.lender), cashAccount(s, id)]);
  const keys = repoKeys(s, seller.keys, lender.viewing_public_key, id);
  if (!samePoint(encodePoint(keys.y), account.spending_public_key))
    throw new UserError('The account of this repo does not use the key you share with the lender. Do not sign.');
  if (!repo.notes.bond || !samePoint(repo.notes.bond.commitment, account.receiving_commitment))
    throw new UserError('The bond is not in this repo. Do not sign.');
  return {
    price: openNote(seller.keys.vk, price).v,
    bond: openNote(keys.vk, repo.notes.bond).v,
    buyBack: openNote(keys.vk, later.repay).v,
    refund: openNote(seller.keys.vk, later.refund).v,
  };
}

/** What the lender must check before signing: the buy back price the seller has fixed. */
export async function lenderReads(s: Sealed, lender: Party, id: string, later: Later): Promise<bigint> {
  const { terms } = await getSealed(id);
  const seller = await cashAccount(s, terms.seller);
  return openNote(repoKeys(s, lender.keys, seller.viewing_public_key, id).vk, later.repay).v;
}

/** Shares and price change hands in one call that both sign. */
export async function openSealed(seller: Party, lender: Party, id: string, price: Price, later: Later, progress?: Progress) {
  const sent = await invokeTogether(
    seller.signer, lender.signer, id, 'open', [price.data, noteArg(later.repay), noteArg(later.refund)], progress,
  );
  lender.spend = price.next;
  return sent;
}

const need = (note: Note | undefined): Note => {
  if (!note) throw new UserError('This repo is not open yet.');
  return note;
};

export async function requestSealedReturn(s: Sealed, seller: Party, id: string, progress?: Progress): Promise<Sent> {
  const repay = need((await getSealed(id)).notes.repay);
  const account = await cashAccount(s, id);
  const sigma = fromBytes(repay.sigma);
  const amount = await sealedBuyBack(s, seller.keys, id);
  // The same sigma as agreed: only then does the payment carry the agreed commitment.
  const paid = await payment(s, seller.keys, seller.spend, account.viewing_public_key, amount, sigma);
  const sent = await invoke(seller.signer, id, 'request_return', [paid.data], progress);
  seller.spend = paid.next;
  return sent;
}

/** Any payment into the repo other than the agreed one. The contract refuses it. */
export async function underpay(s: Sealed, seller: Party, id: string, amount: bigint): Promise<Sent> {
  const account = await cashAccount(s, id);
  const paid = await payment(s, seller.keys, seller.spend, account.viewing_public_key, amount);
  return invoke(seller.signer, id, 'request_return', [paid.data]);
}

async function shared(s: Sealed, mine: Keys, id: string) {
  const repo = await getSealed(id);
  const sides = await Promise.all([repo.terms.seller, repo.terms.lender].map((who) => cashAccount(s, who)));
  const other = sides.find((a) => !samePoint(a.viewing_public_key, encodePoint(mine.pvk)));
  if (!other) throw new UserError('This repo is not between two accounts.');
  return { repo, keys: repoKeys(s, mine, other.viewing_public_key, id) };
}

export async function sealedBuyBack(s: Sealed, mine: Keys, id: string): Promise<bigint> {
  const { repo, keys } = await shared(s, mine, id);
  return openNote(keys.vk, need(repo.notes.repay)).v;
}

/** What the repo's account holds, rebuilt from the notes in the contract. */
export async function sealedBalance(s: Sealed, mine: Keys, id: string) {
  const { repo, keys } = await shared(s, mine, id);
  const status = SEALED_STATUS[repo.status];
  const bond = openNote(keys.vk, need(repo.notes.bond));
  if (status === 'Cancelled' || status === 'Defaulted') return { keys, spend: bond };
  const all = fold(bond, openNote(keys.vk, need(repo.notes.repay)));
  if (status !== 'Unwound') return { keys, spend: all };
  return { keys, spend: { v: bond.v, r: spentBlind(keys.vk, fromBytes(need(repo.notes.refund).sigma)) } };
}

export const deliverSealed = (lender: Signer, id: string, progress?: Progress) => invoke(lender, id, 'deliver', [], progress);
export const claimSealed = (seller: Signer, id: string, progress?: Progress) => invoke(seller, id, 'claim_failed', [], progress);
export const defaultSealed = (anyone: Signer, id: string, progress?: Progress) =>
  invoke(anyone, id, 'close_default', [], progress);
export const cancelSealed = (lender: Signer, id: string, progress?: Progress) => invoke(lender, id, 'cancel', [], progress);

/** A closed repo pays its whole balance to the one party it belongs to. */
export async function collectSealed(s: Sealed, winner: Party, id: string, progress?: Progress) {
  const { keys, spend } = await sealedBalance(s, winner.keys, id);
  const paid = await payment(s, keys, spend, encodePoint(winner.keys.pvk), spend.v);
  const sent = await invoke(winner.signer, id, 'collect', [paid.data], progress);
  return { sent, received: paid.note.opening };
}

export async function unwindSealed(s: Sealed, either: Party, id: string, progress?: Progress): Promise<Sent> {
  const { repo, keys } = await shared(s, either.keys, id);
  const { spend } = await sealedBalance(s, either.keys, id);
  const seller = await cashAccount(s, repo.terms.seller);
  const sigma = fromBytes(need(repo.notes.refund).sigma);
  const paid = await payment(s, keys, spend, seller.viewing_public_key, openNote(keys.vk, need(repo.notes.repay)).v, sigma);
  return invoke(either.signer, id, 'unwind', [paid.data], progress);
}

/** The amount of one confidential payment, read from its event with the auditor's secret key. */
export async function auditPayment(s: Sealed, secret: bigint, hash: string): Promise<bigint> {
  const event = (await eventsOf(hash)).find((e) => e.contract === s.cash && e.topics[0] === 'transfer');
  if (!event) throw new UserError('This transaction has no confidential payment.');
  return auditTransfer(secret, 'to', event.data as Parameters<typeof auditTransfer>[2]);
}
