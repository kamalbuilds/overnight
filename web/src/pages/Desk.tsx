import { useEffect, useRef, useState, type ComponentProps, type FormEvent } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Cover } from '../components/Cover.tsx';
import { Cell, Chip, Field, Figure, Note, PageHead, Rec, Records, Row, Status, Ticket, control } from '../components/site.tsx';
import { TokenMark } from '../components/Token.tsx';
import { TableCell, TableRow } from '@/components/ui/table';
import { DEPLOYMENT, LOAD_ERROR, USDC } from '../config.ts';
import { Asset } from '@stellar/stellar-sdk';
import { addr, balance, friendbot, openingTx, pushSigned, u64, view, type Progress, type Sent, type Signer } from '../lib/chain.ts';
import { walletOps } from '../lib/fund.ts';
import * as desk from '../lib/desk.ts';
import { checkPayee } from '../lib/payee.ts';
import { cashOnOffer, listedFor, nextStep, reposOf, rollPayment, rollTargets } from '../lib/repos.ts';
import { bondFor, cashFor, contractPrice, duration, fmt, interest, parseAmount, pct, perShare, repoHashes, scale, sellable, UNIT } from '../lib/format.ts';
import { calendar, quoteSheet, repoSheet, termSheet, type Sheet } from '../lib/terms.ts';
import { connectWallet, disconnectWallet } from '../lib/wallet.ts';
import { Link } from '../router.tsx';
import { Account, Failure, Moves, TxLink, save, toError, useLoad, type Move } from '../ui.tsx';

/** A whole number of days or hours in words; anything else falls back to the countdown form. */
const plain = (secs: number) => {
  const [n, unit] = secs % 86_400 === 0 ? [secs / 86_400, 'day'] : secs % 3_600 === 0 ? [secs / 3_600, 'hour'] : [0, ''];
  return n ? `${n} ${unit}${n === 1 ? '' : 's'}` : duration(secs);
};

type Ask = {
  title: string;
  moves: Move[];
  run: (p: Progress, payTo: string) => Promise<Sent>;
  /** a sale: its terms as a file, as a quote before signing and as the repo afterwards */
  sheet?: (sent?: Sent) => Promise<Sheet>;
  /** a sale: the cash goes to the seller unless they name another account, and `moves` then says where */
  payee?: { seller: string; moves: (to: string) => Move[] };
  /** a sale: lets the seller weigh price plus bond against their own value of the lot */
  cover?: ComponentProps<typeof Cover>;
  /** a roll: the offers it can go into, and the one this ask is for */
  pick?: { value: string; options: { id: string; text: string }[]; change: (id: string) => void };
};
type Fail = { message: string; hash?: string } | null;

const saveTerms = (s: Sheet) =>
  save(`overnight-testnet-${s.repoId === undefined ? `offer-${s.offerId}` : `repo-${s.repoId}`}-terms.txt`, termSheet(s, new Date()), 'text/plain');
const saveCalendar = (s: Sheet) => save(`overnight-testnet-repo-${s.repoId}.ics`, calendar(s, new Date()), 'text/calendar');

/** The sheet of a repo that exists, with the transaction that opened it when one is known. */
async function sheetOf(r: desk.Repo, share: desk.Asset, opened?: string): Promise<Sheet> {
  const recorded = repoHashes(DEPLOYMENT!.steps, r.id);
  const hash = opened ?? recorded.sell ?? (await openingTx(DEPLOYMENT!.desk, r.id, r.opened_at));
  return repoSheet(r, share, DEPLOYMENT!.desk, desk.STATUS[r.status], hash ? [{ what: 'Opening transaction', hash }] : []);
}

async function loadBook() {
  const [offers, repos] = await Promise.all([desk.allOffers(), desk.allRepos()]);
  const open = repos.filter((r) => r.status === 0 || r.status === desk.RETURNING);
  const owed = new Map(await Promise.all(open.map(async (r) => [r.id, await desk.getOwed(r.id)] as const)));
  const assets = new Map(
    await Promise.all([...new Set([...offers, ...repos].map((x) => x.asset))].map(async (a) => [a, await desk.getAsset(a)] as const)),
  );
  return { offers: offers.filter((o) => o.units_left > 0n).reverse(), repos: repos.reverse(), owed, assets };
}

/** Test USDC a connected wallet is topped up to, bought with test XLM on the testnet DEX, so it can pay interest and post an offer. */
const TEST_USDC = 50n * UNIT;

async function loadMe(me: string, share: desk.Share) {
  const [cash, units, credit, onboarded, spiko, spikoUnits, claimed] = await Promise.all([
    balance(USDC.sac, me),
    balance(share.sac, me),
    desk.getCredit(me),
    desk.isOnboarded(me),
    desk.getAsset(DEPLOYMENT!.spikoToken),
    balance(DEPLOYMENT!.spikoToken, me),
    desk.hasClaimed(me),
  ]);
  const frozen = onboarded && !(await view<boolean>(share.sac, 'authorized', [addr(me)]));
  return { cash, units, credit, onboarded, frozen, spiko, spikoUnits, claimed };
}


/** The last screen before a wallet prompt: what moves, then sign. */
function Confirm({ ask, close }: { ask: Ask; close: (changed: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState('');
  const [sent, setSent] = useState<Sent | null>(null);
  const hash = sent?.hash ?? '';
  const [error, setError] = useState<Fail>(null);
  const seller = ask.payee?.seller ?? '';
  const [payTo, setPayTo] = useState(seller);
  const to = payTo.trim();
  /** '' when `to` can be paid, else why not; null while the chain is asked */
  const [refusal, setRefusal] = useState<string | null>('');
  useEffect(() => {
    let stale = false;
    setRefusal(to === seller ? '' : null);
    if (to !== seller)
      checkPayee(to, seller, async (who) => (await balance(USDC.sac, who)) !== null && (await view<boolean>(USDC.sac, 'authorized', [addr(who)]))).then(
        () => !stale && setRefusal(''),
        (e) => !stale && setRefusal(toError(e).message),
      );
    return () => {
      stale = true;
    };
  }, [to, seller]);
  useEffect(() => {
    ref.current?.showModal();
    // focus the first button, not the valuation input, so a phone does not open its keyboard over the sale
    ref.current?.querySelector('button')?.focus();
  }, []);

  async function download(write: (s: Sheet) => void) {
    try {
      write(await ask.sheet!(sent ?? undefined));
    } catch (e) {
      setError(toError(e));
    }
  }

  async function sign() {
    setError(null);
    setBusy('Preparing');
    try {
      const r = await ask.run(
        (stage) => setBusy(stage === 'pending' ? 'Waiting for the ledger' : stage === 'signing' ? 'Check your wallet' : 'Preparing'),
        to,
      );
      setSent(r);
    } catch (e) {
      setError(toError(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <dialog
      ref={ref}
      onClose={() => close(!!hash || !!error?.hash)}
      aria-labelledby="confirm-h"
      className="m-auto w-[min(calc(100vw-32px),480px)] rounded-2xl border bg-card p-0 text-card-foreground shadow-[0_24px_64px_-16px_rgb(16_24_40/0.3)] backdrop:bg-foreground/40"
    >
      <div className="border-b px-6 py-4">
        <h2 id="confirm-h" className="text-[17px] font-semibold tracking-[-0.01em]">
          {ask.title}
        </h2>
      </div>
      <div className="grid grid-cols-1 gap-5 p-6">
        {ask.pick && !hash && (
          <Field label="Roll into offer">
            <select
              className={control}
              value={ask.pick.value}
              disabled={!!busy}
              onChange={(e) => {
                setError(null);
                ask.pick!.change(e.target.value);
              }}
            >
              {ask.pick.options.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.text}
                </option>
              ))}
            </select>
          </Field>
        )}
        <div className="grid grid-cols-1 gap-2">
          <p className="text-sm text-muted-foreground">What this moves</p>
          <Moves moves={ask.payee && to !== seller && refusal === '' ? ask.payee.moves(to) : ask.moves} />
        </div>
        {ask.payee && (
          <div className="grid grid-cols-1 gap-2">
            {!hash && (
              <Field label="Send the cash to">
                <input
                  className={cn(control, 'font-mono text-[13px]!')}
                  value={payTo}
                  onChange={(e) => setPayTo(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  disabled={!!busy}
                />
              </Field>
            )}
            {refusal ? (
              <Note tone="bad" role="alert">
                {refusal}
              </Note>
            ) : (
              <p className="text-[13px] leading-5 text-muted-foreground" role="status" data-payee>
                {refusal === null ? (
                  'Checking that account on testnet.'
                ) : (
                  <>
                    {to === seller ? 'Your own wallet, ' : 'Another account, '}
                    <span className="font-mono break-all">{to}</span>
                  </>
                )}
              </p>
            )}
            {!hash && to !== seller && (
              <Button variant="outline" className="h-11 justify-self-start" onClick={() => setPayTo(seller)} disabled={!!busy}>
                Use my wallet
              </Button>
            )}
          </div>
        )}
        {ask.cover && !hash && <Cover {...ask.cover} />}
        <Failure error={error} />
        {hash && (
          <Note tone="good" role="status">
            Confirmed on testnet. <TxLink hash={hash} />
          </Note>
        )}
        <div className="grid gap-3">
          {ask.sheet && (
            <div className="flex flex-wrap gap-3 [&>button]:flex-1">
              <Button variant="outline" className="h-11" onClick={() => void download(saveTerms)} disabled={!!busy}>
                Download terms
              </Button>
              {hash && (
                <Button variant="outline" className="h-11" onClick={() => void download(saveCalendar)}>
                  Add deadlines to calendar
                </Button>
              )}
            </div>
          )}
          {!hash && (
            <Button size="lg" className="w-full" onClick={() => void sign()} disabled={!!busy || refusal !== ''}>
              {busy ? `${busy}…` : 'Sign in wallet'}
            </Button>
          )}
          <Button variant="outline" size="lg" className="w-full" onClick={() => ref.current?.close()} disabled={!!busy}>
            {hash ? 'Close' : 'Cancel'}
          </Button>
        </div>
      </div>
    </dialog>
  );
}

const FIELDS = [
  ['units', 'Shares wanted', '1000'],
  ['min', 'Smallest fill', '100'],
  ['price', 'USDC per share', '1.00'],
  ['rate', 'Rate, % a year', '5'],
  ['term', 'Term, hours (1 to 720)', '24'],
  ['grace', 'Grace, hours (1 to 72)', '2'],
  ['bond', 'Bond, % of cash (up to 50)', '5'],
  ['life', 'Offer valid, hours (up to 168)', '24'],
] as const;

function PostForm({ me, share, ask, connect, busy }: { me: Signer | null; share: desk.Share; ask: (a: Ask) => void; connect: () => void; busy: string }) {
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(FIELDS.map((f) => [f[0], f[2]])));
  const [error, setError] = useState<Fail>(null);
  const [signed, setSigned] = useState(false);
  const [token, setToken] = useState('');
  const [windowHours, setWindowHours] = useState('24');

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!me) return;
    setError(null);
    try {
      const num = (k: string, lo: number, hi: number, label: string) => {
        const n = Number(v[k]);
        if (!(n >= lo && n <= hi)) throw new Error(`${label} must be between ${lo} and ${hi}.`);
        return n;
      };
      const a = signed ? await desk.getAsset(token.trim()) : share;
      const deliverySecs = Math.round(Number(windowHours) * 3600);
      if (signed && !(deliverySecs >= 3600 && deliverySecs <= 259_200))
        throw new Error('Delivery window must be between 1 and 72 hours.');
      const terms: desk.OfferTerms = {
        asset: a.sac,
        units: parseAmount(v.units, a.decimals),
        min_units: parseAmount(v.min, a.decimals),
        price: contractPrice(parseAmount(v.price), a.decimals),
        rate_bps: Math.round(num('rate', 0, 100, 'Rate') * 100),
        term_secs: Math.round(num('term', 1, 720, 'Term') * 3600),
        grace_secs: Math.round(num('grace', 1, 72, 'Grace') * 3600),
        bond_bps: Math.round(num('bond', 0.01, 50, 'Bond') * 100),
        // a little inside the 7 day limit, so ledger clock drift cannot push it over
        life_secs: Math.min(Math.round(num('life', 0.1, 168, 'Offer life') * 3600), 604_500),
      };
      if (terms.price <= 0n) throw new Error('Price must be above zero.');
      if (terms.min_units <= 0n || terms.min_units > terms.units)
        throw new Error('Smallest fill must be above zero and no larger than the shares wanted.');
      const cash = cashFor(terms.units, terms.price);
      const bond = bondFor(cash, terms.bond_bps);
      const have = (await balance(USDC.sac, me.address)) ?? 0n;
      if (have < cash + bond)
        throw new Error(`Not enough USDC. This offer needs ${fmt(cash + bond)} and you hold ${fmt(have)}.`);
      ask({
        title: 'Post offer',
        moves: [
          { kind: 'cash', what: `${fmt(cash)} test USDC`, from: 'your wallet', to: 'contract' },
          { kind: 'cash', what: `${fmt(bond)} test USDC bond`, from: 'your wallet', to: 'contract' },
          {
            kind: 'flag',
            what: signed
              ? `No allowance. You must sign the return of up to ${fmt(terms.units, a.decimals)} ${a.code} within ${duration(deliverySecs)} of a request, or lose the bond`
              : `Allows the contract to move ${fmt(terms.units, a.decimals)} ${a.code} from you at buy back`,
          },
        ],
        run: (p) => (signed ? desk.postSignedOffer(me, terms, deliverySecs, p) : desk.postOffer(me, terms, p)),
      });
    } catch (err) {
      setError(toError(err));
    }
  }

  // the cash and the bond this offer locks, as the fields stand now
  let lock: { cash: bigint; bond: bigint } | null = null;
  try {
    const cash = cashFor(parseAmount(v.units, share.decimals), contractPrice(parseAmount(v.price), share.decimals));
    lock = { cash, bond: bondFor(cash, Math.round(Number(v.bond) * 100)) };
  } catch {
    // half typed: no consequence to show yet
  }

  return (
    <Ticket title="Lend: post an offer">
      <form className="grid gap-5" onSubmit={submit} aria-label="Post an offer">
        <fieldset disabled={!me} className="grid min-w-0 gap-5">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="How shares come back" className="sm:col-span-2">
            <select className={control} value={signed ? 'signed' : 'allowance'} onChange={(e) => setSigned(e.target.value === 'signed')}>
              <option value="allowance">Allowance ({share.code}, the test share)</option>
              <option value="signed">You sign the return (tokens with no allowance)</option>
            </select>
          </Field>
          {signed && (
            <>
              <Field label="Share token contract" className="sm:col-span-2">
                <input className={control} value={token} onChange={(e) => setToken(e.target.value)} placeholder="C…" required />
              </Field>
              <Field label="Delivery window, hours (1 to 72)">
                <input className={control} inputMode="decimal" value={windowHours} onChange={(e) => setWindowHours(e.target.value)} required />
              </Field>
            </>
          )}
          {signed && token.trim() !== '' && !DEPLOYMENT!.checkedSigned.includes(token.trim()) && (
            <Note tone="warn" role="alert" className="sm:col-span-2">
              This token has not been checked. A seller able to block its own account on it could stop your delivery and take
              your bond. Signed delivery is safe only where a holder cannot change its own right to receive and there is no
              holding cap.
            </Note>
          )}
          {signed && DEPLOYMENT!.checkedSigned.length > 0 && (
            <p className="text-sm text-muted-foreground sm:col-span-2">
              Checked tokens: {DEPLOYMENT!.checkedSigned.map((c) => <Account key={c} id={c} />)}
            </p>
          )}
          {FIELDS.map(([k, label]) => (
            <Field key={k} label={label}>
              <input className={control} inputMode="decimal" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} required />
            </Field>
          ))}
        </div>
        {lock && !signed && (
          <dl className="grid gap-2.5 border-t pt-5">
            <Row label="You lock as cash">{fmt(lock.cash)} USDC</Row>
            <Row label="You lock as a bond">{fmt(lock.bond)} USDC</Row>
            <Row label="You lock in total" strong>
              {fmt(lock.cash + lock.bond)} USDC
            </Row>
          </dl>
        )}
        </fieldset>
        <Failure error={error} />
        {me ? (
          <Button size="lg" className="w-full">
            Review offer
          </Button>
        ) : (
          <Button type="button" size="lg" className="w-full" onClick={connect} disabled={!!busy}>
            Connect wallet
          </Button>
        )}
      </form>
    </Ticket>
  );
}

const WORDS = [
  ['tUSTBL', "A test share on Spiko's own token contract, standing in for its USTBL T-Bill fund."],
  ['Bond', 'USDC the lender locks with the cash. The seller gets it if the shares are not returned.'],
  ['Repo', 'A sale with the buy back price fixed the same day. The lender owns the shares until then.'],
];

const TITLES = {
  offers: ['Offers', 'Cash that lenders have locked in the contract. Take one with your shares.'],
  lend: ['Lend', 'Lock USDC and a bond, name the price, the rate and the term. A seller takes it when it suits them.'],
  repos: ['Repos', 'Trades that are open or finished. Buy back, roll, deliver or claim a bond here.'],
};

export function Desk({ view: tab }: { view: keyof typeof TITLES }) {
  const [me, setMe] = useState<Signer | null>(null);
  const [asking, setAsking] = useState<Ask | null>(null);
  const [error, setError] = useState<Fail>(null);
  const [busy, setBusy] = useState('');
  const [repoLimit, setRepoLimit] = useState(10);
  const [onlyMine, setOnlyMine] = useState(false);
  const [pasted, setPasted] = useState('');
  const [now, setNow] = useState(() => Date.now() / 1000);
  const share = useLoad(() => desk.getShare(), []);
  const book = useLoad(loadBook, []);
  const mine = useLoad(
    async () => (me && share.data ? loadMe(me.address, share.data) : null),
    [me?.address, share.data?.sac],
  );

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now() / 1000), 1000);
    const poll = setInterval(() => void book.reload(), 30_000);
    return () => {
      clearInterval(clock);
      clearInterval(poll);
    };
  }, [book.reload]);


  if (!DEPLOYMENT)
    return (
      <Note tone="bad" role="alert">
        {LOAD_ERROR}
      </Note>
    );

  const s = share.data;
  const code = s?.code ?? 'shares';
  const asset = (sac: string) => book.data!.assets.get(sac)!;
  const qty = (v: bigint, sac: string) => `${fmt(v, asset(sac).decimals)} ${asset(sac).code}`;
  const offer = book.data?.offers.filter((x) => x.lender === DEPLOYMENT!.maker && x.term_secs === 259_200n && Number(x.expires_at) > now).at(-1);
  const lot = offer && 100n * scale(asset(offer.asset).decimals);
  const lent = offer && lot ? cashFor(lot, offer.price) : 0n;
  const sample = offer && { offer, cash: lent, bond: bondFor(lent, offer.bond_bps), earns: interest(lent, offer.rate_bps, offer.term_secs) };
  const you = (a: string) => (a === me?.address ? <Chip>you</Chip> : <Account id={a} />);

  async function guard(label: string, fn: () => Promise<void>) {
    setError(null);
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError(toError(e));
    } finally {
      setBusy('');
    }
  }

  const connect = () => guard('Connecting', async () => setMe(await connectWallet()));

  const setup = () =>
    guard('Setting up', async () => {
      await friendbot(me!.address);
      const have = { usdc: await balance(USDC.sac, me!.address), share: await balance(s!.sac, me!.address) };
      const ops = walletOps(me!.address, new Asset(USDC.code, USDC.issuer), new Asset(s!.code, s!.issuer), have, TEST_USDC);
      if (ops.length) await pushSigned(me!, ops, false);
      if (!(await desk.isOnboarded(me!.address))) await desk.testFund(me!, 'onboard');
      // allowlists the wallet on the Spiko test token and gives it shares, once per account
      if (!(await desk.hasClaimed(me!.address))) await desk.claim(me!);
      await mine.reload();
    });

  const sellInto = (o: desk.Offer) =>
    guard('Reading', async () => {
      const a = await desk.getAsset(o.asset);
      const show = (v: bigint) => fmt(v, a.decimals);
      const have = (await balance(a.sac, me!.address)) ?? 0n;
      const max = sellable(have, o.units_left, o.delivery === desk.SIGNED);
      const min = o.min_units < o.units_left ? o.min_units : o.units_left;
      if (max < min)
        throw new Error(`This offer takes at least ${show(min)} ${a.code} and your wallet can sell ${show(max)}. Set up for test assets gives a wallet test shares.`);
      const text = prompt(`Shares to sell (${show(min)} to ${show(max)})`, show(max).replace(/,/g, ''));
      if (text === null) return;
      const units = parseAmount(text, a.decimals);
      const fresh = await desk.getOffer(o.id);
      if (Date.now() / 1000 >= Number(fresh.expires_at)) throw new Error('This offer has expired.');
      if (o.delivery === desk.SIGNED && units >= have)
        throw new Error('Keep at least one smallest share unit in your wallet on a signed-delivery offer.');
      if (units > have) throw new Error(`You hold ${show(have)} ${a.code}, not ${show(units)}.`);
      const cash = cashFor(units, o.price);
      const moves = (to: string): Move[] => [
        { kind: 'share', what: `${show(units)} ${a.code}`, from: 'your wallet', to: 'the lender' },
        { kind: 'cash', what: `${fmt(cash)} test USDC`, from: 'contract', to },
        { kind: 'flag', what: `Buy back within ${plain(Number(o.term_secs))} at ${pct(o.rate_bps)} a year` },
        {
          kind: 'flag',
          what: `If the lender does not return your shares you end with ${fmt(desk.failedValue(perShare(o.price, a.decimals), o.bond_bps))} USDC per share`,
        },
      ];
      setAsking({
        title: `Sell into offer #${o.id}`,
        cover: { units, price: o.price, bondBps: o.bond_bps, decimals: a.decimals },
        moves: moves('your wallet'),
        payee: { seller: me!.address, moves },
        sheet: async (done) =>
          done ? sheetOf(await desk.getRepo(done.value as bigint), a, done.hash) : quoteSheet(o, units, a, DEPLOYMENT!.desk),
        run: (p, payTo) => desk.sell(me!, o.id, units, payTo, p),
      });
    });

  const buyBack = (r: desk.Repo) =>
    guard('Reading', async () => {
      const [owed, st] = await Promise.all([
        desk.getOwed(r.id),
        view<{ lender_fault: boolean; seller_can_receive: boolean }>(DEPLOYMENT!.desk, 'delivery_status', [
          u64(r.id),
        ]),
      ]);
      if (!st.seller_can_receive) throw new Error('Your account is frozen or cannot hold the share, so nothing can return.');
      const max = desk.maxPay(owed, r);
      const have = (await balance(USDC.sac, me!.address)) ?? 0n;
      if (!st.lender_fault && have < max)
        throw new Error(`Not enough USDC. Buy back needs up to ${fmt(max)} and you hold ${fmt(have)}.`);
      setAsking({
        title: `Buy back repo #${r.id}`,
        moves: st.lender_fault
          ? [
              { kind: 'cash', what: `${fmt(r.bond)} test USDC bond`, from: 'contract', to: 'your wallet' },
              { kind: 'flag', what: 'The lender cannot deliver. You pay nothing and keep the cash.' },
            ]
          : [
              { kind: 'cash', what: `${fmt(owed)} test USDC (ceiling ${fmt(max)})`, from: 'your wallet', to: 'contract' },
              { kind: 'share', what: qty(r.units, r.asset), from: 'the lender', to: 'your wallet' },
            ],
        run: (p) => desk.repurchase(me!, r.id, max, p),
      });
    });

  const askReturn = (r: desk.Repo) =>
    guard('Reading', async () => {
      const owed = await desk.getOwed(r.id);
      const max = desk.maxPay(owed, r);
      const have = (await balance(USDC.sac, me!.address)) ?? 0n;
      if (have < max) throw new Error(`Not enough USDC. The request needs up to ${fmt(max)} and you hold ${fmt(have)}.`);
      const due = Math.max(Date.now() / 1000, Number(r.matures_at)) + Number(r.delivery_secs);
      setAsking({
        title: `Request shares back, repo #${r.id}`,
        moves: [
          { kind: 'cash', what: `${fmt(owed)} test USDC (ceiling ${fmt(max)}), held until delivery`, from: 'your wallet', to: 'contract' },
          {
            kind: 'flag',
            what: `Your USDC is locked until the lender delivers. The lender owes delivery only from maturity, so they have until ${new Date(due * 1000).toLocaleString()} to sign ${qty(r.units, r.asset)} back`,
          },
          { kind: 'flag', what: 'Interest stops now. After that time you can claim this cash back plus the bond' },
        ],
        run: (p) => desk.requestReturn(me!, r.id, max, p),
      });
    });

  const roll = (r: desk.Repo, targets: desk.Offer[], id: bigint) =>
    guard('Reading', async () => {
      const [o, owed, st, a] = await Promise.all([
        desk.getOffer(id),
        desk.getOwed(r.id),
        view<{ lender_fault: boolean; seller_can_receive: boolean }>(DEPLOYMENT!.desk, 'delivery_status', [u64(r.id)]),
        desk.getAsset(r.asset),
      ]);
      if (!st.seller_can_receive) throw new Error('Your account is frozen or cannot hold the share, so it cannot roll.');
      if (st.lender_fault) throw new Error('The current lender cannot deliver. Use Buy back instead: you keep the cash and receive the bond.');
      const cash = cashFor(r.units, o.price);
      const { net, max } = rollPayment(owed, desk.maxPay(owed, r), cash);
      const have = (await balance(USDC.sac, me!.address)) ?? 0n;
      if (have < max) throw new Error(`Not enough USDC. This roll needs up to ${fmt(max)} and you hold ${fmt(have)}.`);
      setAsking({
        title: `Roll repo #${r.id}`,
        pick: {
          value: String(o.id),
          options: targets.map((t) => ({
            id: String(t.id),
            text: `#${t.id}: ${pct(t.rate_bps)} at ${fmt(perShare(t.price, a.decimals))} USDC, ${plain(Number(t.term_secs))}`,
          })),
          change: (next) => void roll(r, targets, BigInt(next)),
        },
        moves: [
          net > 0n
            ? { kind: 'cash', what: `You pay ${fmt(net)} test USDC net now. You sign up to ${fmt(max)} and the unused part comes back`, from: 'your wallet', to: 'contract' }
            : { kind: 'cash', what: `You receive ${fmt(-net)} test USDC net now${max > 0n ? `, after up to ${fmt(max)} goes in and comes back` : ''}`, from: 'contract', to: 'your wallet' },
          { kind: 'share', what: qty(r.units, r.asset), from: 'the old lender', to: 'the new lender' },
          { kind: 'flag', what: `Repo #${r.id} closes. The new one is ${fmt(cash)} USDC at ${pct(o.rate_bps)} a year, to buy back within ${plain(Number(o.term_secs))} plus ${plain(Number(o.grace_secs))} grace` },
          { kind: 'flag', what: `If the new lender does not return your shares you end with ${fmt(desk.failedValue(perShare(o.price, a.decimals), o.bond_bps))} USDC per share` },
        ],
        run: (p) => desk.roll(me!, r.id, o.id, max, p),
      });
    });

  const repoActions = (r: desk.Repo) => {
    const toGrace = Number(r.grace_ends_at) - now;
    const toDeliver = Number(r.deliver_by) - now;
    const button = (label: string, onClick: () => void) => (
      <Button key={label} variant="outline" className="max-md:h-11" onClick={onClick} disabled={!!busy}>
        {label}
      </Button>
    );
    const file = (write: (s: Sheet) => void) => () =>
      void guard('Writing the file', async () => write(await sheetOf(r, asset(r.asset))));
    const out = [];
    if (r.status === 0 && r.seller === me!.address && toGrace > 0)
      out.push(r.delivery === desk.SIGNED ? button('Request return', () => void askReturn(r)) : button('Buy back', () => void buyBack(r)));
    const targets = rollTargets(r, offers, me!.address, now);
    if (targets.length) out.push(button('Roll', () => void roll(r, targets, targets[0].id)));
    if (r.status === 0 && toGrace <= 0)
      out.push(
        button('Close as defaulted', () =>
          setAsking({
            title: `Close repo #${r.id} as defaulted`,
            moves: [
              { kind: 'flag', what: 'The lender keeps the shares.' },
              { kind: 'cash', what: `${fmt(r.bond)} test USDC bond, credited to the lender` },
            ],
            run: (p) => desk.closeDefault(me!, r.id, p),
          }),
        ),
      );
    if (r.status === desk.RETURNING && r.lender === me!.address)
      out.push(
        button('Deliver shares', () =>
          setAsking({
            title: `Deliver repo #${r.id}`,
            moves: [
              { kind: 'share', what: qty(r.units, r.asset), from: 'your wallet', to: 'the seller' },
              { kind: 'cash', what: `${fmt(r.owed + r.bond)} test USDC, credited to you`, from: 'contract' },
            ],
            run: (p) => desk.deliver(me!, r.id, p),
          }),
        ),
      );
    if (r.status === desk.RETURNING && r.seller === me!.address && toDeliver < 0)
      out.push(
        button('Claim bond', () =>
          setAsking({
            title: `Claim failed delivery, repo #${r.id}`,
            moves: [
              { kind: 'cash', what: `${fmt(r.owed + r.bond)} test USDC (your cash back plus the bond), credited to you`, from: 'contract' },
              { kind: 'flag', what: 'Moves one smallest share unit from you to yourself, to prove you can receive' },
            ],
            run: (p) => desk.claimFailed(me!, r.id, p),
          }),
        ),
      );
    if (r.status === desk.RETURNING && toDeliver < -desk.UNWIND_AFTER)
      out.push(
        button('Unwind', () =>
          setAsking({
            title: `Unwind repo #${r.id}`,
            moves: [
              { kind: 'cash', what: `${fmt(r.owed)} test USDC back to the seller, ${fmt(r.bond)} bond to the lender` },
              { kind: 'flag', what: 'The lender keeps the shares. Nobody gains.' },
            ],
            run: (p) => desk.closeDefault(me!, r.id, p),
          }),
        ),
      );
    if ((r.status === 0 || r.status === desk.RETURNING) && r.seller === me!.address)
      out.push(button('Terms', file(saveTerms)), button('Calendar', file(saveCalendar)));
    return out;
  };

  const offers = book.data?.offers ?? [];
  const anyOpen = !!book.data?.repos.some((r) => r.status === 0 || r.status === desk.RETURNING);
  const openRepos = book.data?.repos.filter((r) => r.status === 0 || r.status === desk.RETURNING).length;
  const signedOffers = offers.filter((o) => o.delivery === desk.SIGNED);
  const oneWindow = signedOffers.length > 0 && signedOffers.every((o) => o.delivery_secs === signedOffers[0].delivery_secs);
  const onOffer = cashOnOffer(offers, now);
  const sub = 'text-[13px] text-muted-foreground';
  // what "Set up" still has to sign: the trustlines and USDC in one, then the test fund, then the Spiko faucet
  const signatures = mine.data
    ? Number(mine.data.units == null || (mine.data.cash ?? 0n) < TEST_USDC) + Number(!mine.data.onboarded) + Number(!mine.data.claimed)
    : 0;
  const who = listedFor(me?.address, onlyMine, pasted);
  const listed = who ? reposOf(book.data?.repos ?? [], who, now) : (book.data?.repos ?? []);
  const shownRepos = listed.slice(0, repoLimit);
  const tabCls = 'h-11 flex-none px-1 text-[15px] after:bottom-[-1px]! data-[state=active]:text-foreground';

  return (
    <>
      <PageHead
        title={TITLES[tab][0]}
        figures={
          <>
            <Figure label="USDC on offer">{book.data ? fmt(onOffer) : '…'}</Figure>
            {openRepos ? (
              <Figure label="Repos open">{openRepos}</Figure>
            ) : (
              <Figure label="Repos settled" note="on testnet">
                {book.data ? book.data.repos.length - (openRepos ?? 0) : '…'}
              </Figure>
            )}
          </>
        }
      >
        {TITLES[tab][1]}
      </PageHead>

      <dl className="mt-6 grid gap-x-10 gap-y-3 text-sm leading-6 md:grid-cols-3">
        {WORDS.map(([word, says]) => (
          <div key={word}>
            <dt className="font-semibold">{word}</dt>
            <dd className="text-muted-foreground">{says}</dd>
          </div>
        ))}
      </dl>

      <section className="mt-8 rounded-xl border bg-card px-5 py-4 sm:px-6" aria-label="Your account">
        {me ? (
          <div className="flex flex-wrap items-center justify-between gap-x-10 gap-y-4">
            <dl className="flex flex-wrap gap-x-10 gap-y-3">
              <div>
                <dt className={sub}>Wallet</dt>
                <dd className="mt-0.5 text-[17px] leading-7 font-semibold">
                  <Account id={me.address} />
                </dd>
              </div>
              <div>
                <dt className={sub}>Test USDC</dt>
                <dd className="mt-0.5 text-[17px] leading-7 font-semibold tabular-nums">{mine.data?.cash == null ? 'none' : fmt(mine.data.cash)}</dd>
              </div>
              <div>
                <dt className={sub}>{code}</dt>
                <dd className="mt-0.5 flex items-center gap-2 text-[17px] leading-7 font-semibold tabular-nums">
                  {mine.data?.units == null || !s ? 'none' : fmt(mine.data.units, s.decimals)}
                  {mine.data?.frozen && <Chip tone="bad">Frozen</Chip>}
                </dd>
              </div>
              {mine.data && (
                <div>
                  <dt className={sub}>{mine.data.spiko.code}</dt>
                  <dd className="mt-0.5 text-[17px] leading-7 font-semibold tabular-nums">
                    {mine.data.spikoUnits == null ? 'none' : fmt(mine.data.spikoUnits, mine.data.spiko.decimals)}
                  </dd>
                </div>
              )}
              <div>
                <dt className={sub}>Waiting to withdraw</dt>
                <dd className="mt-0.5 text-[17px] leading-7 font-semibold tabular-nums">{mine.data ? fmt(mine.data.credit) : '…'}</dd>
              </div>
            </dl>
            <div className="flex flex-wrap gap-3">
              {mine.data && mine.data.credit > 0n && (
                <Button
                  size="lg"
                  className="max-md:h-11"
                  onClick={() =>
                    setAsking({
                      title: 'Withdraw',
                      moves: [{ kind: 'cash', what: `${fmt(mine.data!.credit)} test USDC`, from: 'contract', to: 'your wallet' }],
                      run: (p) => desk.withdraw(me, p),
                    })
                  }
                >
                  Withdraw
                </Button>
              )}
              {mine.data && signatures > 0 && (
                <Button variant="outline" size="lg" className="h-auto min-h-12 max-w-full py-2 whitespace-normal" onClick={() => void setup()} disabled={!!busy || !s}>
                  {mine.data.onboarded && mine.data.claimed
                    ? 'Get test USDC, paid in test XLM (1 signature)'
                    : `Set up for test assets: test shares and USDC (${signatures} signature${signatures === 1 ? '' : 's'})`}
                </Button>
              )}
              <Button
                variant="outline"
                size="lg"
                onClick={() =>
                  void guard('Disconnecting', async () => {
                    await disconnectWallet();
                    setMe(null);
                  })
                }
              >
                Disconnect
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
            <Button size="lg" onClick={() => void connect()} disabled={!!busy}>
              Connect wallet
            </Button>
            <span className="text-[15px] text-muted-foreground">
              Testnet. Or <Link to="/try" className="underline decoration-border underline-offset-4 hover:decoration-current">try it with no wallet</Link>.
            </span>
          </div>
        )}
        <p role="status" className="text-sm text-muted-foreground empty:hidden max-md:mt-2 md:mt-3">
          {busy && `${busy}…`}
        </p>
        <Failure error={error ?? mine.error} />
      </section>

      <Tabs value={tab} className="mt-10 gap-0">
        <TabsList variant="line" className="h-11! w-full justify-start gap-6 rounded-none border-b p-0">
          <TabsTrigger value="offers" asChild className={tabCls}>
            <Link to="/desk">Offers{book.data && ` ${book.data.offers.length}`}</Link>
          </TabsTrigger>
          <TabsTrigger value="lend" asChild className={tabCls}>
            <Link to="/desk/lend">Lend</Link>
          </TabsTrigger>
          <TabsTrigger value="repos" asChild className={tabCls}>
            <Link to="/desk/repos">Repos{book.data && ` ${book.data.repos.length}`}</Link>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="offers" forceMount className="pt-8 data-[state=inactive]:hidden" aria-busy={book.loading}>
          <h2 className="sr-only">Open offers</h2>
          <div className="grid gap-4">
            <Failure error={book.error ?? share.error} />
            {!book.data && !book.error && <p className="text-[15px] text-muted-foreground">Reading the contract.</p>}
            {book.data && book.data.offers.length === 0 && (
              <p className="text-[15px] text-muted-foreground">
                No offer is open. <Link to="/desk/lend" className="underline underline-offset-4">Post one</Link>, or run{' '}
                <Link to="/try" className="underline underline-offset-4">a guided repo</Link>, which creates some.
              </p>
            )}
            {signedOffers.length > 0 && (
              <p className="text-[15px] leading-6 text-muted-foreground">
                Where the lender signs the return by hand
                {oneWindow ? `, the lender has ${plain(Number(signedOffers[0].delivery_secs))} after your request to hand the shares back` : ', each offer below shows its window'}. To see a
                return now, use <Link to="/try" className="underline underline-offset-4">Try it</Link>.
              </p>
            )}
            {offers.length > 0 && (
              <p className="text-[15px] leading-6 text-muted-foreground">
                A lender normally bids under what the shares are worth, as a cushion if you never buy back.
              </p>
            )}
            {offers.some((o) => o.lender === DEPLOYMENT!.maker) && (
              <p className="text-[15px] leading-6 text-muted-foreground">Offers marked “Our test offer” are posted by our own test account.</p>
            )}
            {offers.length > 0 && (
              <Records
                label="Open offers"
                columns={[
                  { name: 'Asset' },
                  { name: 'Size', right: true },
                  { name: 'Price per share', right: true },
                  { name: 'Rate a year', right: true },
                  { name: 'Term', right: true },
                  { name: 'Bond', right: true },
                  { name: 'Status' },
                  ...(me ? [{ name: 'Action', right: true }] : []),
                ]}
              >
                {offers.map((o) => {
                  const left = Number(o.expires_at) - now;
                  const a = asset(o.asset);
                  const maker = o.lender === DEPLOYMENT!.maker;
                  return [
                    <Rec key={String(o.id)} className="md:border-b-0 max-md:border-b-0 max-md:pb-2">
                      <Cell>
                        <div className="flex items-center gap-3">
                          <TokenMark code={a.code} />
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-x-2 font-medium">
                              {a.code}
                              {maker && <Chip>Our test offer</Chip>}
                            </div>
                            <div className={sub}>
                              #{String(o.id)} · lender {you(o.lender)}
                            </div>
                          </div>
                        </div>
                      </Cell>
                      <Cell label="Size" right>
                        {qty(o.units_left, o.asset)}
                      </Cell>
                      <Cell label="Price per share" right>
                        {fmt(perShare(o.price, a.decimals))} USDC
                      </Cell>
                      <Cell label="Rate a year" right>
                        {pct(o.rate_bps)}
                      </Cell>
                      <Cell label="Term" right>
                        <div className="text-right">
                          {plain(Number(o.term_secs))}
                          <div className={sub}>+ {plain(Number(o.grace_secs))} grace</div>
                        </div>
                      </Cell>
                      <Cell label="Bond" right>
                        {pct(o.bond_bps)}
                      </Cell>
                      <Cell label="Status">
                        <div className="max-md:text-right">
                          <Status tone={left > 0 ? 'good' : 'bad'}>{left > 0 ? 'Open' : 'Expired'}</Status>
                          {left > 0 && <div className={sub}>Expires in {duration(left)}</div>}
                        </div>
                      </Cell>
                      {me && (
                      <Cell right className="max-md:justify-end max-md:pt-3">
                        {o.lender === me.address ? (
                            <Button
                              variant="outline"
                              className="max-md:h-11 max-md:w-full"
                              onClick={() =>
                                setAsking({
                                  title: `Cancel offer #${o.id}`,
                                  moves: [{ kind: 'cash', what: `${fmt(o.cash_left + o.bond_left)} test USDC`, from: 'contract', to: 'your wallet' }],
                                  run: (p) => desk.cancelOffer(me, o.id, p),
                                })
                              }
                            >
                              Cancel offer
                            </Button>
                          ) : (
                            left > 0 &&
                            s && (
                              <Button className="max-md:h-11 max-md:w-full" onClick={() => void sellInto(o)} disabled={!!busy}>
                                Sell into this offer
                              </Button>
                            )
                          )}
                      </Cell>
                      )}
                    </Rec>,
                    <TableRow key={`${o.id}-note`} className="hover:bg-transparent max-md:block max-md:px-5 max-md:pb-4">
                      <TableCell colSpan={me ? 8 : 7} className="px-6 pt-0 pb-4 text-[13px] leading-5 whitespace-normal text-muted-foreground max-md:block max-md:p-0">
                        If the lender does not return your shares you end with{' '}
                        <strong className="font-semibold text-foreground">
                          {fmt(desk.failedValue(perShare(o.price, a.decimals), o.bond_bps))} USDC per share
                        </strong>
                        .{o.delivery === desk.SIGNED && !oneWindow && <> Lender signs return within {plain(Number(o.delivery_secs))}.</>}
                        <span data-why className="block">
                          Buy back at the same {fmt(perShare(o.price, a.decimals))} USDC a share and you pay only the interest,{' '}
                          {fmt(interest(cashFor(100n * scale(a.decimals), o.price), o.rate_bps, o.term_secs))} USDC on 100 shares for {plain(Number(o.term_secs))}.
                        </span>
                      </TableCell>
                    </TableRow>,
                  ];
                })}
              </Records>
            )}
          </div>
        </TabsContent>

        <TabsContent value="repos" forceMount className="pt-8 data-[state=inactive]:hidden">
          <h2 className="sr-only">All repos</h2>
          <div className="grid gap-4">
            {book.data && book.data.repos.length === 0 && <p className="text-[15px] text-muted-foreground">No repo has been opened yet.</p>}
            {me ? (
              <label className="flex min-h-11 items-center gap-3 justify-self-start text-[15px]">
                <input type="checkbox" className="size-4 accent-brand" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} />
                Only mine, soonest deadline first
              </label>
            ) : (
              <Field label="Only mine: paste a testnet address to see its repos, soonest deadline first" className="max-w-[640px]">
                <input
                  className={cn(control, 'font-mono text-[13px]!')}
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  placeholder="G… or C…"
                  autoComplete="off"
                  spellCheck={false}
                />
              </Field>
            )}
            {!me && pasted.trim() !== '' && !who && <p className="text-[15px] text-muted-foreground" role="status">Not a whole address yet, so every repo is listed.</p>}
            {book.data && who && listed.length === 0 && <p className="text-[15px] text-muted-foreground">No repo names this {me ? 'wallet' : 'address'}.</p>}
            {book.data && listed.length > 0 && (
              <Records
                label="All repos"
                columns={[
                  { name: 'Repo' },
                  { name: 'Shares', right: true },
                  { name: 'Cash', right: true },
                  { name: 'Bond', right: true },
                  ...(anyOpen ? [{ name: 'Owed', right: true }, { name: 'Clock', right: true }] : []),
                  { name: 'Status' },
                  ...(me ? [{ name: 'Action', right: true }] : []),
                ]}
              >
                {shownRepos.map((r) => {
                  const open = r.status === 0;
                  const toMaturity = Number(r.matures_at) - now;
                  const toGrace = Number(r.grace_ends_at) - now;
                  const owed = book.data!.owed.get(r.id);
                  const tone =
                    r.status === 1 || r.status === 4 ? 'good' : r.status === desk.RETURNING ? 'warn' : open ? (toMaturity > 0 ? 'idle' : 'warn') : 'bad';
                  const actions = me ? repoActions(r) : [];
                  const next = nextStep(r, now);
                  return [
                    <Rec key={String(r.id)} className={next ? 'md:border-b-0 max-md:border-b-0 max-md:pb-2' : undefined}>
                      <Cell>
                        <div className="flex items-center gap-3">
                          <TokenMark code={asset(r.asset).code} />
                          <div className="min-w-0">
                            <div className="font-medium">Repo #{String(r.id)}</div>
                            <div className={sub}>
                              Seller {you(r.seller)} · Lender {you(r.lender)}
                            </div>
                          </div>
                        </div>
                      </Cell>
                      <Cell label="Shares" right>
                        {qty(r.units, r.asset)}
                      </Cell>
                      <Cell label="Cash" right>
                        <div className="text-right">
                          {fmt(r.cash)}
                          <div className={sub}>{pct(r.rate_bps)} a year</div>
                        </div>
                      </Cell>
                      <Cell label="Bond" right>
                        {fmt(r.bond)}
                      </Cell>
                      {anyOpen && (
                        <>
                      <Cell label={open ? 'Owed now' : 'Owed, held'} right>
                        {open || r.status === desk.RETURNING ? (owed === undefined ? '…' : fmt(owed)) : '-'}
                      </Cell>
                      <Cell label={r.status === desk.RETURNING ? 'Lender must deliver in' : open ? (toMaturity > 0 ? 'Matures in' : toGrace > 0 ? 'Grace ends in' : 'Grace over') : 'Clock'} right>
                        {r.status === desk.RETURNING
                          ? Number(r.deliver_by) > now
                            ? duration(Number(r.deliver_by) - now)
                            : 'overdue: claimable until delivered'
                          : open
                            ? toGrace > 0
                              ? duration(toMaturity > 0 ? toMaturity : toGrace)
                              : 'can be closed'
                            : '-'}
                      </Cell>
                        </>
                      )}
                      <Cell label="Status">
                        <Status tone={tone}>{r.status === 2 ? 'Lender failed to deliver' : desk.STATUS[r.status]}</Status>
                      </Cell>
                      {me && (
                        <Cell right className="max-md:justify-end">
                          <div className="flex flex-wrap justify-end gap-2 max-md:w-full [&>button]:max-md:flex-1">{actions}</div>
                        </Cell>
                      )}
                    </Rec>,
                    next && (
                      <TableRow key={`${r.id}-next`} data-next className="hover:bg-transparent max-md:block max-md:px-5 max-md:pb-4">
                        <TableCell colSpan={5 + (anyOpen ? 2 : 0) + (me ? 1 : 0)} className="px-6 pt-0 pb-4 text-[13px] leading-5 whitespace-normal text-muted-foreground max-md:block max-md:p-0">
                          {next}
                        </TableCell>
                      </TableRow>
                    ),
                  ];
                })}
              </Records>
            )}
            {book.data && listed.length > repoLimit && (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">
                  Showing {shownRepos.length} of {listed.length}, {who ? 'soonest deadline first' : 'newest first'}.
                </p>
                <Button variant="outline" className="h-11" onClick={() => setRepoLimit(repoLimit + 10)}>
                  Show 10 more
                </Button>
              </div>
            )}
          </div>
        </TabsContent>

        <TabsContent value="lend" forceMount className="pt-10 data-[state=inactive]:hidden">
          <div className="grid items-start gap-x-12 gap-y-10 lg:grid-cols-[1fr_480px]">
            <div className="grid gap-10">
              {sample && (
                <Ticket title="A test offer that is open now, for 100 shares">
                  <dl className="grid gap-2.5">
                    <Row label="You pay for the shares">{fmt(sample.cash)} USDC</Row>
                    <Row label="You lock as a bond, and get back">{fmt(sample.bond)} USDC</Row>
                    <Row label="You earn in three days" strong>
                      {fmt(sample.earns)} USDC
                    </Row>
                  </dl>
                  <p className="text-sm text-muted-foreground">
                    {pct(sample.offer.rate_bps)} a year on {fmt(perShare(sample.offer.price, asset(sample.offer.asset).decimals))} USDC a share, from offer #{String(sample.offer.id)}.
                  </p>
                </Ticket>
              )}
              <section aria-labelledby="terms-h" className="grid gap-4">
                <h2 id="terms-h" className="text-[22px] leading-8 font-semibold tracking-[-0.01em]">
                  What you take on
                </h2>
                <dl className="divide-y rounded-xl border bg-card">
                  <div className="grid gap-1 px-5 py-4">
                    <dt className="text-[15px] font-semibold">You earn the rate</dt>
                    <dd className="text-[15px] leading-6 text-muted-foreground">The seller pays your price plus interest for the time used, with one day as the minimum on a longer term, and gets the shares back.</dd>
                  </div>
                  <div className="grid gap-1 px-5 py-4">
                    <dt className="text-[15px] font-semibold">You hold the shares meanwhile</dt>
                    <dd className="text-[15px] leading-6 text-muted-foreground">They sit in your own approved account. The contract never holds them.</dd>
                  </div>
                </dl>
                <h2 className="mt-4 text-[22px] leading-8 font-semibold tracking-[-0.01em]">How you can lose</h2>
                <dl className="divide-y rounded-xl border bg-card">
                  <div className="grid gap-1 px-5 py-4">
                    <dt className="flex items-center gap-2 text-[15px] font-semibold">
                      <span aria-hidden="true" className="size-2 rounded-full bg-bad" />
                      The seller may walk away
                    </dt>
                    <dd className="text-[15px] leading-6 text-muted-foreground">Then you keep the shares and your bond comes back. If the fund is worth less than your price, that loss is yours.</dd>
                  </div>
                  <div className="grid gap-1 px-5 py-4">
                    <dt className="flex items-center gap-2 text-[15px] font-semibold">
                      <span aria-hidden="true" className="size-2 rounded-full bg-bad" />
                      If you do not return the shares
                    </dt>
                    <dd className="text-[15px] leading-6 text-muted-foreground">The seller collects your bond and keeps your cash.</dd>
                  </div>
                </dl>
              </section>
            </div>
            <div className={cn('lg:sticky lg:top-24', !me && 'max-lg:order-first')}>
              {s ? (
                <PostForm me={me} share={s} ask={setAsking} connect={() => void connect()} busy={busy} />
              ) : (
                <p className="rounded-xl border bg-card px-6 py-5 text-[15px] text-muted-foreground">Reading the test share.</p>
              )}
            </div>
          </div>
        </TabsContent>
      </Tabs>

      {asking && (
        <Confirm
          ask={asking}
          close={(changed) => {
            setAsking(null);
            if (changed) {
              void book.reload();
              void mine.reload();
            }
          }}
        />
      )}
    </>
  );
}
