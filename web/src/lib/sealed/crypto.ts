// Client side of OpenZeppelin's confidential token: keys, commitments, notes.
// Mirrors packages/confidential/circuits/lib/src/lib.nr at the commit pinned in Cargo.toml.
// Checked against that repository's test vectors in web/test/sealed.test.ts.
import { BarretenbergSync, Fr } from '@aztec/bb.js';
import { Field } from '@noble/curves/abstract/modular';
import { weierstrassPoints } from '@noble/curves/abstract/weierstrass';

/** BN254 scalar field: Grumpkin coordinates and every hidden scalar. */
export const R = 0x30644e72e131a029b85045b68181585d2833e84879b9709143e1f593f0000001n;
/** Grumpkin's group order: blindings add up modulo this. */
export const Q = 0x30644e72e131a029b85045b68181585d97816a916871ca8d3c208c16d87cfd47n;

const G = {
  x: 0x083e7911d835097629f0067531fc15cafd79a89beecb39903f69572c636f4a5an,
  y: 0x1a7f5efaad7f315c25a918f30cc8d7333fccab7ad7c90f14de81bcc528f9935dn,
};
const H = {
  x: 0x054aa86a73cb8a34525e5bbed6e43ba1198e860f5f3950268f71df4591bde402n,
  y: 0x209dcfbf2cfb57f9f6046f44d71ac6faf87254afc7407c04eb621a6287cac126n,
};
const { ProjectivePoint } = weierstrassPoints({
  a: 0n,
  b: R - 17n,
  Fp: Field(R),
  n: Q,
  h: 1n,
  Gx: G.x,
  Gy: G.y,
});
type P = InstanceType<typeof ProjectivePoint>;
const g = ProjectivePoint.BASE;
const h = ProjectivePoint.fromAffine(H);
export { h as H };

export const mod = (a: bigint, m: bigint) => ((a % m) + m) % m;
const times = (p: P, k: bigint) => (mod(k, Q) === 0n ? ProjectivePoint.ZERO : p.multiply(mod(k, Q)));

export const toBytes = (v: bigint, size = 32) => {
  const out = new Uint8Array(size);
  for (let i = size - 1; i >= 0; i--, v >>= 8n) out[i] = Number(v & 255n);
  return out;
};
export const toHex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
export const fromBytes = (b: Uint8Array) => b.reduce((v, x) => (v << 8n) | BigInt(x), 0n);

/** x || y, big endian. The identity is all zeros, as in the contract. */
export function encodePoint(p: P): Uint8Array {
  const out = new Uint8Array(64);
  if (p.equals(ProjectivePoint.ZERO)) return out;
  const { x, y } = p.toAffine();
  out.set(toBytes(x), 0);
  out.set(toBytes(y), 32);
  return out;
}
export function decodePoint(b: Uint8Array): P {
  if (b.length !== 64) throw new Error('A point is 64 bytes');
  if (b.every((x) => x === 0)) return ProjectivePoint.ZERO;
  const p = ProjectivePoint.fromAffine({ x: fromBytes(b.subarray(0, 32)), y: fromBytes(b.subarray(32)) });
  p.assertValidity();
  return p;
}
export const samePoint = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

let bb: BarretenbergSync | undefined;
/** Loads the hash. Call once before anything else here. */
export async function ready(): Promise<void> {
  bb ??= await BarretenbergSync.initSingleton();
}

const TAG = {
  address: 1n,
  viewingKey: 2n,
  spendBlind: 4n,
  transferBlind: 5n,
  transferAmount: 6n,
  balance: 7n,
  auditorSender: 11n,
  auditorRecipient: 12n,
  ecdh: 13n,
  ephemeral: 14n,
  // ours, outside the token's range: the key of a repo account shared by its two parties
  repoKey: 0x6f7665726e69676874n,
} as const;

/** One Poseidon2 permutation over [tag, a, b]. Lane 0 is the hash. */
export function sponge(tag: bigint, a: bigint, b: bigint): bigint[] {
  if (!bb) throw new Error('Call ready() first');
  return bb.poseidon2Permutation([tag, a, b, 3n << 64n].map((v) => new Fr(v))).map((f) => fromBytes(f.toBuffer()));
}
const hash = (tag: bigint, a: bigint, b: bigint) => sponge(tag, a, b)[0];

export const commit = (v: bigint, r: bigint) => times(g, v).add(times(h, r));
export const publicKey = (secret: bigint) => times(h, secret);
export function ecdh(scalar: bigint, point: P): bigint {
  const { x, y } = times(point, scalar).toAffine();
  return hash(TAG.ecdh, x, y);
}

/** An address as one field element: its strkey as two 28 byte little-endian limbs. */
export function addressField(strkey: string): bigint {
  const b = new TextEncoder().encode(strkey);
  if (b.length !== 56) throw new Error('Not a G or C address');
  return hash(TAG.address, fromBytes(b.slice(0, 28).reverse()), fromBytes(b.slice(28).reverse()));
}

export function randomField(): bigint {
  for (;;) {
    const v = fromBytes(crypto.getRandomValues(new Uint8Array(32))) >> 2n;
    if (v > 0n && v < R) return v;
  }
}

/** The keys of one account on one confidential token. */
export type Keys = { sk: bigint; vk: bigint; y: P; pvk: P };
export function keysFor(sk: bigint, tokenField: bigint): Keys {
  const vk = hash(TAG.viewingKey, sk, tokenField);
  return { sk, vk, y: publicKey(sk), pvk: publicKey(vk) };
}

/** Seller and lender each derive the repo account's key from their own viewing key. */
export const repoSecret = (vk: bigint, otherPvk: P, repo: string) =>
  hash(TAG.repoKey, ecdh(vk, otherPvk), addressField(repo));

/** What a balance commitment holds. */
export type Opening = { v: bigint; r: bigint };
export const EMPTY: Opening = { v: 0n, r: 0n };
export const fold = (a: Opening, b: Opening): Opening => ({ v: a.v + b.v, r: mod(a.r + b.r, Q) });
export const opens = (o: Opening, commitment: Uint8Array) => samePoint(encodePoint(commit(o.v, o.r)), commitment);

/** The part of a transfer that its recipient can open. The contract stores it. */
export type Note = { commitment: Uint8Array; r_e_point: Uint8Array; sigma: Uint8Array; v_tilde: Uint8Array };

/** Blinding of the balance an account keeps after it spends under `sigma`. */
export const spentBlind = (vk: bigint, sigma: bigint) => hash(TAG.spendBlind, vk, sigma);

export const ephemeral = (senderVk: bigint, sigma: bigint) => hash(TAG.ephemeral, senderVk, sigma);

/** The note a transfer will carry. It does not depend on the sender's balance, so it can be agreed in advance. */
export function makeNote(senderVk: bigint, toPvk: P, amount: bigint, sigma: bigint): Note & { opening: Opening } {
  const rE = ephemeral(senderVk, sigma);
  const s = ecdh(rE, toPvk);
  const r = hash(TAG.transferBlind, s, sigma);
  return {
    commitment: encodePoint(commit(amount, r)),
    r_e_point: encodePoint(publicKey(rE)),
    sigma: toBytes(sigma),
    v_tilde: toBytes(mod(amount + hash(TAG.transferAmount, s, sigma), R)),
    opening: { v: amount, r },
  };
}

/** What a payment event says to its recipient. The token proved it before it published the event. */
export function received(vk: bigint, e: Omit<Note, 'commitment'>): Opening {
  const sigma = fromBytes(e.sigma);
  const s = ecdh(vk, decodePoint(e.r_e_point));
  return {
    v: mod(fromBytes(e.v_tilde) - hash(TAG.transferAmount, s, sigma), R),
    r: hash(TAG.transferBlind, s, sigma),
  };
}

/** Opens a note with the recipient's viewing key. Throws when the note does not carry what it says. */
export function openNote(vk: bigint, note: Note): Opening {
  const opening = received(vk, note);
  if (!opens(opening, note.commitment)) throw new Error('This note does not open with your key');
  return opening;
}

/** Everything the transfer circuit derives, in the contract's names. */
export function transferValues(
  from: Keys,
  spend: Opening,
  toPvk: P,
  amount: bigint,
  auditors: { from: P; to: P },
  sigma: bigint,
) {
  if (amount < 0n || amount > spend.v) throw new Error('The balance does not cover this amount');
  const rE = ephemeral(from.vk, sigma);
  const note = makeNote(from.vk, toPvk, amount, sigma);
  const next = { v: spend.v - amount, r: spentBlind(from.vk, sigma) };
  const toAuditor = sponge(TAG.auditorRecipient, ecdh(rE, auditors.to), sigma);
  const fromAuditor = sponge(TAG.auditorSender, ecdh(rE, auditors.from), sigma);
  const f = (v: bigint) => toBytes(mod(v, R));
  return {
    rE,
    next,
    note,
    payload: {
      c_spend_new: encodePoint(commit(next.v, next.r)),
      c_transfer: note.commitment,
      r_e_point: note.r_e_point,
      v_tilde: note.v_tilde,
      b_tilde: f(next.v + hash(TAG.balance, from.vk, sigma)),
      sigma: note.sigma,
      v_tilde_aud_r: f(amount + toAuditor[0]),
      r_tilde_aud_r: f(note.opening.r + toAuditor[1]),
      v_tilde_aud_s: f(amount + fromAuditor[0]),
      b_tilde_aud_s: f(next.v + fromAuditor[1]),
      r_tilde_aud_s: f(next.r + fromAuditor[2]),
    },
  };
}
export type TransferPayload = ReturnType<typeof transferValues>['payload'];

export function withdrawValues(from: Keys, spend: Opening, amount: bigint, auditor: P, sigma: bigint) {
  if (amount < 0n || amount > spend.v) throw new Error('The balance does not cover this amount');
  const rE = ephemeral(from.vk, sigma);
  const next = { v: spend.v - amount, r: spentBlind(from.vk, sigma) };
  const mask = sponge(TAG.auditorSender, ecdh(rE, auditor), sigma);
  const f = (v: bigint) => toBytes(mod(v, R));
  return {
    rE,
    next,
    payload: {
      c_spend_new: encodePoint(commit(next.v, next.r)),
      b_tilde: f(next.v + hash(TAG.balance, from.vk, sigma)),
      r_e_point: encodePoint(publicKey(rE)),
      sigma: toBytes(sigma),
      b_tilde_aud_s: f(next.v + mask[1]),
      r_tilde_aud_s: f(next.r + mask[2]),
    },
  };
}
export type WithdrawPayload = ReturnType<typeof withdrawValues>['payload'];

/** What an auditor reads from a transfer event with its secret key. */
export function auditTransfer(
  secret: bigint,
  side: 'from' | 'to',
  e: { r_e_point: Uint8Array; sigma: Uint8Array; v_tilde_aud_r: Uint8Array; v_tilde_aud_s: Uint8Array },
): bigint {
  const tag = side === 'to' ? TAG.auditorRecipient : TAG.auditorSender;
  const mask = sponge(tag, ecdh(secret, decodePoint(e.r_e_point)), fromBytes(e.sigma))[0];
  return mod(fromBytes(side === 'to' ? e.v_tilde_aud_r : e.v_tilde_aud_s) - mask, R);
}
