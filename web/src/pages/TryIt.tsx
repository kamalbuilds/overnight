import { useEffect, useState } from 'react';
import { Keypair } from '@stellar/stellar-sdk';
import { DEPLOYMENT, USDC } from '../config.ts';
import {
  balance,
  buyWithXlm,
  friendbot,
  keypairSigner,
  quoteBuy,
  trust,
  view,
  addr,
  type Progress,
  type Signer,
} from '../lib/chain.ts';
import * as desk from '../lib/desk.ts';
import { UNIT, bondFor, cashFor, contractPrice, fmt, pct, plain } from '../lib/format.ts';
import { Account, Failure, Moves, TxLink, toError, useLoad, type Move } from '../ui.tsx';

const ROLES = ['seller', 'lenderA', 'lenderB', 'supplier'] as const;
type Role = (typeof ROLES)[number];
const NAMES: Record<Role, string> = {
  seller: 'You (seller)',
  lenderA: 'Lender A',
  lenderB: 'Lender B',
  supplier: 'Your supplier',
};

type Done = { hashes: string[]; result: string };
type Saved = { keys: Record<Role, string>; done: Done[]; ids: Record<string, string> };

/** one test USDC per whole share */
const PRICE_PER_SHARE = UNIT;
const priceOf = (share: desk.Share) => contractPrice(PRICE_PER_SHARE, share.decimals);
const RATE = 500;
const BOND = 500;
const STORE = 'overnight.try.v1';

function fresh(): Saved {
  const keys = Object.fromEntries(ROLES.map((r) => [r, Keypair.random().secret()])) as Record<Role, string>;
  return { keys, done: [], ids: {} };
}
function restore(): Saved {
  try {
    const s = JSON.parse(sessionStorage.getItem(STORE) ?? '') as Saved;
    if (s.keys?.seller) return s;
  } catch {
    /* no saved run in this tab */
  }
  return fresh();
}

type Ctx = {
  who: Record<Role, Signer>;
  share: desk.Share;
  /** shares per trade */
  lot: bigint;
  ids: Record<string, string>;
};
type Step = {
  title: string;
  why: string;
  signer: string;
  action: string;
  preview: (c: Ctx) => Promise<Move[]>;
  run: (c: Ctx, progress: Progress, sent: (hash: string | null) => void) => Promise<string>;
};

const usdc = (v: bigint) => `${fmt(v)} test USDC`;
const shares = (c: Ctx, v: bigint) => `${fmt(v, c.share.decimals)} ${c.share.code} (test share)`;
const bal = async (token: string, who: string) => (await balance(token, who)) ?? 0n;

/** Buys from the testnet DEX only what the account is short of. */
async function topUp(s: Signer, target: bigint, p: Progress, sent: (h: string | null) => void) {
  const short = target - (await bal(USDC.sac, s.address));
  if (short <= 0n) return 0n;
  sent((await buyWithXlm(s, USDC.code, USDC.issuer, plain(short), p)).hash);
  return short;
}
async function dexMove(s: Signer, name: string, target: bigint): Promise<Move[]> {
  const short = target - (await bal(USDC.sac, s.address));
  if (short <= 0n) return [{ kind: 'flag', what: `${name} already holds ${usdc(target)}. Nothing to buy.` }];
  const q = await quoteBuy(USDC.code, USDC.issuer, plain(short));
  return [
    { kind: 'xlm', what: `about ${q.xlm.toFixed(2)} test XLM (at most 5% more)`, from: name, to: 'testnet DEX' },
    { kind: 'cash', what: usdc(short), from: 'testnet DEX', to: name },
  ];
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

const STEPS: Step[] = [
  {
    title: 'Create four testnet accounts',
    why: 'Throwaway keys made in this tab. They never leave it and hold nothing of value.',
    signer: 'no signature',
    action: 'Create and fund',
    preview: async () =>
      ROLES.map((r) => ({ kind: 'xlm' as const, what: '10,000 test XLM', from: 'friendbot faucet', to: NAMES[r] })),
    run: async (c, _p, sent) => {
      for (const r of ROLES) sent(await friendbot(c.who[r].address));
      return 'Four accounts funded.';
    },
  },
  {
    title: 'Open trustlines and get approved by the test fund',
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
      for (const r of ROLES) {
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

function Ledger({ who, share, version }: { who: Record<Role, Signer>; share: desk.Share; version: number }) {
  const { data, error, loading, reload } = useLoad(async () => {
    const rows = await Promise.all(
      ROLES.map(async (r) => {
        const a = who[r].address;
        const [cash, units] = await Promise.all([balance(USDC.sac, a), balance(share.sac, a)]);
        const frozen = units !== null && units > 0n && !(await view<boolean>(share.sac, 'authorized', [addr(a)]));
        return { name: NAMES[r], id: a, cash, units, frozen };
      }),
    );
    const c = DEPLOYMENT!.desk;
    const [cash, units] = await Promise.all([balance(USDC.sac, c), balance(share.sac, c)]);
    return [...rows, { name: 'Desk contract', id: c, cash: cash ?? 0n, units: units ?? 0n, frozen: false }];
  }, [version, who.seller.address, share.sac]);

  return (
    <aside className="panel ledger" aria-labelledby="ledger-h" aria-busy={loading}>
      <h2 id="ledger-h">Balances on testnet</h2>
      <Failure error={error} />
      <table>
        <thead>
          <tr>
            <th scope="col">Account</th>
            <th scope="col" className="num">
              USDC
            </th>
            <th scope="col" className="num">
              {share.code}
            </th>
          </tr>
        </thead>
        <tbody>
          {data?.map((r) => (
            <tr key={r.id} className={r.id.startsWith('C') ? 'contract' : undefined}>
              <th scope="row">
                {r.name} {r.frozen && <span className="chip bad">Frozen</span>}
                <Account id={r.id} />
              </th>
              <td className="num">{r.cash === null ? <span className="muted">none</span> : fmt(r.cash)}</td>
              <td className="num">{r.units === null ? <span className="muted">none</span> : fmt(r.units, share.decimals)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {!data && !error && <p className="muted">Reading balances.</p>}
      <p className="muted">
        {share.code} is a test share issued for this demo.{' '}
        <button className="link" onClick={() => void reload()} disabled={loading}>
          Refresh
        </button>
      </p>
    </aside>
  );
}

function Preview({ step, ctx, attempt }: { step: Step; ctx: Ctx; attempt: number }) {
  const { data, error, loading } = useLoad(() => step.preview(ctx), [step, ctx.who.seller.address, attempt]);
  return (
    <>
      <p className="label">What this moves</p>
      {loading && !data ? <p className="muted">Reading the contract.</p> : data && <Moves moves={data} />}
      <Failure error={error} />
    </>
  );
}

export function TryIt() {
  const [run, setRun] = useState(restore);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState<{ message: string; hash?: string } | null>(null);
  const [hashes, setHashes] = useState<string[]>([]);
  const [version, setVersion] = useState(0);
  const share = useLoad(() => desk.getShare(), []);
  useEffect(() => sessionStorage.setItem(STORE, JSON.stringify(run)), [run]);

  const who = Object.fromEntries(ROLES.map((r) => [r, keypairSigner(run.keys[r], NAMES[r])])) as Record<Role, Signer>;
  const at = run.done.length;

  if (!DEPLOYMENT)
    return <p className="panel failure">The contracts are not deployed to testnet yet, so there is nothing to try.</p>;
  if (!share.data)
    return (
      <div className="panel" aria-busy={share.loading}>
        {share.error ? (
          <>
            <Failure error={share.error} />
            <button className="btn" onClick={() => void share.reload()}>
              Try again
            </button>
          </>
        ) : (
          <p className="muted">Reading the test fund on testnet.</p>
        )}
      </div>
    );

  const s = share.data;
  const five = 500n * 10n ** BigInt(s.decimals);
  const lot = s.grant < five ? s.grant : five;
  const ctx: Ctx = { who, share: s, lot, ids: { ...run.ids } };

  async function go(step: Step) {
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
      setRun((prev) => ({ ...prev, ids: ctx.ids, done: [...prev.done, { hashes: got, result }] }));
      setHashes([]);
    } catch (e) {
      setError(toError(e));
    } finally {
      setBusy('');
      setVersion((v) => v + 1);
    }
  }

  function startOver() {
    setRun(fresh());
    setError(null);
    setHashes([]);
  }

  return (
    <>
      <div className="title">
        <h1>One repo, start to finish, on testnet</h1>
        <p>
          No wallet needed. You play every party with throwaway keys. Test assets only.{' '}
          {at > 0 && (
            <button className="link" onClick={startOver} disabled={!!busy}>
              Start over
            </button>
          )}
        </p>
      </div>
      <div className="split">
        <ol className="steps">
          {STEPS.map((step, i) => {
            const done = run.done[i];
            const state = done ? 'done' : i === at ? 'now' : 'later';
            return (
              <li key={i} className={state} aria-current={state === 'now' ? 'step' : undefined}>
                <h2>
                  <span className="n">{i + 1}</span>
                  {step.title}
                  {done && <span className="chip ok">Confirmed</span>}
                </h2>
                {done && (
                  <p>
                    {done.result}{' '}
                    {done.hashes.map((h) => (
                      <TxLink key={h} hash={h} />
                    ))}
                  </p>
                )}
                {state === 'now' && (
                  <div className="ticket">
                    <p>{step.why}</p>
                    <Preview step={step} ctx={ctx} attempt={version} />
                    <p className="actions">
                      <button className="btn primary" onClick={() => void go(step)} disabled={!!busy}>
                        {busy ? `${busy}…` : step.action}
                      </button>
                      <span className="muted">Signed by: {step.signer}</span>
                    </p>
                    <p role="status">
                      {hashes.map((h) => (
                        <TxLink key={h} hash={h} />
                      ))}
                    </p>
                    <Failure error={error} />
                  </div>
                )}
              </li>
            );
          })}
          {at === STEPS.length && (
            <li className="now">
              <h2>Done</h2>
              <p>
                You sold, paid a third party, bought back, rolled, and were paid the bond when the lender failed. The
                contract held no share at any point.
              </p>
              <p className="actions">
                <a className="btn primary" href="#/desk">
                  See these trades on the desk
                </a>
                <button className="btn" onClick={startOver}>
                  Run it again
                </button>
              </p>
            </li>
          )}
        </ol>
        <Ledger who={who} share={s} version={version} />
      </div>
    </>
  );
}
