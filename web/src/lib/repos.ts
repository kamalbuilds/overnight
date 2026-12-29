// Which offers a repo can roll into, what the roll costs, and which repos are yours. Mirrors roll() in the desk contract.
import { StrKey } from '@stellar/stellar-sdk';
import type { Offer, Repo } from './desk.ts';
import { bondFor, cashFor } from './format.ts';

// the values of desk.ts, which cannot be imported here without the build's deployment files
const OPEN = 0;
const ALLOWANCE = 0;
const RETURNING = 5;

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
