import { nativeToScVal } from '@stellar/stellar-sdk';
import { DEPLOYMENT, LOAD_ERROR, USDC, type Recorded } from '../config.ts';
import { addr, i128, invoke, sourceAuth, u32, u64, view, type Progress, type Signer } from './chain.ts';
import { UserError } from './errors.ts';
import { interest } from './format.ts';

export type Offer = {
  id: bigint;
  lender: string;
  asset: string;
  price: bigint;
  rate_bps: number;
  term_secs: bigint;
  grace_secs: bigint;
  bond_bps: number;
  min_units: bigint;
  units_left: bigint;
  expires_at: bigint;
  cash_left: bigint;
  bond_left: bigint;
  /** 0 allowance, 1 the lender signs the return */
  delivery: number;
  delivery_secs: bigint;
};

export const SIGNED = 1;
export const RETURNING = 5;
export const STATUS = ['Open', 'Repurchased', 'FailedDelivery', 'Defaulted', 'Rolled', 'Returning', 'Unwound'] as const;
/** close_default on a Returning repo opens this long after deliver_by. */
export const UNWIND_AFTER = 604_800;

export type Repo = {
  id: bigint;
  seller: string;
  lender: string;
  asset: string;
  units: bigint;
  cash: bigint;
  rate_bps: number;
  opened_at: bigint;
  matures_at: bigint;
  grace_ends_at: bigint;
  bond: bigint;
  status: number;
  delivery: number;
  delivery_secs: bigint;
  owed: bigint;
  deliver_by: bigint;
};

function ids() {
  if (!DEPLOYMENT) throw new UserError(LOAD_ERROR);
  return DEPLOYMENT;
}

// `at` names another desk contract: the one that rolls part of a repo has the same calls
export const getOffer = (id: bigint, at = ids().desk) => view<Offer>(at, 'offer', [u64(id)]);
export const getRepo = (id: bigint, at = ids().desk) => view<Repo>(at, 'repo', [u64(id)]);
export const getOwed = (id: bigint, at = ids().desk) => view<bigint>(at, 'owed', [u64(id)]);
export const getCredit = (who: string, at = ids().desk) => view<bigint>(at, 'credit', [addr(who)]);
export const isOnboarded = (who: string) => view<boolean>(ids().testFund, 'is_onboarded', [addr(who)]);

async function all<T>(fn: 'offers' | 'repos'): Promise<T[]> {
  const out: T[] = [];
  for (let start = 1; ; start += 50) {
    const page = await view<T[]>(ids().desk, fn, [u64(start), u32(50)]);
    out.push(...page);
    if (page.length < 50) return out;
  }
}
export const allOffers = () => all<Offer>('offers');
export const allRepos = () => all<Repo>('repos');

/** Integers come out of the record as strings or numbers. The u32 fields stay numbers, as the contract returns them. */
const revive = <T>(raw: Record<string, string | number>) =>
  Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [
      k,
      ['rate_bps', 'bond_bps', 'status', 'delivery'].includes(k) || !/^\d+$/.test(String(v)) ? v : BigInt(v),
    ]),
  ) as T;
export const recordedRepo = (home: Recorded) => revive<Repo>(home.repo);
export const recordedOffer = (home: Recorded) => revive<Offer>(home.offer);

export type Asset = { sac: string; code: string; decimals: number };
export type Share = Asset & { issuer: string; grant: bigint };

const assets = new Map<string, Promise<Asset>>();
/** Symbol and decimals as the token itself reports them. */
export function getAsset(sac: string): Promise<Asset> {
  let found = assets.get(sac);
  if (!found) {
    found = Promise.all([view<string>(sac, 'symbol'), view<number>(sac, 'decimals')]).then(([code, decimals]) => ({
      sac,
      code,
      decimals,
    }));
    found.catch(() => assets.delete(sac));
    assets.set(sac, found);
  }
  return found;
}
let sharePromise: Promise<Share> | null = null;

/** The test share is discovered from the test fund, so only two contract ids are configured. */
export function getShare(): Promise<Share> {
  sharePromise ??= (async () => {
    const sac = await view<string>(ids().testFund, 'share');
    const [asset, name, grant] = await Promise.all([
      getAsset(sac),
      view<string>(sac, 'name'),
      view<bigint>(ids().testFund, 'grant'),
    ]);
    return { ...asset, issuer: name.split(':')[1], grant };
  })().catch((e) => {
    sharePromise = null;
    throw e;
  });
  return sharePromise;
}

/** Ceiling to sign for a buy back: owed now plus ten minutes of interest. The unused part comes back. */
export const maxPay = (owed: bigint, repo: Repo) => owed + interest(repo.cash, repo.rate_bps, 600n) + 1n;

export type OfferTerms = {
  asset: string;
  price: bigint;
  rate_bps: number;
  term_secs: number;
  grace_secs: number;
  bond_bps: number;
  min_units: bigint;
  units: bigint;
  life_secs: number;
};

export const signedOfferArgs = (lender: string, t: OfferTerms, deliverySecs: number) => [
  addr(lender),
  addr(t.asset),
  u64(deliverySecs),
  termsStruct(t),
];
export const postSignedOffer = (s: Signer, t: OfferTerms, deliverySecs: number, progress?: Progress, at = ids().desk) =>
  invoke(s, at, 'post_signed_offer', signedOfferArgs(s.address, t, deliverySecs), progress);

function termsStruct(t: OfferTerms) {
  const fields = {
    price: [t.price, 'i128'],
    rate_bps: [t.rate_bps, 'u32'],
    term_secs: [t.term_secs, 'u64'],
    grace_secs: [t.grace_secs, 'u64'],
    bond_bps: [t.bond_bps, 'u32'],
    min_units: [t.min_units, 'i128'],
    units: [t.units, 'i128'],
    expires_at: [Math.floor(Date.now() / 1000) + t.life_secs, 'u64'],
  } as const;
  return nativeToScVal(Object.fromEntries(Object.entries(fields).map(([k, [v]]) => [k, v])), {
    type: Object.fromEntries(Object.entries(fields).map(([k, [, type]]) => [k, ['symbol', type]])),
  });
}

export const requestReturn = (s: Signer, repo: bigint, max: bigint, progress?: Progress, at = ids().desk) =>
  invoke(s, at, 'request_return', [u64(repo), i128(max)], progress);
export const deliver = (s: Signer, repo: bigint, progress?: Progress, at = ids().desk) =>
  invoke(s, at, 'deliver', [u64(repo)], progress);
export const claimFailed = (s: Signer, repo: bigint, progress?: Progress) =>
  invoke(s, ids().desk, 'claim_failed', [u64(repo)], progress);

export const postOffer = (s: Signer, t: OfferTerms, progress?: Progress) =>
  invoke(
    s,
    ids().desk,
    'post_offer',
    [
      addr(s.address),
      addr(t.asset),
      i128(t.price),
      u32(t.rate_bps),
      u64(t.term_secs),
      u64(t.grace_secs),
      u32(t.bond_bps),
      i128(t.min_units),
      i128(t.units),
      u64(Math.floor(Date.now() / 1000) + t.life_secs),
    ],
    progress,
  );

export const cancelOffer = (s: Signer, id: bigint, progress?: Progress) =>
  invoke(s, ids().desk, 'cancel_offer', [u64(id)], progress);

export const sell = (s: Signer, offer: bigint, units: bigint, payTo: string, progress?: Progress, at = ids().desk) =>
  invoke(s, at, 'sell', [addr(s.address), u64(offer), i128(units), addr(payTo)], progress);

/**
 * Always signs the cash transfer too, so the signature still works if the lender
 * repairs a fault between simulation and the ledger.
 */
export function repurchase(s: Signer, repo: bigint, max: bigint, progress?: Progress) {
  const desk = ids().desk;
  const args = [u64(repo), i128(max)];
  const auth = sourceAuth({
    contract: desk,
    fn: 'repurchase',
    args,
    calls: [{ contract: USDC.sac, fn: 'transfer', args: [addr(s.address), addr(desk), i128(max)] }],
  });
  return invoke(s, desk, 'repurchase', args, progress, [auth]);
}

/** What a seller ends with per share if the lender fails: price * (1 + bond). */
export const failedValue = (price: bigint, bondBps: number) => (price * BigInt(10_000 + bondBps)) / 10_000n;

export const roll = (s: Signer, repo: bigint, offer: bigint, max: bigint, progress?: Progress) =>
  invoke(s, ids().desk, 'roll', [u64(repo), u64(offer), i128(max)], progress);

export const closeDefault = (s: Signer, repo: bigint, progress?: Progress) =>
  invoke(s, ids().desk, 'close_default', [u64(repo)], progress);

export const withdraw = (s: Signer, progress?: Progress, at = ids().desk) =>
  invoke(s, at, 'withdraw', [addr(s.address)], progress);

export const faucetAmount = () => view<bigint>(ids().spikoFaucet, 'amount');
export const hasClaimed = (who: string) => view<boolean>(ids().spikoFaucet, 'has_claimed', [addr(who)]);
/** Whether the issuer's permission manager lists this address, read from the chain. */
export const isAllowlisted = async (who: string) => {
  const role = await view<number | null | undefined>(ids().spikoManager, 'has_role', [addr(who), nativeToScVal('WLISTED', { type: 'symbol' })]);
  return role !== null && role !== undefined;
};
export const claim = (s: Signer, progress?: Progress) =>
  invoke(s, ids().spikoFaucet, 'claim', [addr(s.address)], progress);
/** Simulates a claim and returns the faucet's refusal code; null if it would be accepted. Nothing is sent. */
export async function claimRefusal(who: string): Promise<number | null> {
  try {
    await view(ids().spikoFaucet, 'claim', [addr(who)]);
    return null;
  } catch (e) {
    const code = /Error\(Contract, #(30\d)\)/.exec(String(e));
    if (!code) throw e;
    return Number(code[1]);
  }
}

export const testFund = (s: Signer, fn: 'onboard' | 'freeze' | 'unfreeze', progress?: Progress) =>
  invoke(s, ids().testFund, fn, [addr(s.address)], progress);
