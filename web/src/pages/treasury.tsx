// The run where the lender is a treasury account, and a limited key does its daily work.
import { USDC } from '../config.ts';
import { addr, balance, friendbot, i128, invoke, trust } from '../lib/chain.ts';
import * as desk from '../lib/desk.ts';
import { UserError } from '../lib/errors.ts';
import { UNIT, bondFor, cashFor, contractPrice, fmt } from '../lib/format.ts';
import * as treasury from '../lib/treasury.ts';
import { NAMES, bal, dexMove, topUp, usdc, type Ctx, type Step } from './run.ts';

export const TREASURY_ROLES = ['seller', 'owner', 'key'] as const;
export const TREASURY_NAME = 'Treasury account';

const HOUR = 3600;
const BOND = 200;
const RATE = 500;
const CASH = 52n * UNIT;
const LIMIT = 60n * UNIT;
const price = (c: Ctx) => contractPrice(UNIT, c.share.decimals);
const lotText = (c: Ctx) => `${fmt(c.lot, c.share.decimals)} ${c.share.code} (test token)`;

const offer = (c: Ctx): desk.OfferTerms => ({
  asset: c.share.sac, price: price(c), rate_bps: RATE, term_secs: HOUR, grace_secs: HOUR, bond_bps: BOND,
  min_units: c.lot, units: c.lot, life_secs: 86_400,
});
const limits = (c: Ctx): treasury.Limits => ({
  asset: c.share.sac, cash: LIMIT, max_price: price(c), min_rate_bps: 400, max_bond_bps: BOND, max_term_secs: 86_400n,
  min_delivery_secs: BigInt(HOUR), until: BigInt(Math.floor(Date.now() / 1000) + 7 * 86_400),
});

/** Resolves to the reason the treasury account gave. A call that goes through is an error here. */
async function refusal(call: Promise<unknown>): Promise<string> {
  const outcome = await call.catch((e: unknown) => e);
  // no hash: it was refused before anything was sent
  if (outcome instanceof UserError && !outcome.hash && /^This (key|offer)/.test(outcome.message)) return outcome.message;
  throw outcome instanceof Error ? outcome : new UserError('The treasury account accepted a call that it had to refuse.');
}

export const treasurySteps = (sell: Step, ask: Step): Step[] => [
  {
    title: 'Create three testnet accounts',
    why: 'Throwaway keys made in this tab: you as the seller, the owner of the treasury, and the limited key. They hold nothing of value.',
    signer: 'no signature',
    action: 'Create and fund',
    preview: async () =>
      TREASURY_ROLES.map((r) => ({ kind: 'xlm' as const, what: '10,000 test XLM', from: 'friendbot faucet', to: NAMES[r] })),
    run: async (c, _p, sent) => {
      for (const r of TREASURY_ROLES) sent(await friendbot(c.who[r].address));
      return 'Three accounts funded.';
    },
  },
  {
    title: 'Open the treasury account',
    why: 'The owner deploys the account contract and signs for it to join the issuer’s allowlist. You join as a holder of your own.',
    signer: 'the owner and you',
    action: 'Sign as the owner and as you',
    preview: async (c) => [
      { kind: 'flag', what: 'A new account contract that only its owner controls' },
      { kind: 'share', what: `allowlisting and ${fmt(c.share.grant, c.share.decimals)} ${c.share.code} (test token)`, from: 'faucet', to: TREASURY_NAME },
      { kind: 'share', what: `allowlisting and ${fmt(c.share.grant, c.share.decimals)} ${c.share.code} (test token)`, from: 'faucet', to: NAMES.seller },
    ],
    run: async (c, p, sent) => {
      if (!c.ids.treasury) {
        const opened = await treasury.openTreasury(c.who.owner, p);
        c.ids.treasury = String(opened.value);
        sent(opened.hash);
      }
      if (!(await desk.hasClaimed(c.ids.treasury))) sent((await treasury.claimFor(c.ids.treasury, c.who.owner, p)).hash);
      if (!(await desk.hasClaimed(c.who.seller.address))) sent((await desk.claim(c.who.seller, p)).hash);
      return 'The treasury account is open and on the issuer’s allowlist.';
    },
  },
  {
    title: 'Pay test USDC into it',
    why: 'Circle testnet USDC, bought with test XLM on the testnet exchange. You need a little for the interest.',
    signer: 'the owner and you',
    action: 'Sign the setup transactions',
    preview: async (c) => [
      { kind: 'flag', what: 'Trustlines for USDC on both accounts' },
      ...(await dexMove(c.who.owner, NAMES.owner, CASH)),
      { kind: 'cash', what: usdc(CASH), from: NAMES.owner, to: TREASURY_NAME },
      ...(await dexMove(c.who.seller, NAMES.seller, UNIT)),
    ],
    run: async (c, p, sent) => {
      for (const s of [c.who.owner, c.who.seller])
        if ((await balance(USDC.sac, s.address)) === null) sent((await trust(s, USDC.code, USDC.issuer, p)).hash);
      if ((await bal(USDC.sac, c.ids.treasury)) < CASH) {
        await topUp(c.who.owner, CASH, p, sent);
        const args = [addr(c.who.owner.address), addr(c.ids.treasury), i128(CASH)];
        sent((await invoke(c.who.owner, USDC.sac, 'transfer', args, p)).hash);
      }
      await topUp(c.who.seller, UNIT, p, sent);
      return 'The treasury account holds the cash.';
    },
  },
  {
    title: 'Allow a limited key for seven days',
    why: 'The owner signs the limits once. After this the owner key can go back into storage.',
    signer: NAMES.owner,
    action: 'Sign as the owner',
    preview: async (c) => [
      { kind: 'flag', what: `May lock at most ${usdc(LIMIT)} in offers, bonds included` },
      { kind: 'flag', what: `Only ${c.share.code}, at no more than 1.00 USDC a share and no less than 4% a year` },
      { kind: 'flag', what: 'Bond at most 2%, term and grace at most 1 day together, at least 1 hour to deliver' },
      { kind: 'flag', what: 'If the key is stolen, these limits are what it can cost: bonds, and shares bought at the highest price' },
    ],
    run: async (c, p, sent) => {
      sent((await treasury.allowKey(c.who.owner, c.ids.treasury, c.who.key.address, limits(c), p)).hash);
      return 'The key can post offers for the treasury.';
    },
  },
  {
    title: 'Try what the key may not do',
    why: 'Each call carries a valid signature of the limited key. The treasury account refuses it, so nothing is sent.',
    signer: NAMES.key,
    action: 'Try all three',
    preview: async (c) => [
      { kind: 'flag', what: 'An offer at 1.01 USDC a share' },
      { kind: 'flag', what: `An offer for two lots, ${usdc(2n * cashFor(c.lot, price(c)))} and the bond` },
      { kind: 'flag', what: `${usdc(UNIT)} from the treasury to the key itself` },
    ],
    run: async (c, p) => {
      const { treasury: id } = c.ids;
      const o = offer(c);
      const reasons = [
        await refusal(treasury.postFor(id, c.who.key, { ...o, price: (o.price * 101n) / 100n }, HOUR, p)),
        await refusal(treasury.postFor(id, c.who.key, { ...o, units: 2n * o.units }, HOUR, p)),
        await refusal(treasury.sendFrom(id, c.who.key, USDC.sac, c.who.key.address, UNIT, p)),
      ];
      return `Three refusals. ${reasons.join(' ')}`;
    },
  },
  {
    title: 'The key posts an offer',
    why: 'Inside the limits, the key alone is enough. The cash comes from the treasury account.',
    signer: NAMES.key,
    action: 'Sign as the limited key',
    preview: async (c) => {
      const cash = cashFor(c.lot, price(c));
      return [
        { kind: 'cash', what: usdc(cash), from: TREASURY_NAME, to: 'contract' },
        { kind: 'cash', what: `${usdc(bondFor(cash, BOND))} bond`, from: TREASURY_NAME, to: 'contract' },
      ];
    },
    run: async (c, p, sent) => {
      const r = await treasury.postFor(c.ids.treasury, c.who.key, offer(c), HOUR, p);
      c.ids.offer = String(r.value);
      sent(r.hash);
      const left = await treasury.getLimits(c.ids.treasury, c.who.key.address);
      return `Offer #${c.ids.offer} is live. The key may lock ${usdc(left?.cash ?? 0n)} more.`;
    },
  },
  sell,
  ask,
  {
    title: 'The key delivers the shares',
    why: 'The seller has paid, so the key may sign the shares back. The owner does not have to be there.',
    signer: NAMES.key,
    action: 'Sign as the limited key',
    preview: async (c) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo));
      return [
        { kind: 'share', what: lotText(c), from: TREASURY_NAME, to: NAMES.seller },
        { kind: 'cash', what: `${usdc(repo.owed + repo.bond)}, credited to the treasury`, from: 'contract' },
      ];
    },
    run: async (c, p, sent) => {
      sent((await treasury.deliverFor(c.ids.treasury, c.who.key, BigInt(c.ids.repo), p)).hash);
      return `Shares are back. Repo #${c.ids.repo} is closed.`;
    },
  },
  {
    title: 'The owner collects and revokes the key',
    why: 'Only the owner can take cash out of the desk. A revoked key can do nothing from the next ledger on.',
    signer: NAMES.owner,
    action: 'Sign as the owner',
    preview: async (c) => [
      { kind: 'cash', what: usdc(await desk.getCredit(c.ids.treasury)), from: 'contract', to: TREASURY_NAME },
      { kind: 'flag', what: 'The limited key is removed' },
    ],
    run: async (c, p, sent) => {
      if ((await desk.getCredit(c.ids.treasury)) > 0n) sent((await treasury.withdrawFor(c.ids.treasury, c.who.owner, p)).hash);
      sent((await treasury.revokeKey(c.who.owner, c.ids.treasury, c.who.key.address, p)).hash);
      return 'The treasury has the cash, the interest and the bond.';
    },
  },
];
