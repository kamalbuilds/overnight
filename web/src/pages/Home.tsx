import { useEffect, useState } from 'react';
import { BENJI, HORIZON_MAINNET } from '../config.ts';
import { Failure, useLoad } from '../ui.tsx';

const QUERY = `${HORIZON_MAINNET}/assets?asset_code=${BENJI.code}&asset_issuer=${BENJI.issuer}`;

type Facts = { supply: string; holders: number; contracts: number; held: string; readAt: Date };

async function readBenji(): Promise<Facts> {
  const res = await fetch(QUERY, { signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`status code ${res.status}`);
  const r = (await res.json())._embedded.records[0];
  return {
    supply: Math.round(Number(r.balances.authorized)).toLocaleString('en-US'),
    holders: r.accounts.authorized,
    contracts: r.num_contracts,
    held: Math.round(Number(r.contracts_amount)).toLocaleString('en-US'),
    readAt: new Date(),
  };
}

const PHASES = [
  {
    name: 'Offer',
    text: 'A lender places USDC and a bond in the contract and names a price and a rate. The shares have not moved.',
  },
  {
    name: 'Sell',
    text: 'The seller sells. Shares go straight to the lender’s wallet and the USDC leaves the contract for the seller, or for whoever the seller owes.',
  },
  {
    name: 'Buy back',
    text: 'The seller pays the price plus interest into the contract. The same number of shares goes straight back from the lender’s wallet.',
  },
];

function Flow() {
  const [phase, setPhase] = useState(0);
  const [auto, setAuto] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    if (!auto) return;
    const t = setInterval(() => setPhase((p) => (p + 1) % 3), 3800);
    return () => clearInterval(t);
  }, [auto]);
  const sharesAt = phase === 1 ? 'Lender' : 'Seller';
  return (
    <section className="panel flow" aria-labelledby="flow-h">
      <h2 id="flow-h">Shares pass wallet to wallet. The contract holds only cash.</h2>
      <div className={`stage p${phase}`} aria-hidden="true">
        <div className="wallet left">
          <strong>Seller</strong>
          <span>wallet approved by the fund</span>
        </div>
        <div className="wallet right">
          <strong>Lender</strong>
          <span>wallet approved by the fund</span>
        </div>
        <div className="lane">direct transfer</div>
        <div className="box">
          <strong>Contract</strong>
          <span>cash only, 0 shares</span>
        </div>
        <span key={`s${phase}`} className="piece shares">
          shares
        </span>
        <span key={`c${phase}`} className="piece usdc">
          USDC
        </span>
        <span className="piece bond">bond</span>
      </div>
      <div className="phases" role="group" aria-label="Step of the trade">
        {PHASES.map((p, i) => (
          <button
            key={p.name}
            className="seg"
            aria-pressed={phase === i}
            onClick={() => {
              setAuto(false);
              setPhase(i);
            }}
          >
            {i + 1}. {p.name}
          </button>
        ))}
        <button className="ghost" onClick={() => setAuto((a) => !a)}>
          {auto ? 'Pause' : 'Play'}
        </button>
      </div>
      <p className="phase-text">
        {PHASES[phase].text} <span className="sr">Shares are now in the {sharesAt} wallet.</span>
      </p>
    </section>
  );
}

function Benji() {
  const { data, error, loading, reload } = useLoad(readBenji, []);
  return (
    <section className="panel" aria-labelledby="benji-h">
      <h2 id="benji-h">BENJI on Stellar mainnet, read by your browser now</h2>
      <dl className="metrics">
        <div>
          <dt>Shares held by approved accounts</dt>
          <dd>{data?.supply ?? '…'}</dd>
        </div>
        <div>
          <dt>Authorized accounts</dt>
          <dd>{data?.holders.toLocaleString('en-US') ?? '…'}</dd>
        </div>
        <div>
          <dt>Contracts holding it</dt>
          <dd>{data?.contracts ?? '…'}</dd>
        </div>
        <div>
          <dt>Shares held in contracts</dt>
          <dd>{data?.held ?? '…'}</dd>
        </div>
      </dl>
      <Failure error={error} />
      <p className="muted">
        {data ? `Read ${data.readAt.toLocaleString()} from Horizon. ` : loading ? 'Reading Horizon. ' : ''}
        <a href={QUERY} target="_blank" rel="noreferrer">
          Raw query
        </a>{' '}
        <button className="link" onClick={() => void reload()} disabled={loading}>
          Read again
        </button>
      </p>
      <p>
        Franklin Templeton, the issuer, approves each holder and can revoke or claw back. A lending pool needs that
        approval for itself before it can take a single share. Overnight needs no approval, because title passes from
        one approved holder to another and the contract never holds a share.
      </p>
    </section>
  );
}

export function Home() {
  return (
    <>
      <div className="lead">
        <h1>Sell your fund shares for USDC now, and buy the same shares back later at a price fixed today.</h1>
        <p>
          For treasury and fund desks that hold permissioned shares and need cash outside the redemption window, and for
          approved holders who want a short, secured return on idle USDC.
        </p>
        <p className="actions">
          <a className="btn primary" href="#/try">
            Try it on testnet, no wallet needed
          </a>
          <a className="btn" href="#/desk">
            Open the desk
          </a>
        </p>
      </div>
      <Flow />
      <Benji />
      <section className="panel" aria-labelledby="rules-h">
        <h2 id="rules-h">What happens when something goes wrong</h2>
        <dl className="rules">
          <div>
            <dt>The lender cannot deliver the shares</dt>
            <dd>The seller keeps the cash, pays nothing, and receives the lender’s bond.</dd>
          </div>
          <div>
            <dt>The seller does not buy back</dt>
            <dd>After the grace period the lender keeps the shares and gets the bond back.</dd>
          </div>
          <div>
            <dt>A price moves</dt>
            <dd>No price feed is read. The lender’s own bid is the price, fixed for the term.</dd>
          </div>
        </dl>
      </section>
    </>
  );
}
