// Buy back part of a repo and roll the rest, in one transaction, on a token without allowance.
import { ROLL, USDC } from '../config.ts';
import { addr, i128, invokeTogether, u64, type Progress, type Signer } from './chain.ts';
import { getOffer, getOwed, getRepo, maxPay } from './desk.ts';
import { UserError } from './errors.ts';
import { cashFor } from './format.ts';

export const rollDesk = () => {
  if (!ROLL) throw new UserError('This build has no desk that can roll part of a repo.');
  return ROLL.desk.id;
};

/** What the roll settles: the old lender is owed the whole repo, the new offer pays for the shares that stay out. */
export async function quoteRoll(repoId: bigint, offerId: bigint, back: bigint, at = rollDesk()) {
  if (back <= 0n) throw new UserError('Choose how many shares you buy back.');
  const [repo, offer, owed] = await Promise.all([getRepo(repoId, at), getOffer(offerId, at), getOwed(repoId, at)]);
  const rolled = repo.units - back;
  const cash = cashFor(rolled, offer.price);
  const ceiling = maxPay(owed, repo) - cash;
  return { repo, offer, owed, back, rolled, cash, max: ceiling > 0n ? ceiling : 0n };
}

/** The seller submits and signs its payment. The old lender signs the shares over, to exactly these two accounts. */
export async function rollPart(seller: Signer, lender: Signer, repoId: bigint, offerId: bigint, back: bigint, progress?: Progress, at = rollDesk()) {
  const { repo, offer, rolled, max } = await quoteRoll(repoId, offerId, back, at);
  const from = (to: string, units: bigint) => ({
    contract: repo.asset, fn: 'transfer', args: [addr(repo.lender), addr(to), i128(units)],
  });
  const pay = { contract: USDC.sac, fn: 'transfer', args: [addr(repo.seller), addr(at), i128(max)] };
  return invokeTogether(
    { signer: seller, calls: max > 0n ? [pay] : [] },
    { signer: lender, calls: [from(repo.seller, back), from(offer.lender, rolled)] },
    at,
    'roll_part',
    [u64(repoId), u64(offerId), i128(back), i128(max)],
    progress,
  );
}
