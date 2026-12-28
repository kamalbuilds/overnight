import { useEffect, useRef, useState } from 'react';
import { Keypair } from '@stellar/stellar-sdk';
import { DEPLOYMENT, LOAD_ERROR, ROLL, SEALED, TREASURY, USDC } from '../config.ts';
import { addr, balance, friendbot, keypairSigner, trust, view, type Signer } from '../lib/chain.ts';
import * as desk from '../lib/desk.ts';
import { UserError, explain } from '../lib/errors.ts';
import { UNIT, bondFor, cashFor, contractPrice, fmt, pct } from '../lib/format.ts';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Cell, Chip, Note, Out, PageHead, Rec, Records, Row, SectionHead, StepItem, Ticket } from '../components/site.tsx';
import { Link } from '../router.tsx';
import { Account, Failure, Moves, TxLink, cents, toError, useLoad } from '../ui.tsx';
import { ROLL_ROLES, ROLL_STEPS, rollContracts } from './roll.tsx';
import { NAMES, dexMove, shares, topUp, usdc, type Ctx, type Role, type Step } from './run.ts';
import { Readers, SEALED_ROLES, sealedSteps } from './sealed.tsx';
import { TREASURY_NAME, TREASURY_ROLES, treasurySteps } from './treasury.tsx';

type Done = { hashes: string[]; result: string };
type Saved = { keys: Record<Role, string>; done: Done[]; ids: Record<string, string> };

/** one test USDC per whole share */
const PRICE_PER_SHARE = UNIT;
const priceOf = (share: desk.Share) => contractPrice(PRICE_PER_SHARE, share.decimals);
const RATE = 500;
const BOND = 500;

function fresh(roles: readonly Role[]): Saved {
  const keys = Object.fromEntries(roles.map((r) => [r, Keypair.random().secret()])) as Record<Role, string>;
  return { keys, done: [], ids: {} };
}
function restore(store: string, roles: readonly Role[]): Saved {
  try {
    const s = JSON.parse(sessionStorage.getItem(store) ?? '') as Saved;
    if (s.keys?.seller) return s;
  } catch {
    /* no saved run in this tab */
  }
  return fresh(roles);
}

function offerStep(role: 'lenderA' | 'lenderB', lots: bigint, key: string): Step {
  return {
    title: `${NAMES[role]} posts an offer`,
    why: 'The lender names the price and the rate, and locks the cash plus a bond they lose if they cannot give the shares back.',
    signer: NAMES[role],
    action: `Sign as ${NAMES[role]}`,
    preview: async (c) => {
      const units = c.lot * lots;
      const cash = cashFor(units, priceOf(c.share));
      return [
        { kind: 'cash', what: usdc(cash), from: NAMES[role], to: 'contract' },
        { kind: 'cash', what: `${usdc(bondFor(cash, BOND))} bond`, from: NAMES[role], to: 'contract' },
        { kind: 'flag', what: `Allows the contract to move ${shares(c, units)} out of ${NAMES[role]} at buy back` },
        {
          kind: 'flag',
          what: `Terms: 1.00 USDC per share, ${pct(RATE)} a year (actual/360), 1 hour term, 1 hour grace, ${pct(BOND)} bond, offer valid 24 hours`,
        },
      ];
    },
    run: async (c, p, sent) => {
      const r = await desk.postOffer(
        c.who[role],
        {
          asset: c.share.sac,
          price: priceOf(c.share),
          rate_bps: RATE,
          term_secs: 3600,
          grace_secs: 3600,
          bond_bps: BOND,
          min_units: c.lot,
          units: c.lot * lots,
          life_secs: 86_400,
        },
        p,
      );
      c.ids[key] = String(r.value);
      sent(r.hash);
      return `Offer #${String(r.value)} is live.`;
    },
  };
}

function sellStep(title: string, to: 'supplier' | 'seller', repoKey: string): Step {
  return {
    title,
    why:
      to === 'supplier'
        ? 'You owe a supplier today. The cash goes straight to them, your shares go straight to the lender.'
        : 'The same offer still has room. Sell another lot and keep the cash.',
    signer: NAMES.seller,
    action: 'Sign as you',
    preview: async (c) => {
      const cash = cashFor(c.lot, priceOf(c.share));
      return [
        { kind: 'share', what: shares(c, c.lot), from: NAMES.seller, to: 'Lender A' },
        { kind: 'cash', what: usdc(cash), from: 'contract', to: NAMES[to] },
        { kind: 'flag', what: `You may buy back the same shares for ${usdc(cash)} plus interest at ${pct(RATE)}` },
        {
          kind: 'flag',
          what: `If the lender does not return your shares you end with ${usdc(desk.failedValue(PRICE_PER_SHARE, BOND))} per share`,
        },
      ];
    },
    run: async (c, p, sent) => {
      const r = await desk.sell(c.who.seller, BigInt(c.ids.offerA), c.lot, c.who[to].address, p);
      c.ids[repoKey] = String(r.value);
      sent(r.hash);
      return `Repo #${String(r.value)} is open.`;
    },
  };
}

const CLASSIC_ROLES = ['seller', 'lenderA', 'lenderB', 'supplier'] as const;

const CLASSIC_STEPS: Step[] = [
  {
    title: 'Create four testnet accounts',
    why: 'Throwaway keys made in this tab. They never leave it and hold nothing of value.',
    signer: 'no signature',
    action: 'Create and fund',
    preview: async () =>
      CLASSIC_ROLES.map((r) => ({ kind: 'xlm' as const, what: '10,000 test XLM', from: 'Testnet faucet', to: NAMES[r] })),
    run: async (c, _p, sent) => {
      for (const r of CLASSIC_ROLES) sent(await friendbot(c.who[r].address));
      return 'Four accounts funded.';
    },
  },
  {
    title: 'Let the accounts hold the test share',
    why: 'A fund share can only be held by an account the issuer approved. The test fund plays the issuer. It never approves the contract.',
    signer: 'all four accounts',
    action: 'Sign the setup transactions',
    preview: async (c) => [
      { kind: 'flag', what: `Trustlines for USDC on all four accounts, and for ${c.share.code} on you and both lenders` },
      ...(['seller', 'lenderA', 'lenderB'] as const).map((r) => ({
        kind: 'share' as const,
        what: `approval and ${shares(c, c.share.grant)}`,
        from: 'test fund',
        to: NAMES[r],
      })),
    ],
    run: async (c, p, sent) => {
      for (const r of CLASSIC_ROLES) {
        const s = c.who[r];
        if ((await balance(USDC.sac, s.address)) === null) sent((await trust(s, USDC.code, USDC.issuer, p)).hash);
        if (r === 'supplier') continue;
        if ((await balance(c.share.sac, s.address)) === null)
          sent((await trust(s, c.share.code, c.share.issuer, p)).hash);
        if (!(await desk.isOnboarded(s.address))) sent((await desk.testFund(s, 'onboard', p)).hash);
      }
      return 'Three accounts approved and holding test shares.';
    },
  },
  {
    title: 'Give the lenders test USDC',
    why: 'Circle testnet USDC, bought with test XLM on the testnet exchange.',
    signer: 'Lender A and Lender B',
    action: 'Sign both purchases',
    preview: async (c) => {
      const lot = cashFor(c.lot, priceOf(c.share));
      const one = lot + bondFor(lot, BOND);
      return [
        ...(await dexMove(c.who.lenderA, 'Lender A', one * 2n)),
        ...(await dexMove(c.who.lenderB, 'Lender B', one)),
      ];
    },
    run: async (c, p, sent) => {
      const lot = cashFor(c.lot, priceOf(c.share));
      const one = lot + bondFor(lot, BOND);
      await topUp(c.who.lenderA, one * 2n, p, sent);
      await topUp(c.who.lenderB, one, p, sent);
      return 'Both lenders hold USDC.';
    },
  },
  offerStep('lenderA', 2n, 'offerA'),
  sellStep('Sell shares and pay your supplier', 'supplier', 'repo1'),
  {
    title: 'Get the USDC for the buy back',
    why: 'Your supplier has the cash. Before buying back, your own money has to arrive. Here it comes from the testnet exchange.',
    signer: NAMES.seller,
    action: 'Sign the purchase',
    preview: async (c) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo1));
      return dexMove(c.who.seller, NAMES.seller, desk.maxPay(await desk.getOwed(repo.id), repo));
    },
    run: async (c, p, sent) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo1));
      // one extra USDC covers the interest on the later trades
      const got = await topUp(c.who.seller, desk.maxPay(await desk.getOwed(repo.id), repo) + UNIT, p, sent);
      return got ? `Bought ${usdc(got)}.` : 'You already had enough.';
    },
  },
  {
    title: 'Buy your shares back',
    why: 'Pay the price plus interest for the seconds that passed. The same number of shares returns.',
    signer: NAMES.seller,
    action: 'Sign as you',
    preview: async (c) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo1));
      const owed = await desk.getOwed(repo.id);
      return [
        { kind: 'cash', what: `${usdc(owed)} (owed now)`, from: NAMES.seller, to: 'contract, credited to Lender A' },
        {
          kind: 'flag',
          what: `You sign a ceiling of ${usdc(desk.maxPay(owed, repo))}. The unused part comes back in the same transaction.`,
        },
        { kind: 'share', what: shares(c, repo.units), from: 'Lender A', to: NAMES.seller },
      ];
    },
    run: async (c, p, sent) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo1));
      const r = await desk.repurchase(c.who.seller, repo.id, desk.maxPay(await desk.getOwed(repo.id), repo), p);
      sent(r.hash);
      if (Number(r.value) !== 1) return 'Lender A could not deliver, so you kept the cash and received the bond.';
      return `Shares are back. Repo #${repo.id} is closed.`;
    },
  },
  sellStep('Sell again, keep the cash', 'seller', 'repo2'),
  offerStep('lenderB', 1n, 'offerB'),
  {
    title: 'Roll the repo to Lender B',
    why: 'Stay financed past the term without finding the whole amount. Shares pass from one lender to the other and never come through you or the contract.',
    signer: NAMES.seller,
    action: 'Sign as you',
    preview: async (c) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo2));
      const owed = await desk.getOwed(repo.id);
      const gap = owed - cashFor(repo.units, priceOf(c.share));
      return [
        { kind: 'share', what: shares(c, repo.units), from: 'Lender A', to: 'Lender B' },
        { kind: 'cash', what: `${usdc(owed)} plus Lender A's bond, credited to Lender A`, from: 'contract', to: 'Lender A' },
        gap > 0n
          ? { kind: 'cash', what: `${usdc(gap)} interest shortfall`, from: NAMES.seller, to: 'contract' }
          : { kind: 'cash', what: usdc(-gap), from: 'contract', to: NAMES.seller },
      ];
    },
    run: async (c, p, sent) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo2));
      const owed = await desk.getOwed(repo.id);
      const gap = desk.maxPay(owed, repo) - cashFor(repo.units, priceOf(c.share));
      const r = await desk.roll(c.who.seller, repo.id, BigInt(c.ids.offerB), gap > 0n ? gap : 0n, p);
      c.ids.repo3 = String(r.value);
      sent(r.hash);
      return `Repo #${repo.id} rolled into repo #${String(r.value)} with Lender B.`;
    },
  },
  {
    title: 'Freeze Lender B',
    why: 'Now the bad day. The issuer freezes your lender, who then cannot hand the shares back. The test fund lets an account freeze only itself.',
    signer: 'Lender B',
    action: 'Sign as Lender B',
    preview: async (c) => [
      { kind: 'flag', what: `Lender B's ${c.share.code} becomes frozen. No money or shares move.` },
    ],
    run: async (c, p, sent) => {
      sent((await desk.testFund(c.who.lenderB, 'freeze', p)).hash);
      return 'Lender B is frozen.';
    },
  },
  {
    title: 'Ask for your shares and get paid the bond',
    why: 'The contract checks whether the lender can deliver. They cannot, so you pay nothing and take the bond.',
    signer: NAMES.seller,
    action: 'Sign as you',
    preview: async (c) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo3));
      return [
        { kind: 'cash', what: `${usdc(repo.bond)} bond`, from: 'contract', to: NAMES.seller },
        { kind: 'cash', what: `You pay 0.00 and keep the ${usdc(repo.cash)} you sold for` },
        { kind: 'share', what: `${shares(c, repo.units)} stays with Lender B` },
      ];
    },
    run: async (c, p, sent) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo3));
      const r = await desk.repurchase(c.who.seller, repo.id, desk.maxPay(await desk.getOwed(repo.id), repo), p);
      sent(r.hash);
      if (Number(r.value) !== 2) return 'Lender B delivered the shares after all.';
      return `Lender B failed to deliver. You received ${usdc(repo.bond)} and kept the cash.`;
    },
  },
  {
    title: 'Lender A collects',
    why: 'Lender proceeds wait in the contract until the lender asks for them, so a broken lender account can never block your buy back.',
    signer: 'Lender A',
    action: 'Sign as Lender A',
    preview: async (c) => [
      {
        kind: 'cash',
        what: usdc(await desk.getCredit(c.who.lenderA.address)),
        from: 'contract',
        to: 'Lender A',
      },
    ],
    run: async (c, p, sent) => {
      sent((await desk.withdraw(c.who.lenderA, p)).hash);
      return 'Lender A has its cash and interest.';
    },
  },
];

const SPIKO_ROLES = ['seller', 'lender'] as const;
const SPIKO_BOND = 200;
const DELIVERY_SECS = 3600;

const spikoShares = (c: Ctx, v: bigint) => `${fmt(v, c.share.decimals)} ${c.share.code} (test token)`;
const when = (secs: number) => new Date(secs * 1000).toLocaleString();

const spikoSell = (lender: string): Step => ({
  title: 'Sell your shares for USDC',
  why: 'Your shares go straight to the lender and the cash comes to you. The contract never holds a share.',
  signer: NAMES.seller,
  action: 'Sign as you',
  preview: async (c) => {
    const cash = cashFor(c.lot, priceOf(c.share));
    return [
      { kind: 'share', what: spikoShares(c, c.lot), from: NAMES.seller, to: lender },
      { kind: 'cash', what: usdc(cash), from: 'contract', to: NAMES.seller },
      {
        kind: 'flag',
        what: `If the lender does not return your shares you end with ${usdc(desk.failedValue(PRICE_PER_SHARE, SPIKO_BOND))} per share`,
      },
    ];
  },
  run: async (c, p, sent) => {
    const r = await desk.sell(c.who.seller, BigInt(c.ids.offer), c.lot, c.who.seller.address, p);
    c.ids.repo = String(r.value);
    sent(r.hash);
    return `Repo #${String(r.value)} is open.`;
  },
});
const spikoAsk: Step = {
  title: 'Ask for your shares back',
  why: 'You pay what is owed into the contract and interest stops. You may ask early, but the lender owes delivery only from maturity, plus their signing window.',
  signer: NAMES.seller,
  action: 'Sign as you',
  preview: async (c) => {
    const repo = await desk.getRepo(BigInt(c.ids.repo));
    const owed = await desk.getOwed(repo.id);
    const due = Math.max(Date.now() / 1000, Number(repo.matures_at)) + Number(repo.delivery_secs);
    return [
      { kind: 'cash', what: `${usdc(owed)} (ceiling ${usdc(desk.maxPay(owed, repo))})`, from: NAMES.seller, to: 'contract, held until delivery' },
      { kind: 'flag', what: `The lender has until ${when(due)} to deliver. After that you can claim the cash back plus the bond.` },
    ];
  },
  run: async (c, p, sent) => {
    const repo = await desk.getRepo(BigInt(c.ids.repo));
    sent((await desk.requestReturn(c.who.seller, repo.id, desk.maxPay(await desk.getOwed(repo.id), repo), p)).hash);
    return 'Return requested. The desk holds your payment.';
  },
};

const SPIKO_STEPS: Step[] = [
  {
    title: 'Create two testnet accounts',
    why: 'Throwaway keys made in this tab, one to sell and one to lend. They hold nothing of value.',
    signer: 'no signature',
    action: 'Create and fund',
    preview: async () =>
      SPIKO_ROLES.map((r) => ({ kind: 'xlm' as const, what: '10,000 test XLM', from: 'Testnet faucet', to: NAMES[r] })),
    run: async (c, _p, sent) => {
      for (const r of SPIKO_ROLES) sent(await friendbot(c.who[r].address));
      return 'Two accounts funded.';
    },
  },
  {
    title: 'Claim the fund token',
    why: 'This token moves only between allowlisted accounts. The faucet allowlists whoever signs for themself and mints them shares, once.',
    signer: 'both accounts, each for itself',
    action: 'Sign both claims',
    preview: async (c) =>
      SPIKO_ROLES.map((r) => ({
        kind: 'share' as const,
        what: `allowlisting and ${spikoShares(c, c.share.grant)}`,
        from: 'faucet',
        to: NAMES[r],
      })),
    run: async (c, p, sent) => {
      for (const r of SPIKO_ROLES)
        if (!(await desk.hasClaimed(c.who[r].address))) sent((await desk.claim(c.who[r], p)).hash);
      return 'Both accounts are allowlisted and hold shares.';
    },
  },
  {
    title: 'Get test USDC',
    why: 'Circle testnet USDC, bought with test XLM on the testnet exchange. The lender needs the cash and the bond, you need a little for the interest.',
    signer: 'both accounts',
    action: 'Sign the setup transactions',
    preview: async (c) => {
      const cash = cashFor(c.lot, priceOf(c.share));
      return [
        { kind: 'flag', what: 'Trustlines for USDC on both accounts' },
        ...(await dexMove(c.who.lender, NAMES.lender, cash + bondFor(cash, SPIKO_BOND))),
        ...(await dexMove(c.who.seller, NAMES.seller, UNIT)),
      ];
    },
    run: async (c, p, sent) => {
      for (const r of SPIKO_ROLES) {
        const s = c.who[r];
        if ((await balance(USDC.sac, s.address)) === null) sent((await trust(s, USDC.code, USDC.issuer, p)).hash);
      }
      const cash = cashFor(c.lot, priceOf(c.share));
      await topUp(c.who.lender, cash + bondFor(cash, SPIKO_BOND), p, sent);
      await topUp(c.who.seller, UNIT, p, sent);
      return 'Both accounts hold USDC.';
    },
  },
  {
    title: 'Lender posts an offer',
    why: 'The token has no allowance, so the lender gives none. They lock the cash and a bond, and promise to sign the shares back themselves.',
    signer: NAMES.lender,
    action: 'Sign as the lender',
    preview: async (c) => {
      const cash = cashFor(c.lot, priceOf(c.share));
      return [
        { kind: 'cash', what: usdc(cash), from: NAMES.lender, to: 'contract' },
        { kind: 'cash', what: `${usdc(bondFor(cash, SPIKO_BOND))} bond`, from: NAMES.lender, to: 'contract' },
        {
          kind: 'flag',
          what: `Terms: 1.00 USDC per share, ${pct(RATE)} a year (actual/360), 1 hour term, 1 hour grace, ${pct(SPIKO_BOND)} bond, return signed within 1 hour, offer valid 24 hours`,
        },
      ];
    },
    run: async (c, p, sent) => {
      const r = await desk.postSignedOffer(
        c.who.lender,
        {
          asset: c.share.sac,
          price: priceOf(c.share),
          rate_bps: RATE,
          term_secs: 3600,
          grace_secs: 3600,
          bond_bps: SPIKO_BOND,
          min_units: c.lot,
          units: c.lot,
          life_secs: 86_400,
        },
        DELIVERY_SECS,
        p,
      );
      c.ids.offer = String(r.value);
      sent(r.hash);
      return `Offer #${String(r.value)} is live.`;
    },
  },
  spikoSell(NAMES.lender),
  spikoAsk,
  {
    title: 'Lender delivers the shares',
    why: 'In this run you are also the lender, so you can deliver at once. Another lender has until the delivery time, which is never before maturity.',
    signer: NAMES.lender,
    action: 'Sign as the lender',
    preview: async (c) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo));
      return [
        { kind: 'share', what: spikoShares(c, repo.units), from: NAMES.lender, to: NAMES.seller },
        { kind: 'cash', what: `${usdc(repo.owed + repo.bond)}, credited to the lender`, from: 'contract' },
      ];
    },
    run: async (c, p, sent) => {
      const repo = await desk.getRepo(BigInt(c.ids.repo));
      sent((await desk.deliver(c.who.lender, repo.id, p)).hash);
      return `Shares are back. Repo #${repo.id} is closed.`;
    },
  },
  {
    title: 'Lender collects',
    why: 'Lender proceeds wait in the contract until the lender asks for them.',
    signer: NAMES.lender,
    action: 'Sign as the lender',
    preview: async (c) => [
      { kind: 'cash', what: usdc(await desk.getCredit(c.who.lender.address)), from: 'contract', to: NAMES.lender },
    ],
    run: async (c, p, sent) => {
      sent((await desk.withdraw(c.who.lender, p)).hash);
      return 'The lender has the cash, the interest and the bond.';
    },
  },
  {
    title: 'Check two claims the token must refuse',
    why: 'Two claims that must fail: one for the desk contract, so it can never hold shares, and a second one for your account.',
    signer: 'no signature',
    action: 'Try both claims',
    preview: async () => [
      { kind: 'flag', what: 'Both claims run as a simulation on testnet. The faucet refuses, so no transaction is sent and nothing moves.' },
    ],
    run: async (c) => {
      const asDesk = await desk.claimRefusal(DEPLOYMENT!.desk);
      const again = await desk.claimRefusal(c.who.seller.address);
      if (asDesk !== 302 || again !== 301)
        throw new UserError(`The faucet did not refuse as expected (desk: ${asDesk}, second claim: ${again}).`);
      return `Both refused, as they must be. ${[asDesk, again].map((n) => explain(new Error(`Error(Contract, #${n})`))).join(' ')}`;
    },
  },
];

type Kind = 'spiko' | 'roll' | 'sealed' | 'treasury' | 'classic';
type RunSpec = {
  label: string;
  blurb: string;
  store: string;
  roles: readonly Role[];
  steps: Step[];
  share: () => Promise<desk.Share>;
  lot: (share: desk.Share) => bigint;
  done: string;
  /** the contracts whose balances stand under the accounts */
  contracts: (ids: Record<string, string>) => { name: string; id: string }[];
};
const theDesk = () => [{ name: 'Desk contract', id: DEPLOYMENT!.desk }];

async function spikoShare(): Promise<desk.Share> {
  const [asset, grant] = await Promise.all([desk.getAsset(DEPLOYMENT!.spikoToken), desk.faucetAmount()]);
  return { ...asset, issuer: '', grant };
}
const lotOf = (whole: bigint) => (s: desk.Share) => {
  const lot = whole * 10n ** BigInt(s.decimals);
  return s.grant < lot ? s.grant : lot;
};

const RUNS: Record<Kind, RunSpec> = {
  spiko: {
    label: 'A fund token, start to finish',
    blurb: 'Sell a permissioned fund token for USDC, then get the same shares back.',
    store: 'overnight.spiko.v1',
    roles: SPIKO_ROLES,
    steps: SPIKO_STEPS,
    share: spikoShare,
    lot: lotOf(100n),
    done: 'You sold, asked for your shares, delivered them and collected. The contract held no share at any point.',
    contracts: theDesk,
  },
  roll: {
    label: 'Repay part, move the rest',
    blurb: 'Pay off part of the loan and move the rest to a second lender, in one transaction.',
    store: 'overnight.roll.v1',
    roles: ROLL_ROLES,
    steps: ROLL_STEPS,
    share: spikoShare,
    lot: lotOf(100n),
    done: 'You bought part back, moved the rest to a second lender in the same transaction, and closed. The contract held no share at any point.',
    contracts: rollContracts,
  },
  sealed: {
    label: 'Sealed cash',
    blurb: 'The price, the buy back price and the bond move as encrypted amounts. A named auditor can read them.',
    store: 'overnight.sealed.v1',
    roles: SEALED_ROLES,
    steps: sealedSteps(SPIKO_STEPS.slice(0, 2)),
    share: spikoShare,
    lot: lotOf(50n),
    done: 'The shares moved in public and came back. The price, the buy back price and the bond moved as sealed payments, and the auditor key could read each one.',
    contracts: (ids) => (ids.repo ? [{ name: 'Repo contract', id: ids.repo }] : []),
  },
  treasury: {
    label: 'A treasury with a limited key',
    blurb: 'A lender whose daily key can post offers inside limits its owner set, and nothing else.',
    store: 'overnight.treasury.v1',
    roles: TREASURY_ROLES,
    steps: treasurySteps(spikoSell(TREASURY_NAME), spikoAsk),
    share: spikoShare,
    lot: lotOf(50n),
    done: 'The limited key ran the whole repo inside the limits its owner set. It never held a share or a dollar of the treasury, and it is now revoked.',
    contracts: (ids) => [...(ids.treasury ? [{ name: TREASURY_NAME, id: ids.treasury }] : []), ...theDesk()],
  },
  classic: {
    label: 'A lender who fails',
    blurb: 'A Stellar asset with issuer approval. The second lender never returns the shares, and you collect the bond.',
    store: 'overnight.try.v1',
    roles: CLASSIC_ROLES,
    steps: CLASSIC_STEPS,
    share: () => desk.getShare(),
    lot: lotOf(500n),
    done: 'You sold, paid a third party, bought back, rolled, and were paid the bond when the lender failed. The contract held no share at any point.',
    contracts: theDesk,
  },
};

/** A build without the record of a deployment does not offer its run. */
const offered = (k: Kind) => (k !== 'sealed' || !!SEALED) && (k !== 'treasury' || !!TREASURY) && (k !== 'roll' || !!ROLL);

function Ledger({ spec, who, share, ids, version }: { spec: RunSpec; who: Record<Role, Signer>; share: desk.Share; ids: Record<string, string>; version: number }) {
  const { roles } = spec;
  const contracts = spec.contracts(ids);
  // only the classic share has an issuer that can freeze a holder
  const freezable = !!share.issuer;
  const { data, error, loading, reload } = useLoad(async () => {
    const rows = await Promise.all(
      roles.map(async (r) => {
        const a = who[r].address;
        const [cash, units] = await Promise.all([balance(USDC.sac, a), balance(share.sac, a)]);
        const frozen = freezable && units !== null && units > 0n && !(await view<boolean>(share.sac, 'authorized', [addr(a)]));
        const approved = freezable ? null : await desk.isAllowlisted(a);
        return { name: NAMES[r], id: a, cash, units, frozen, approved, sealed: ids[r + 'V'] };
      }),
    );
    const held = await Promise.all(
      contracts.map(async (c) => {
        const [cash, units, approved] = await Promise.all([
          balance(USDC.sac, c.id),
          balance(share.sac, c.id),
          freezable ? null : desk.isAllowlisted(c.id),
        ]);
        return { ...c, cash: cash ?? 0n, units: units ?? 0n, frozen: false, approved, sealed: undefined };
      }),
    );
    return [...rows, ...held];
  }, [version, who.seller.address, share.sac, contracts.map((c) => c.id).join()]);

  const none = <span className="text-muted-foreground">none</span>;
  return (
    <section aria-labelledby="ledger-h" aria-busy={loading} className="mt-16">
      <SectionHead id="ledger-h" title="Balances on testnet">
        {share.code} is a test {freezable ? 'share issued for this demo' : 'token with no value'}.
      </SectionHead>
      <Failure error={error} />
      <Records label="Balances on testnet" columns={[{ name: 'Account' }, { name: 'USDC', right: true }, { name: share.code, right: true }]}>
        {data?.map((r) => (
          <Rec key={r.id} data-contract={r.id.startsWith('C') ? '' : undefined} className={r.id.startsWith('C') ? 'bg-muted/40' : undefined}>
            <Cell>
              <div className="grid min-w-0 gap-1">
                <span className="flex flex-wrap items-center gap-2 font-medium">
                  {r.name} {r.frozen && <Chip tone="bad">Frozen</Chip>}
                </span>
                <Account id={r.id} />
                {r.approved !== null && (
                  <span className="text-[13px] text-muted-foreground">{r.approved ? 'On the issuer’s allowlist' : r.id.startsWith('C') ? 'Holds no shares, by design' : 'Not approved yet'}</span>
                )}
                {r.sealed && BigInt(r.sealed) > 0n && (
                  <span className="text-[13px] text-muted-foreground">Sealed: {fmt(BigInt(r.sealed))} USDC, readable with this account’s key</span>
                )}
              </div>
            </Cell>
            <Cell label="USDC" right>
              {r.cash === null ? none : cents(r.cash)}
            </Cell>
            <Cell label={share.code} right>
              {r.units === null ? none : cents(r.units, share.decimals)}
            </Cell>
          </Rec>
        ))}
      </Records>
      {!data && !error && <p className="mt-4 text-sm text-muted-foreground">Reading balances.</p>}
      <Button variant="outline" className="mt-4 h-11" onClick={() => void reload()} disabled={loading}>
        Refresh
      </Button>
    </section>
  );
}

/** What the finished repo did to the seller, read from the contract. */
function Receipt({ id, share }: { id: bigint; share: desk.Share }) {
  const { data, error } = useLoad(() => desk.getRepo(id), [id]);
  if (error) return <Failure error={error} />;
  if (!data) return <Note>Reading the finished repo.</Note>;
  return (
    <Ticket title="You got the cash, then the same shares" aria-label="Outcome of the repo" data-outcome>
      <dl className="grid gap-3">
        <Row label="You sold">
          {fmt(data.units, share.decimals)} {share.code}
        </Row>
        <Row label="You got at once">{fmt(data.cash)} USDC</Row>
        <Row label="You paid to get them back">{fmt(data.owed)} USDC</Row>
        <Row label="The cash cost you" strong>
          {fmt(data.owed - data.cash)} USDC
        </Row>
      </dl>
      <p className="text-sm leading-6 text-muted-foreground">
        Repo #{String(id)}, read from the contract. All {fmt(data.units, share.decimals)} shares are back in your account.
      </p>
    </Ticket>
  );
}

function Preview({ step, ctx, attempt }: { step: Step; ctx: Ctx; attempt: number }) {
  const { data, error, loading } = useLoad(() => step.preview(ctx), [step, ctx.who.seller.address, attempt]);
  return (
    <div className="grid gap-2">
      <p className="text-sm font-medium">What this moves</p>
      {loading && !data ? <p className="text-sm text-muted-foreground">Reading the contract.</p> : data && <Moves moves={data} />}
      <Failure error={error} />
    </div>
  );
}

const small = 'max-w-[68ch] text-[15px] leading-6 text-muted-foreground';

export function TryIt({ run }: { run?: string }) {
  if (!DEPLOYMENT)
    return (
      <Note tone="bad" role="alert" className="mt-12">
        {LOAD_ERROR}
      </Note>
    );
  const kind = run as Kind;
  if (!(kind in RUNS) || !offered(kind))
    return (
      <>
        <PageHead title="Play a whole sale and buy back on testnet">
          You play every party with throwaway keys. No wallet needed, test assets only. Each run sends real testnet transactions.
        </PageHead>
        <div className="mt-10">
          <Records label="Runs" columns={[{ name: 'Run' }, { name: 'Steps', right: true }, { name: '' }]}>
            {(Object.keys(RUNS) as Kind[]).filter(offered).map((k) => (
              <Rec key={k} className="md:h-[88px]">
                <Cell>
                  <div className="grid max-w-[72ch] gap-1">
                    <span className="flex flex-wrap items-center gap-2 text-base font-semibold">
                      {RUNS[k].label} {k === 'spiko' && <Chip tone="good">Start here</Chip>}
                    </span>
                    <span className="text-sm leading-6 text-muted-foreground">{RUNS[k].blurb}</span>
                  </div>
                </Cell>
                <Cell label="Steps" right>
                  {RUNS[k].steps.length}
                </Cell>
                <Cell className="md:w-32 md:text-right max-md:pt-3">
                  <Button asChild variant="outline" className="h-11 max-md:w-full md:ml-auto">
                    <Link to={'/try/' + k} aria-label={'Play ' + RUNS[k].label}>
                      Play
                    </Link>
                  </Button>
                </Cell>
              </Rec>
            ))}
          </Records>
        </div>
      </>
    );
  return (
    <>
      <div className="-mb-4 pt-8 sm:-mb-8">
        <Link to="/try" className="inline-flex h-11 items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft aria-hidden="true" className="size-4" />
          All runs
        </Link>
      </div>
      <PageHead title={RUNS[kind].label}>{RUNS[kind].blurb}</PageHead>
      {kind !== 'classic' && (
      <div className="grid gap-3 border-b py-8">
          <p className={small}>
            This token is our own testnet deployment of <Out href="https://github.com/spiko-tech/stellar-contracts">Spiko's public source</Out>, unmodified. It has no value. Spiko has not reviewed or endorsed this app.{' '}
            <Account id={DEPLOYMENT.spikoToken} />
          </p>
        {kind === 'sealed' && (
          <p className={small}>
            Here the cash moves on{' '}
            <Out href="https://github.com/OpenZeppelin/stellar-contracts/tree/bb10b0a51dd331e6cacb6adf7bf87b706e413a12/packages/confidential">OpenZeppelin’s confidential token</Out>
            . Amounts are not published in readable form. Both parties and the auditor they name can read them. OpenZeppelin states that its proofs carry no full zero-knowledge guarantee, so treat this as amounts kept off the public record, not as secrecy against analysis. Accounts, dates, share counts, and USDC moved in or out stay public.
          </p>
        )}
        {kind === 'treasury' && (
          <p className={small}>
            A treasury should not hand its full key to whoever posts offers. Here the lender is an account contract. Its owner can do anything. A second key can post offers inside the owner’s limits, deliver shares that a seller has paid for, and nothing else. The issuer allowlists the treasury account, as it would any holder, and not the desk or the key.
          </p>
        )}
      </div>
      )}
      <Runner key={kind} spec={RUNS[kind]} />
    </>
  );
}

function Runner({ spec }: { spec: RunSpec }) {
  const { steps: STEPS, roles, store } = spec;
  const [run, setRun] = useState(() => restore(store, roles));
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<{ message: string; hash?: string } | null>(null);
  const [hashes, setHashes] = useState<string[]>([]);
  const [version, setVersion] = useState(0);
  const share = useLoad(spec.share, []);
  const latest = useRef(run);
  /** Saved at once and not in an effect: a step can land after the page was left. */
  function keep(next: Saved) {
    latest.current = next;
    sessionStorage.setItem(store, JSON.stringify(next));
    setRun(next);
  }
  const left = useRef(false);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  const who = Object.fromEntries(roles.map((r) => [r, keypairSigner(run.keys[r], NAMES[r])])) as Record<Role, Signer>;
  const at = run.done.length;
  // on a phone the ticket stands above the steps: keep the current one in view while it plays
  useEffect(() => {
    if (playing) document.querySelector('[data-now]')?.scrollIntoView({ block: 'nearest' });
  }, [playing, at]);
  const ctx: Ctx | null = share.data ? { who, share: share.data, lot: spec.lot(share.data), ids: { ...run.ids } } : null;

  async function go(step: Step, ctx: Ctx): Promise<boolean> {
    setError(null);
    setHashes([]);
    const got: string[] = [];
    try {
      setBusy('Preparing');
      const result = await step.run(
        ctx,
        (stage) =>
          setBusy(
            stage === 'pending' ? 'Waiting for the ledger to confirm' : stage === 'signing' ? 'Signing' : 'Preparing',
          ),
        (h) => {
          if (h) {
            got.push(h);
            setHashes([...got]);
          }
        },
      );
      keep({ ...latest.current, ids: { ...ctx.ids }, done: [...latest.current.done, { hashes: got, result }] });
      setHashes([]);
      return true;
    } catch (e) {
      // keys and balances of the calls that did land
      keep({ ...latest.current, ids: { ...ctx.ids } });
      setError(toError(e));
      return false;
    } finally {
      setBusy('');
      setVersion((v) => v + 1);
    }
  }

  /** Every step that is left, in order. Stops at the first one that fails, or when the page is left. */
  async function play() {
    if (!ctx) return;
    setPlaying(true);
    for (const step of STEPS.slice(at)) if (!(await go(step, ctx)) || left.current) break;
    setPlaying(false);
  }

  function startOver() {
    keep(fresh(roles));
    setError(null);
    setHashes([]);
  }

  if (!ctx)
    return (
      <div className="mt-10 grid gap-4 rounded-xl border bg-card p-6" aria-busy={share.loading}>
        {share.error ? (
          <>
            <Failure error={share.error} />
            <Button variant="outline" className="h-11 w-fit" onClick={() => void share.reload()}>
              Try again
            </Button>
          </>
        ) : (
          <p className="text-muted-foreground">Reading the token on testnet.</p>
        )}
      </div>
    );

  const locked = !!busy || playing;
  const step = STEPS[at];
  return (
    <>
      <div data-play className="mt-10 flex flex-wrap items-center gap-x-6 gap-y-3">
        {at < STEPS.length && (
          <>
            <Button size="lg" className="max-sm:w-full" onClick={() => void play()} disabled={locked}>
              {playing ? 'Playing step ' + (at + 1) + ' of ' + STEPS.length + '…' : at ? 'Play the rest' : 'Play every step'}
            </Button>
            <p role="status" className="max-w-[56ch] text-sm leading-6 text-muted-foreground">
              {playing
                ? 'Each transaction appears below as testnet confirms it.'
                : error
                  ? 'Stopped at step ' + (at + 1) + ' of ' + STEPS.length + '. The reason is below, and nothing after it ran.'
                  : 'Runs every step for you and stops if one fails. Or go step by step below.'}
            </p>
          </>
        )}
        {at > 0 && (
          <Button variant="ghost" className="h-11 sm:ml-auto" onClick={startOver} disabled={locked}>
            Start over
          </Button>
        )}
      </div>

      <div className="mt-10 grid items-start gap-x-16 gap-y-10 lg:grid-cols-[1fr_460px] lg:grid-rows-[auto_1fr]">
        {step ? (
          <Ticket
            data-now
            className="lg:sticky lg:top-24 lg:col-start-2 lg:row-start-1"
            title={step.title}
            status={<span className="text-sm whitespace-nowrap text-muted-foreground tabular-nums">Step {at + 1} of {STEPS.length}</span>}
          >
            <p className="text-[15px] leading-6">{step.why}</p>
            {!playing && <Preview step={step} ctx={ctx} attempt={version} />}
            <div className="grid gap-2">
              <Button size="lg" data-primary className="w-full" onClick={() => void go(step, ctx)} disabled={locked}>
                {busy ? busy + '…' : step.action}
              </Button>
              <p className="text-center text-sm text-muted-foreground">
                {step.signer === 'no signature' ? 'No signature needed' : 'Signed by: ' + step.signer}
              </p>
            </div>
            <p role="status" className="flex flex-wrap gap-x-4 gap-y-1 empty:hidden">
              {hashes.map((h) => (
                <TxLink key={h} hash={h} />
              ))}
            </p>
            <Failure error={error} />
          </Ticket>
        ) : (
          <Ticket data-now className="lg:sticky lg:top-24 lg:col-start-2 lg:row-start-1" title="Done" status={<Chip tone="good">Finished</Chip>}>
            <p className="text-[15px] leading-6">{spec.done}</p>
            <div className="grid gap-2">
              {spec === RUNS.sealed || spec === RUNS.roll ? (
                // the Desk page lists the trades of the first desk only
                <Button asChild size="lg" data-primary className="w-full">
                  <a href={'https://stellar.expert/explorer/testnet/contract/' + spec.contracts(run.ids)[0].id} target="_blank" rel="noreferrer">
                    {spec === RUNS.roll ? 'See these trades on the explorer' : 'Open the repo contract'}
                  </a>
                </Button>
              ) : (
                <Button asChild size="lg" data-primary className="w-full">
                  <Link to="/desk/repos">See these trades on the desk</Link>
                </Button>
              )}
              <Button variant="outline" size="lg" className="w-full" onClick={startOver}>
                Run it again
              </Button>
            </div>
          </Ticket>
        )}
        <ol data-steps aria-label="Steps" className="lg:col-start-1 lg:row-span-2 lg:row-start-1">
          {STEPS.map((s, i) => {
            const done = run.done[i];
            return (
              <StepItem
                key={i}
                n={i + 1}
                state={done ? 'done' : i === at ? 'now' : 'later'}
                last={i === STEPS.length - 1}
                title={
                  <>
                    {s.title}
                    {done && (
                      <span className="ml-2 align-middle">
                        <Chip tone="good">{done.hashes.length ? 'Confirmed' : 'Done'}</Chip>
                      </span>
                    )}
                  </>
                }
              >
                {done && (
                  <p className="mt-1 text-sm leading-6 text-muted-foreground">
                    {done.result}{' '}
                    <span className="inline-flex flex-wrap gap-x-3">
                      {done.hashes.map((h) => (
                        <TxLink key={h} hash={h} />
                      ))}
                    </span>
                  </p>
                )}
              </StepItem>
            );
          })}
        </ol>
        {(at === STEPS.length && (spec === RUNS.spiko || spec === RUNS.treasury)) || spec === RUNS.sealed ? (
          <div className="grid gap-6 lg:col-start-2 lg:row-start-2">
            {at === STEPS.length && (spec === RUNS.spiko || spec === RUNS.treasury) && <Receipt id={BigInt(run.ids.repo)} share={ctx.share} />}
            {spec === RUNS.sealed && <Readers ids={run.ids} share={ctx.share} />}
          </div>
        ) : null}
      </div>
      <Ledger spec={spec} who={who} share={ctx.share} ids={run.ids} version={version} />
    </>
  );
}
