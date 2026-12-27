import { useEffect, useState } from 'react';
import { Networks, rpc } from '@stellar/stellar-sdk';
import { MAINNET_RPC, SPIKO_API, SPIKO_TOKENS } from '../config.ts';
import { view } from '../lib/chain.ts';
import { short } from '../lib/format.ts';
import { Failure, useLoad } from '../ui.tsx';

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

const mainnet = { server: new rpc.Server(MAINNET_RPC), passphrase: Networks.PUBLIC as string };

/** Token supply, decimals and symbol, straight from each token on Stellar mainnet. */
async function readSpiko() {
  const funds = await Promise.all(
    SPIKO_TOKENS.map(async (token) => {
      const [raw, decimals, symbol] = await Promise.all([
        view<bigint>(token, 'total_supply', [], mainnet),
        view<number>(token, 'decimals', [], mainnet),
        view<string>(token, 'symbol', [], mainnet),
      ]);
      return { token, symbol, supply: (raw / 10n ** BigInt(decimals)).toLocaleString('en-US') };
    }),
  );
  return { funds, readAt: new Date() };
}

function Shares() {
  const { data, error, loading, reload } = useLoad(readSpiko, []);
  return (
    <section className="panel" aria-labelledby="shares-h">
      <h2 id="shares-h">Fund shares that live in approved wallets</h2>
      <p>
        A permissioned fund share can only sit in a wallet its issuer has approved. A lending pool needs that approval
        for itself before it can take one share. A repo does not: title passes from one approved holder to another.
      </p>
      <p>
        Spiko’s money market funds are the first target. Spiko documents that investors can allowlist a wallet they hold
        themselves, and that{' '}
        <a href="https://docs.spiko.io/documentation/tokenization/transfers" target="_blank" rel="noreferrer">
          shares move between allowlisted wallets
        </a>
        . This app runs on testnet with a test share.
      </p>
      <p className="label">Shares issued on Stellar mainnet, read by your browser</p>
      <dl className="metrics">
        {SPIKO_TOKENS.map((token, i) => {
          const f = data?.funds[i];
          return (
            <div key={token}>
              <dt>{f?.symbol ?? 'Spiko fund'}</dt>
              <dd>{f?.supply ?? '…'}</dd>
              <a
                className="mono"
                href={`https://stellar.expert/explorer/public/contract/${token}`}
                target="_blank"
                rel="noreferrer"
              >
                token {short(token)}
              </a>
            </div>
          );
        })}
      </dl>
      <Failure error={error} />
      <p className="muted">
        {data ? `Read ${data.readAt.toLocaleString()}. ` : loading ? 'Reading mainnet. ' : ''}
        Token addresses as listed in{' '}
        <a href={SPIKO_API} target="_blank" rel="noreferrer">
          Spiko’s public API
        </a>
        .{' '}
        <button className="link" onClick={() => void reload()} disabled={loading}>
          Read again
        </button>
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
      <Shares />
      <section className="panel" aria-labelledby="rules-h">
        <h2 id="rules-h">What happens when something goes wrong</h2>
        <dl className="rules">
          <div>
            <dt>The lender cannot deliver the shares</dt>
            <dd>The seller keeps the cash, pays nothing, and receives the lender’s bond.</dd>
          </div>
          <div>
            <dt>The share token has no allowance</dt>
            <dd>The seller asks for the shares back. The lender signs them over within a window, or the seller is paid the bond.</dd>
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
