// Which offers a repo can roll into, what the roll costs, and which repos are yours. Mirrors roll() in the desk contract.
import { StrKey } from '@stellar/stellar-sdk';
import type { Offer, Repo } from './desk.ts';
import { bondFor, cashFor } from './format.ts';

// the values of desk.ts, which cannot be imported here without the build's deployment files
const OPEN = 0;
const ALLOWANCE = 0;
const RETURNING = 5;
const FAILED_DELIVERY = 2;
const DEFAULTED = 3;
const UNWOUND = 6;
const SIGNED = 1;
const CLAIM_SECS = 604_800;

/** The open offers the seller of this repo can roll the whole of it into, lowest rate first. Signed repos cannot roll. */
export function rollTargets(repo: Repo, offers: Offer[], me: string, now: number): Offer[] {
  if (repo.status !== OPEN || repo.delivery !== ALLOWANCE || repo.seller !== me || Number(repo.grace_ends_at) <= now) return [];
  return offers
    .filter(
      (o) =>
        o.delivery === ALLOWANCE &&
        o.asset === repo.asset &&
        o.lender !== repo.lender &&
        o.lender !== repo.seller &&
        Number(o.expires_at) > now &&
        o.units_left >= repo.units &&
        (repo.units >= o.min_units || repo.units === o.units_left) &&
        bondFor(cashFor(repo.units, o.price), o.bond_bps) > 0n,
    )
    .sort((a, b) => a.rate_bps - b.rate_bps || (a.price < b.price ? 1 : a.price > b.price ? -1 : 0));
}

/**
 * The old lender is owed `owed` and the new offer pays `cash`. `net` is what the seller pays, or receives when negative.
 * `max` is what the seller signs: the buy back ceiling less the new cash.
 */
export const rollPayment = (owed: bigint, ceiling: bigint, cash: bigint) => ({
  net: owed - cash,
  max: ceiling > cash ? ceiling - cash : 0n,
});

/** The cash a seller can still take: an expired offer holds its cash until the lender cancels, but nobody can sell into it. */
export const cashOnOffer = (offers: Offer[], now: number) =>
  offers.reduce((sum, o) => (Number(o.expires_at) > now ? sum + o.cash_left : sum), 0n);

/** When something next has to happen on a repo; nothing more on a closed one. */
function deadline(r: Repo, now: number): number {
  if (r.status === RETURNING) return Number(r.deliver_by);
  if (r.status !== OPEN) return Infinity;
  return Number(r.matures_at) > now ? Number(r.matures_at) : Number(r.grace_ends_at);
}

/** Whose repos the list is cut down to: the connected wallet when asked, or without one a whole pasted address. */
export function listedFor(wallet: string | undefined, onlyMine: boolean, pasted: string): string | null {
  if (wallet) return onlyMine ? wallet : null;
  const a = pasted.trim();
  return StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a) ? a : null;
}

/** The repos that name this address as seller or lender, soonest deadline first, then the closed ones as given. */
export const reposOf = (repos: Repo[], who: string, now: number) =>
  repos
    .filter((r) => r.seller === who || r.lender === who)
    .sort((a, b) => {
      const x = deadline(a, now);
      const y = deadline(b, now);
      return x === y ? 0 : x < y ? -1 : 1;
    });

/** What a repo past a deadline means and who can act, as repurchase, claim_failed and close_default allow. '' otherwise. */
export function nextStep(r: Repo, now: number): string {
  if (r.status === FAILED_DELIVERY)
    return 'The lender could not or did not return the shares. The seller kept the cash and got the bond. Closed: a bond that could not be sent waits under Withdraw.';
  if (r.status === DEFAULTED)
    return 'Not bought back before grace ended. The lender kept the shares and was credited the bond back. Closed: the lender takes it with Withdraw.';
  if (r.status === UNWOUND)
    return 'Nobody settled it after the delivery deadline. The lender kept the shares. The seller was credited the payment and the lender the bond: each takes theirs with Withdraw.';
  if (r.status === RETURNING) {
    const late = now - Number(r.deliver_by);
    if (late <= 0) return '';
    const claim = 'The lender missed the delivery deadline. The seller can claim the payment back plus the bond. The lender can still deliver until the repo is settled.';
    return late <= CLAIM_SECS
      ? claim
      : `${claim} Anyone can now unwind it: the payment goes to the seller, the bond to the lender, who keeps the shares.`;
  }
  if (r.status !== OPEN || now <= Number(r.matures_at)) return '';
  if (now <= Number(r.grace_ends_at))
    return `Past maturity, in grace. The seller can still ${r.delivery === SIGNED ? 'request the return' : 'buy back'} until grace ends, and interest keeps running.`;
  return 'Grace is over, so the seller can no longer buy back. Anyone with a connected wallet can close it as defaulted: the lender keeps the shares and gets the bond back, the seller keeps the cash.';
}
