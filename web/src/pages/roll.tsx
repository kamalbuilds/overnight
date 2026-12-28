// The run where part of a repo comes back and the rest moves to a second lender, in one transaction.
import { USDC } from '../config.ts';
import { balance, eventsOf, friendbot, trust } from '../lib/chain.ts';
import * as desk from '../lib/desk.ts';
import { UserError } from '../lib/errors.ts';
import { UNIT, bondFor, cashFor, contractPrice, fmt, pct } from '../lib/format.ts';
import { quoteRoll, rollDesk, rollPart } from '../lib/roll.ts';
import { NAMES, dexMove, topUp, usdc, type Ctx, type Step } from './run.ts';

export const ROLL_ROLES = ['seller', 'lenderA', 'lenderB'] as const;

const HOUR = 3600;
const BOND = 200;
const RATE = { lenderA: 500, lenderB: 400 };
const TERM = { lenderA: HOUR, lenderB: 2 * HOUR };
const back = (c: Ctx) => (c.lot * 4n) / 10n;
const rolled = (c: Ctx) => c.lot - back(c);
const size = (c: Ctx, role: 'lenderA' | 'lenderB') => (role === 'lenderA' ? c.lot : rolled(c));
const text = (c: Ctx, units: bigint) => `${fmt(units, c.share.decimals)} ${c.share.code} (test token)`;
const price = (c: Ctx) => contractPrice(UNIT, c.share.decimals);
const locked = (c: Ctx, role: 'lenderA' | 'lenderB') => {
  const cash = cashFor(size(c, role), price(c));
  return cash + bondFor(cash, BOND);
};

const post = (role: 'lenderA' | 'lenderB', why: string): Step => ({
  title: `${NAMES[role]} posts an offer at ${pct(RATE[role])}`,
  why,
  signer: NAMES[role],
  action: `Sign as ${NAMES[role]}`,
  preview: async (c) => [
    { kind: 'cash', what: `${usdc(locked(c, role))}, bond included`, from: NAMES[role], to: 'contract' },
    {
      kind: 'flag',
      what: `Terms: ${text(c, size(c, role))} at 1.00 USDC a share, ${pct(RATE[role])} a year, ${TERM[role] / HOUR} hour term, ${pct(BOND)} bond`,
    },
  ],
  run: async (c, p, sent) => {
    const r = await desk.postSignedOffer(
      c.who[role],
      {
        asset: c.share.sac, price: price(c), rate_bps: RATE[role], term_secs: TERM[role], grace_secs: HOUR, bond_bps: BOND,
        min_units: size(c, role), units: size(c, role), life_secs: 86_400,
      },
      HOUR,
      p,
      rollDesk(),
    );
    c.ids[role] = String(r.value);
    sent(r.hash);
    return `Offer #${String(r.value)} is live.`;
  },
});

export const ROLL_STEPS: Step[] = [
  {
    title: 'Create three testnet accounts',
    why: 'Throwaway keys made in this tab: you as the seller, and two lenders. They hold nothing of value.',
    signer: 'no signature',
    action: 'Create and fund',
    preview: async () =>
      ROLL_ROLES.map((r) => ({ kind: 'xlm' as const, what: '10,000 test XLM', from: 'friendbot faucet', to: NAMES[r] })),
    run: async (c, _p, sent) => {
      for (const r of ROLL_ROLES) sent(await friendbot(c.who[r].address));
      return 'Three accounts funded.';
    },
  },
  {
    title: 'Claim the fund token and get test USDC',
    why: 'Each account signs for itself to join the allowlist of the token. The USDC is Circle’s, bought with test XLM.',
    signer: 'all three accounts',
    action: 'Sign the setup transactions',
    preview: async (c) => [
      { kind: 'share', what: `allowlisting and ${text(c, c.share.grant)} for each account`, from: 'faucet', to: 'all three' },
      ...(await dexMove(c.who.lenderA, NAMES.lenderA, locked(c, 'lenderA'))),
      ...(await dexMove(c.who.lenderB, NAMES.lenderB, locked(c, 'lenderB'))),
      ...(await dexMove(c.who.seller, NAMES.seller, UNIT)),
    ],
    run: async (c, p, sent) => {
      for (const r of ROLL_ROLES) {
        const s = c.who[r];
        if (!(await desk.hasClaimed(s.address))) sent((await desk.claim(s, p)).hash);
        if ((await balance(USDC.sac, s.address)) === null) sent((await trust(s, USDC.code, USDC.issuer, p)).hash);
        await topUp(s, r === 'seller' ? UNIT : locked(c, r), p, sent);
      }
      return 'All three are allowlisted and hold shares and USDC.';
    },
  },
  post('lenderA', 'This lender takes the whole position for the first term.'),
  {
    title: 'Sell your shares for USDC',
    why: 'Your shares go straight to Lender A and the cash comes to you.',
    signer: NAMES.seller,
    action: 'Sign as you',
    preview: async (c) => [
      { kind: 'share', what: text(c, c.lot), from: NAMES.seller, to: NAMES.lenderA },
      { kind: 'cash', what: usdc(cashFor(c.lot, price(c))), from: 'contract', to: NAMES.seller },
      { kind: 'flag', what: `If the lender does not return your shares you end with ${usdc(desk.failedValue(UNIT, BOND))} per share` },
    ],
    run: async (c, p, sent) => {
      const r = await desk.sell(c.who.seller, BigInt(c.ids.lenderA), c.lot, c.who.seller.address, p, rollDesk());
      c.ids.repo = String(r.value);
      sent(r.hash);
      return `Repo #${String(r.value)} is open.`;
    },
  },
  post('lenderB', 'You can pay for part of the shares, and need the rest of the cash for longer. A second lender offers a lower rate.'),
  {
    title: 'Buy 40% back and roll the rest, in one transaction',
    why: 'Lender A is paid in full. Part of the shares comes home, the rest goes straight to Lender B, and you settle only the difference.',
    signer: `${NAMES.seller} and ${NAMES.lenderA}`,
    action: 'Sign as you and as Lender A',
    preview: async (c) => {
      const q = await quoteRoll(BigInt(c.ids.repo), BigInt(c.ids.lenderB), back(c));
      return [
        { kind: 'share', what: text(c, q.back), from: NAMES.lenderA, to: NAMES.seller },
        { kind: 'share', what: text(c, q.rolled), from: NAMES.lenderA, to: NAMES.lenderB },
        { kind: 'cash', what: `${usdc(q.owed)} owed for the whole repo, and its ${usdc(q.repo.bond)} bond`, from: 'contract', to: `credit of ${NAMES.lenderA}` },
        { kind: 'cash', what: `${usdc(q.cash)} from the new offer`, from: 'contract', to: 'that debt' },
        { kind: 'cash', what: `Net: ${usdc(q.owed - q.cash)} (ceiling ${usdc(q.max)})`, from: NAMES.seller, to: 'contract' },
        { kind: 'flag', what: `If Lender B does not return the ${text(c, q.rolled)}, you end with ${usdc(desk.failedValue(UNIT, BOND))} for each of them` },
      ];
    },
    run: async (c, p, sent) => {
      const r = await rollPart(c.who.seller, c.who.lenderA, BigInt(c.ids.repo), BigInt(c.ids.lenderB), back(c), p);
      c.ids.next = String(r.value);
      sent(r.hash);
      const event = (await eventsOf(r.hash)).find((e) => e.contract === rollDesk() && e.topics[0] === 'part_rolled');
      if (!event) throw new UserError('The roll went through, but its record could not be read.', r.hash);
      const d = event.data as Record<'units_back' | 'units_rolled' | 'owed' | 'new_cash', bigint>;
      return `${text(c, d.units_back)} came back and ${text(c, d.units_rolled)} moved to repo #${String(r.value)}. You paid ${usdc(d.owed - d.new_cash)} net.`;
    },
  },
  {
    title: 'Pay for the rest and ask for it',
    why: 'The new repo ends like any other. You pay its price plus interest at the new rate.',
    signer: NAMES.seller,
    action: 'Sign as you',
    preview: async (c) => {
      const id = BigInt(c.ids.next);
      const [repo, owed] = await Promise.all([desk.getRepo(id, rollDesk()), desk.getOwed(id, rollDesk())]);
      return [{ kind: 'cash', what: `${usdc(owed)} (ceiling ${usdc(desk.maxPay(owed, repo))})`, from: NAMES.seller, to: 'contract, held until delivery' }];
    },
    run: async (c, p, sent) => {
      const id = BigInt(c.ids.next);
      const [repo, owed] = await Promise.all([desk.getRepo(id, rollDesk()), desk.getOwed(id, rollDesk())]);
      sent((await desk.requestReturn(c.who.seller, id, desk.maxPay(owed, repo), p, rollDesk())).hash);
      return 'Return requested. The desk holds your payment.';
    },
  },
  {
    title: 'Lender B delivers the shares',
    why: 'The lender signs the shares back and is credited the payment and the bond.',
    signer: NAMES.lenderB,
    action: 'Sign as Lender B',
    preview: async (c) => [{ kind: 'share', what: text(c, rolled(c)), from: NAMES.lenderB, to: NAMES.seller }],
    run: async (c, p, sent) => {
      sent((await desk.deliver(c.who.lenderB, BigInt(c.ids.next), p, rollDesk())).hash);
      return 'Every share you sold is back.';
    },
  },
  {
    title: 'Both lenders collect',
    why: 'Lender proceeds wait in the contract until each lender asks for them.',
    signer: `${NAMES.lenderA} and ${NAMES.lenderB}`,
    action: 'Sign as both lenders',
    preview: async (c) =>
      Promise.all(
        (['lenderA', 'lenderB'] as const).map(async (r) => ({
          kind: 'cash' as const,
          what: usdc(await desk.getCredit(c.who[r].address, rollDesk())),
          from: 'contract',
          to: NAMES[r],
        })),
      ),
    run: async (c, p, sent) => {
      for (const r of ['lenderA', 'lenderB'] as const)
        if (await desk.getCredit(c.who[r].address, rollDesk())) sent((await desk.withdraw(c.who[r], p, rollDesk())).hash);
      return 'Both lenders have the price, the interest and the bond.';
    },
  },
];
export const rollContracts = () => [{ name: 'Desk contract', id: rollDesk() }];
