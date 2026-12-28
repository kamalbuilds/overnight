import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DEPLOYMENT, LOAD_ERROR, USDC } from '../config.ts';
import { addr, balance, friendbot, trust, u64, view, type Progress, type Signer } from '../lib/chain.ts';
import * as desk from '../lib/desk.ts';
import { bondFor, cashFor, contractPrice, duration, fmt, interest, parseAmount, pct, perShare, scale } from '../lib/format.ts';
import { connectWallet, disconnectWallet } from '../lib/wallet.ts';
import { Link } from '../router.tsx';
import { Account, Failure, Moves, TxLink, toError, useLoad, type Move } from '../ui.tsx';

type Ask = { title: string; moves: Move[]; run: (p: Progress) => Promise<{ hash: string }> };
type Fail = { message: string; hash?: string } | null;

async function loadBook() {
  const [offers, repos] = await Promise.all([desk.allOffers(), desk.allRepos()]);
  const open = repos.filter((r) => r.status === 0 || r.status === desk.RETURNING);
  const owed = new Map(await Promise.all(open.map(async (r) => [r.id, await desk.getOwed(r.id)] as const)));
  const assets = new Map(
    await Promise.all([...new Set([...offers, ...repos].map((x) => x.asset))].map(async (a) => [a, await desk.getAsset(a)] as const)),
  );
  return { offers: offers.filter((o) => o.units_left > 0n).reverse(), repos: repos.reverse(), owed, assets };
}

async function loadMe(me: string, share: desk.Share) {
  const [cash, units, credit, onboarded] = await Promise.all([
    balance(USDC.sac, me),
    balance(share.sac, me),
    desk.getCredit(me),
    desk.isOnboarded(me),
  ]);
  const frozen = onboarded && !(await view<boolean>(share.sac, 'authorized', [addr(me)]));
  return { cash, units, credit, onboarded, frozen };
}

/** The last screen before a wallet prompt: what moves, then sign. */
function Confirm({ ask, close }: { ask: Ask; close: (changed: boolean) => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState('');
  const [hash, setHash] = useState('');
  const [error, setError] = useState<Fail>(null);
  useEffect(() => ref.current?.showModal(), []);

  async function sign() {
    setError(null);
    setBusy('Preparing');
    try {
      const r = await ask.run((stage) =>
        setBusy(stage === 'pending' ? 'Waiting for the ledger' : stage === 'signing' ? 'Check your wallet' : 'Preparing'),
      );
      setHash(r.hash);
    } catch (e) {
      setError(toError(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <dialog ref={ref} onClose={() => close(!!hash || !!error?.hash)} aria-labelledby="confirm-h">
      <h2 id="confirm-h">{ask.title}</h2>
      <p className="label">What this moves</p>
      <Moves moves={ask.moves} />
      <Failure error={error} />
      {hash && (
        <p className="success" role="status">
          Confirmed on testnet. <TxLink hash={hash} />
        </p>
      )}
      <p className="actions">
        {!hash && (
          <button className="btn primary" onClick={() => void sign()} disabled={!!busy}>
            {busy ? `${busy}…` : 'Sign in wallet'}
          </button>
        )}
        <button className="btn" onClick={() => ref.current?.close()} disabled={!!busy}>
          {hash ? 'Close' : 'Cancel'}
        </button>
      </p>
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

function PostForm({ me, share, ask }: { me: Signer; share: desk.Share; ask: (a: Ask) => void }) {
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(FIELDS.map((f) => [f[0], f[2]])));
  const [error, setError] = useState<Fail>(null);
  const [signed, setSigned] = useState(false);
  const [token, setToken] = useState('');
  const [windowHours, setWindowHours] = useState('24');

  async function submit(e: FormEvent) {
    e.preventDefault();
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

  return (
    <form className="panel" onSubmit={submit} aria-labelledby="post-h">
      <h2 id="post-h">Lend: post an offer</h2>
      <div className="fields">
        <label>
          How shares come back
          <select value={signed ? 'signed' : 'allowance'} onChange={(e) => setSigned(e.target.value === 'signed')}>
            <option value="allowance">Allowance ({share.code}, the test share)</option>
            <option value="signed">You sign the return (tokens with no allowance)</option>
          </select>
        </label>
        {signed && (
          <>
            <label>
              Share token contract
              <input value={token} onChange={(e) => setToken(e.target.value)} placeholder="C…" required />
            </label>
            <label>
              Delivery window, hours (1 to 72)
              <input inputMode="decimal" value={windowHours} onChange={(e) => setWindowHours(e.target.value)} required />
            </label>
          </>
        )}
        {signed && token.trim() !== '' && !DEPLOYMENT!.checkedSigned.includes(token.trim()) && (
          <p className="warning" role="alert">
            This token has not been checked. A seller able to block its own account on it could stop your delivery and
            take your bond. Signed delivery is safe only where a holder cannot change its own right to receive and there
            is no holding cap.
          </p>
        )}
        {signed && DEPLOYMENT!.checkedSigned.length > 0 && (
          <p className="muted">
            Checked tokens: {DEPLOYMENT!.checkedSigned.map((c) => <Account key={c} id={c} />)}
          </p>
        )}
        {FIELDS.map(([k, label]) => (
          <label key={k}>
            {label}
            <input inputMode="decimal" value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} required />
          </label>
        ))}
      </div>
      <p className="actions">
        <button className="btn primary">Review offer</button>
      </p>
      <Failure error={error} />
    </form>
  );
}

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
      <p className="panel failure" role="alert">
        {LOAD_ERROR}
      </p>
    );

  const s = share.data;
  const code = s?.code ?? 'shares';
  const asset = (sac: string) => book.data!.assets.get(sac)!;
  const qty = (v: bigint, sac: string) => `${fmt(v, asset(sac).decimals)} ${asset(sac).code}`;
  const offer = book.data?.offers.filter((x) => x.lender === DEPLOYMENT!.maker && x.term_secs === 259_200n && Number(x.expires_at) > now).at(-1);
  const lot = offer && 100n * scale(asset(offer.asset).decimals);
  const lent = offer && lot ? cashFor(lot, offer.price) : 0n;
  const sample = offer && { offer, cash: lent, bond: bondFor(lent, offer.bond_bps), earns: interest(lent, offer.rate_bps, offer.term_secs) };
  const you = (a: string) => (a === me?.address ? <span className="chip">you</span> : <Account id={a} />);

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
      if ((await balance(USDC.sac, me!.address)) === null) await trust(me!, USDC.code, USDC.issuer);
      if ((await balance(s!.sac, me!.address)) === null) await trust(me!, s!.code, s!.issuer);
      if (!(await desk.isOnboarded(me!.address))) await desk.testFund(me!, 'onboard');
      await mine.reload();
    });

  const sellInto = (o: desk.Offer) =>
    guard('Reading', async () => {
      const a = await desk.getAsset(o.asset);
      const show = (v: bigint) => fmt(v, a.decimals);
      const max = o.units_left;
      const text = prompt(`Shares to sell (${show(o.min_units)} to ${show(max)})`, show(max).replace(/,/g, ''));
      if (text === null) return;
      const units = parseAmount(text, a.decimals);
      const fresh = await desk.getOffer(o.id);
      if (Date.now() / 1000 >= Number(fresh.expires_at)) throw new Error('This offer has expired.');
      const have = (await balance(a.sac, me!.address)) ?? 0n;
      if (o.delivery === desk.SIGNED && units >= have)
        throw new Error('Keep at least one smallest share unit in your wallet on a signed-delivery offer.');
      if (units > have) throw new Error(`You hold ${show(have)} ${a.code}, not ${show(units)}.`);
      const cash = cashFor(units, o.price);
      setAsking({
        title: `Sell into offer #${o.id}`,
        moves: [
          { kind: 'share', what: `${show(units)} ${a.code}`, from: 'your wallet', to: 'the lender' },
          { kind: 'cash', what: `${fmt(cash)} test USDC`, from: 'contract', to: 'your wallet' },
          { kind: 'flag', what: `Buy back within ${duration(Number(o.term_secs))} at ${pct(o.rate_bps)} a year` },
          {
            kind: 'flag',
            what: `If the lender does not return your shares you end with ${fmt(desk.failedValue(perShare(o.price, a.decimals), o.bond_bps))} USDC per share`,
          },
        ],
        run: (p) => desk.sell(me!, o.id, units, me!.address, p),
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

  const repoActions = (r: desk.Repo) => {
    const toGrace = Number(r.grace_ends_at) - now;
    const toDeliver = Number(r.deliver_by) - now;
    const button = (label: string, onClick: () => void) => (
      <button key={label} className="btn" onClick={onClick} disabled={!!busy}>
        {label}
      </button>
    );
    const out = [];
    if (r.status === 0 && r.seller === me!.address && toGrace > 0)
      out.push(r.delivery === desk.SIGNED ? button('Request return', () => void askReturn(r)) : button('Buy back', () => void buyBack(r)));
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
    return out;
  };

  return (
    <>
      <div className="title">
        <h1>{TITLES[tab][0]}</h1>
        <p>{TITLES[tab][1]}</p>
      </div>
      <nav className="subnav" aria-label="Desk">
        <Link to="/desk" aria-current={tab === 'offers' ? 'page' : undefined}>
          Offers{book.data && ` ${book.data.offers.length}`}
        </Link>
        <Link to="/desk/lend" aria-current={tab === 'lend' ? 'page' : undefined}>
          Lend
        </Link>
        <Link to="/desk/repos" aria-current={tab === 'repos' ? 'page' : undefined}>
          Repos{book.data && ` ${book.data.repos.length}`}
        </Link>
      </nav>

      <section className="panel account" aria-label="Your account">
        {me ? (
          <>
            <dl className="metrics">
              <div>
                <dt>Wallet</dt>
                <dd>
                  <Account id={me.address} />
                </dd>
              </div>
              <div>
                <dt>Test USDC</dt>
                <dd>{mine.data?.cash == null ? 'none' : fmt(mine.data.cash)}</dd>
              </div>
              <div>
                <dt>{code}</dt>
                <dd>
                  {mine.data?.units == null || !s ? 'none' : fmt(mine.data.units, s.decimals)}{' '}
                  {mine.data?.frozen && <span className="chip bad">Frozen</span>}
                </dd>
              </div>
              <div>
                <dt>Waiting to withdraw</dt>
                <dd>{mine.data ? fmt(mine.data.credit) : '…'}</dd>
              </div>
            </dl>
            <p className="actions">
              {mine.data && mine.data.credit > 0n && (
                <button
                  className="btn primary"
                  onClick={() =>
                    setAsking({
                      title: 'Withdraw',
                      moves: [
                        { kind: 'cash', what: `${fmt(mine.data!.credit)} test USDC`, from: 'contract', to: 'your wallet' },
                      ],
                      run: (p) => desk.withdraw(me, p),
                    })
                  }
                >
                  Withdraw
                </button>
              )}
              {mine.data && !mine.data.onboarded && (
                <button className="btn" onClick={() => void setup()} disabled={!!busy || !s}>
                  Set up for test assets (up to 3 signatures)
                </button>
              )}
              <button
                className="btn"
                onClick={() =>
                  void guard('Disconnecting', async () => {
                    await disconnectWallet();
                    setMe(null);
                  })
                }
              >
                Disconnect
              </button>
            </p>
          </>
        ) : (
          <p className="actions">
            <button className="btn primary" onClick={() => void connect()} disabled={!!busy}>
              Connect wallet
            </button>
            <span className="muted">
              Testnet. Or <Link to="/try">try it with no wallet</Link>.
            </span>
          </p>
        )}
        <p role="status" className="muted">
          {busy && `${busy}…`}
        </p>
        <Failure error={error ?? mine.error} />
      </section>

      <section className="panel" aria-labelledby="offers-h" aria-busy={book.loading} hidden={tab !== 'offers'}>
        <h2 id="offers-h" className="sr">Open offers</h2>
        <Failure error={book.error ?? share.error} />
        {!book.data && !book.error && <p className="muted">Reading the contract.</p>}
        {book.data && book.data.offers.length === 0 && (
          <p className="muted">No offer is open. <Link to="/desk/lend">Post one</Link>, or run <Link to="/try">a guided repo</Link>, which creates some.</p>
        )}
        <div className="rows">
          {book.data?.offers.map((o) => {
            const left = Number(o.expires_at) - now;
            return (
              <article key={String(o.id)} className="row">
                <h3>
                  #{String(o.id)} <span className={`chip ${left > 0 ? 'ok' : 'bad'}`}>{left > 0 ? 'Open' : 'Expired'}</span>
                  {o.lender === DEPLOYMENT!.maker && <> <span className="chip">Our test offer</span></>}
                </h3>
                <dl>
                  <div><dt>Lender</dt><dd>{you(o.lender)}</dd></div>
                  <div><dt>Shares left</dt><dd>{qty(o.units_left, o.asset)}</dd></div>
                  <div><dt>USDC per share</dt><dd>{fmt(perShare(o.price, asset(o.asset).decimals))}</dd></div>
                  <div><dt>Rate</dt><dd>{pct(o.rate_bps)}</dd></div>
                  <div><dt>Term + grace</dt><dd>{duration(Number(o.term_secs))} + {duration(Number(o.grace_secs))}</dd></div>
                  <div><dt>Bond</dt><dd>{pct(o.bond_bps)}</dd></div>
                  {o.delivery === desk.SIGNED && (
                    <div><dt>Lender signs return within</dt><dd>{duration(Number(o.delivery_secs))}</dd></div>
                  )}
                  <div><dt>Expires in</dt><dd>{left > 0 ? duration(left) : 'expired'}</dd></div>
                </dl>
                <p className="outcome">
                  If the lender does not return your shares you end with{' '}
                  <strong>{fmt(desk.failedValue(perShare(o.price, asset(o.asset).decimals), o.bond_bps))} USDC per share</strong>.
                </p>
                {o.lender === DEPLOYMENT!.maker && o.delivery === desk.SIGNED && (
                  <p className="outcome">
                    The lender signs the return by hand. To see a return now, use <Link to="/try">Try it</Link>.
                  </p>
                )}
                {me && (
                  <p className="actions">
                    {o.lender === me.address ? (
                      <button
                        className="btn"
                        onClick={() =>
                          setAsking({
                            title: `Cancel offer #${o.id}`,
                            moves: [
                              { kind: 'cash', what: `${fmt(o.cash_left + o.bond_left)} test USDC`, from: 'contract', to: 'your wallet' },
                            ],
                            run: (p) => desk.cancelOffer(me, o.id, p),
                          })
                        }
                      >
                        Cancel offer
                      </button>
                    ) : (
                      left > 0 && s && (
                        <button className="btn" onClick={() => void sellInto(o)} disabled={!!busy}>
                          Sell into this offer
                        </button>
                      )
                    )}
                  </p>
                )}
              </article>
            );
          })}
        </div>
      </section>

      <section className="panel" aria-labelledby="repos-h" hidden={tab !== 'repos'}>
        <h2 id="repos-h" className="sr">All repos</h2>
        {book.data && book.data.repos.length === 0 && <p className="muted">No repo has been opened yet.</p>}
        <div className="rows">
          {book.data?.repos.map((r) => {
            const open = r.status === 0;
            const toMaturity = Number(r.matures_at) - now;
            const toGrace = Number(r.grace_ends_at) - now;
            const owed = book.data!.owed.get(r.id);
            const tone =
              r.status === 1 || r.status === 4 ? 'ok' : r.status === desk.RETURNING ? 'warn' : open ? (toMaturity > 0 ? '' : 'warn') : 'bad';
            return (
              <article key={String(r.id)} className="row">
                <h3>
                  #{String(r.id)}{' '}
                  <span className={`chip ${tone}`}>
                    {r.status === 2 ? 'Lender failed to deliver' : desk.STATUS[r.status]}
                  </span>
                </h3>
                <dl>
                  <div><dt>Seller</dt><dd>{you(r.seller)}</dd></div>
                  <div><dt>Lender</dt><dd>{you(r.lender)}</dd></div>
                  <div><dt>Shares</dt><dd>{qty(r.units, r.asset)}</dd></div>
                  <div><dt>Cash</dt><dd>{fmt(r.cash)}</dd></div>
                  <div><dt>Rate</dt><dd>{pct(r.rate_bps)}</dd></div>
                  <div><dt>Bond</dt><dd>{fmt(r.bond)}</dd></div>
                  {(open || r.status === desk.RETURNING) && (
                    <div><dt>{open ? 'Owed now' : 'Owed, held'}</dt><dd>{owed === undefined ? '…' : fmt(owed)}</dd></div>
                  )}
                  {r.status === desk.RETURNING && (
                    <div>
                      <dt>Lender must deliver in</dt>
                      <dd>{Number(r.deliver_by) > now ? duration(Number(r.deliver_by) - now) : 'overdue: claimable until delivered'}</dd>
                    </div>
                  )}
                  {open && (
                    <div>
                      <dt>{toMaturity > 0 ? 'Matures in' : toGrace > 0 ? 'Grace ends in' : 'Grace over'}</dt>
                      <dd>{toGrace > 0 ? duration(toMaturity > 0 ? toMaturity : toGrace) : 'can be closed'}</dd>
                    </div>
                  )}
                </dl>
                {me && <p className="actions">{repoActions(r)}</p>}
              </article>
            );
          })}
        </div>
      </section>

      <div hidden={tab !== 'lend'}>
        {sample && (
          <section className="ticket sample" aria-labelledby="sample-h">
            <h2 id="sample-h">A test offer that is open now, for 100 shares</h2>
            <dl>
              <div>
                <dt>You pay for the shares</dt>
                <dd>{fmt(sample.cash)} USDC</dd>
              </div>
              <div>
                <dt>You lock as a bond, and get back</dt>
                <dd>{fmt(sample.bond)} USDC</dd>
              </div>
              <div className="total">
                <dt>You earn in three days</dt>
                <dd>{fmt(sample.earns)} USDC</dd>
              </div>
            </dl>
            <p>
              {pct(sample.offer.rate_bps)} a year on {fmt(perShare(sample.offer.price, asset(sample.offer.asset).decimals))} USDC a share, from offer #{String(sample.offer.id)}.
            </p>
          </section>
        )}
        <section className="panel" aria-labelledby="terms-h">
          <h2 id="terms-h">What you take on</h2>
          <dl className="rules">
            <div>
              <dt>You earn the rate</dt>
              <dd>The seller pays your price plus interest for the time used, with one day as the minimum on a longer term, and gets the shares back.</dd>
            </div>
            <div>
              <dt>You hold the shares meanwhile</dt>
              <dd>They sit in your own approved account. The contract never holds them.</dd>
            </div>
          </dl>
          <h2>How you can lose</h2>
          <dl className="rules lose">
            <div>
              <dt>The seller may walk away</dt>
              <dd>Then you keep the shares and your bond comes back. If the fund is worth less than your price, that loss is yours.</dd>
            </div>
            <div>
              <dt>If you do not return the shares</dt>
              <dd>The seller collects your bond and keeps your cash.</dd>
            </div>
          </dl>
        </section>
        {me && s ? (
          <PostForm me={me} share={s} ask={setAsking} />
        ) : (
          <p className="muted">Connect a wallet above to post an offer.</p>
        )}
      </div>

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
