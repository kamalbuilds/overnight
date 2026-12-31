// The terms of a quote or a repo as a text file, and its deadlines as a calendar file.
import type { Offer, Repo } from './desk.ts';
import { bondFor, cashFor, duration, fmt, interest, pct, perShare, scale } from './format.ts';

export type Sheet = {
  share: { code: string; decimals: number };
  units: bigint;
  /** USDC per whole share, 7 decimals */
  price: bigint;
  cash: bigint;
  bond: bigint;
  rateBps: number;
  termSecs: bigint;
  graceSecs: bigint;
  /** set when the lender signs the return */
  deliverySecs?: bigint;
  contract: string;
  offerId?: bigint;
  repoId?: bigint;
  status?: string;
  /** set once the repo exists, unix seconds */
  maturesAt?: bigint;
  graceEndsAt?: bigint;
  /** set once a return has been requested */
  deliverBy?: bigint;
  owed?: bigint;
  hashes: { what: string; hash: string }[];
};

const SIGNED = 1;

export function quoteSheet(offer: Offer, units: bigint, share: Sheet['share'], contract: string): Sheet {
  const cash = cashFor(units, offer.price);
  return {
    share,
    units,
    price: perShare(offer.price, share.decimals),
    cash,
    bond: bondFor(cash, offer.bond_bps),
    rateBps: offer.rate_bps,
    termSecs: offer.term_secs,
    graceSecs: offer.grace_secs,
    deliverySecs: offer.delivery === SIGNED ? offer.delivery_secs : undefined,
    contract,
    offerId: offer.id,
    hashes: [],
  };
}

export function repoSheet(r: Repo, share: Sheet['share'], contract: string, status: string, hashes: Sheet['hashes']): Sheet {
  return {
    share,
    units: r.units,
    price: (r.cash * scale(share.decimals)) / r.units,
    cash: r.cash,
    bond: r.bond,
    rateBps: r.rate_bps,
    termSecs: r.matures_at - r.opened_at,
    graceSecs: r.grace_ends_at - r.matures_at,
    deliverySecs: r.delivery === SIGNED ? r.delivery_secs : undefined,
    contract,
    repoId: r.id,
    status,
    maturesAt: r.matures_at,
    graceEndsAt: r.grace_ends_at,
    deliverBy: r.deliver_by > 0n ? r.deliver_by : undefined,
    owed: r.owed > 0n ? r.owed : undefined,
    hashes,
  };
}

/** Why the cash is below the value of the lot. No price is read: `price` is the lender's bid per share, `cost` the interest. */
export const whyLess = (price: bigint, cost: bigint) =>
  `A lender pays less than the shares are worth, ${fmt(price)} USDC a share here, as a cushion if you never buy back. Buy back at that same price and the gap returns to you: your cost is only the interest, ${fmt(cost)} USDC`;

const at = (secs: bigint) => new Date(Number(secs) * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');

export function termSheet(s: Sheet, written: Date): string {
  const lines: [string, string | undefined][] = [
    ['Network', 'Stellar TESTNET. Test assets with no value.'],
    ['Kind', s.repoId === undefined ? 'Quote from an open offer. Nothing is sold until a transaction is signed.' : 'Repo: a sale with an agreed buy back'],
    ['Desk contract', s.contract],
    ['Offer', s.offerId === undefined ? undefined : `#${s.offerId}`],
    ['Repo', s.repoId === undefined ? undefined : `#${s.repoId}`],
    ['Status', s.status],
    ['Shares', `${fmt(s.units, s.share.decimals)} ${s.share.code}`],
    ['Price per share', `${fmt(s.price)} USDC`],
    ['Cash for the sale', `${fmt(s.cash)} USDC`],
    ['Lender bond', `${fmt(s.bond)} USDC`],
    ['Rate', `${pct(s.rateBps)} a year, actual/360`],
    s.owed === undefined
      ? ['Repayment estimate', `${fmt(s.cash + interest(s.cash, s.rateBps, s.termSecs))} USDC if bought back at maturity`]
      : ['Paid for the return', `${fmt(s.owed)} USDC`],
    [
      'Cost of the trade',
      s.owed === undefined
        ? `${fmt(interest(s.cash, s.rateBps, s.termSecs))} USDC interest if bought back at maturity`
        : `${fmt(s.owed - s.cash)} USDC interest`,
    ],
    ['The gap', 'The cash is less than the shares are worth, a cushion for the lender. It comes back to the seller on buy back at the same price.'],
    ['Term', duration(Number(s.termSecs))],
    ['Grace after maturity', duration(Number(s.graceSecs))],
    ['Return', s.deliverySecs === undefined ? 'The desk moves the shares back in the buy back transaction' : `The lender signs the shares back within ${duration(Number(s.deliverySecs))} of maturity or of a later request`],
    ['Matures', s.maturesAt === undefined ? undefined : at(s.maturesAt)],
    ['Grace ends', s.graceEndsAt === undefined ? undefined : at(s.graceEndsAt)],
    ['Delivery due', s.deliverBy === undefined ? undefined : at(s.deliverBy)],
    ['If the lender does not return the shares', `the seller ends with ${fmt(s.cash + s.bond)} USDC, price plus bond`],
    ...s.hashes.map((h): [string, string] => [h.what, h.hash]),
    ['Written', written.toISOString()],
  ];
  return ['Overnight: terms (TESTNET)', '', ...lines.filter(([, v]) => v !== undefined).map(([k, v]) => `${k}: ${v}`), ''].join('\n');
}

const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d+/g, '');
const text = (s: string) => s.replace(/([\\;,])/g, '\\$1');
/** iCalendar lines stop at 75 octets; the text here is ASCII */
const fold = (line: string) => line.replace(/(.{74})(?=.)/g, '$1\r\n ');

/** The deadlines of a repo that exists, one event each, in UTC. */
export function calendar(s: Sheet, written: Date): string {
  const what = `repo #${s.repoId}, ${fmt(s.units, s.share.decimals)} ${s.share.code} (TESTNET)`;
  const events: [string, bigint | undefined, string][] = [
    ['maturity', s.maturesAt, `Buy back due: ${what}`],
    ['grace', s.graceEndsAt, `Grace ends: ${what}`],
    ['delivery', s.deliverBy, `Lender delivery due: ${what}`],
  ];
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Overnight//testnet desk//EN',
    ...events.flatMap(([key, secs, summary]) =>
      secs === undefined
        ? []
        : [
            'BEGIN:VEVENT',
            `UID:${key}-${s.repoId}-${s.contract}@overnight`,
            `DTSTAMP:${stamp(written)}`,
            `DTSTART:${stamp(new Date(Number(secs) * 1000))}`,
            `SUMMARY:${text(summary)}`,
            `DESCRIPTION:${text(`Desk contract ${s.contract} on Stellar testnet.`)}`,
            'END:VEVENT',
          ],
    ),
    'END:VCALENDAR',
    '',
  ]
    .map(fold)
    .join('\r\n');
}
