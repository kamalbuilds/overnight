import { Networks, rpc } from '@stellar/stellar-sdk';
import { MAINNET_RPC, REPO_URL, SPIKO_API, SPIKO_TOKENS } from '../config.ts';
import { view } from '../lib/chain.ts';
import { short } from '../lib/format.ts';
import { Account, Failure, useLoad } from '../ui.tsx';

const SCHEDULE = 'https://docs.spiko.io/embedded/distributor_api_recipes/order_lifecycle';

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
        <a href="https://ascend.gl/blog/first-institutional-repo-on-stellar" target="_blank" rel="noreferrer">
          Ascend’s repo on Stellar
        </a>{' '}
        keeps the collateral in a smart contract opened for its client. Here the shares never enter a contract. They only move
        between holders the issuer has already approved.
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

/** Counts from evidence/holders.md, which holds the method. They need an event archive, so the browser cannot read them again. */
const HOLDERS = [
  { what: 'SAFO holders', n: '1,250', when: '28 Dec 2026' },
  { what: 'USTBL holders', n: '453', when: '28 Dec 2026' },
  { what: 'SAFO transfers between holders', n: '123', when: '7 days, 21 to 28 Dec 2026' },
  { what: 'USTBL transfers between holders', n: '3', when: '7 days, 21 to 28 Dec 2026' },
];

function Need() {
  return (
    <section className="panel" aria-labelledby="need-h">
      <h2 id="need-h">For holders who already exist and cannot use a pool</h2>
      <dl className="metrics">
        {HOLDERS.map((h) => (
          <div key={h.what}>
            <dt>{h.what}</dt>
            <dd>{h.n}</dd>
            <span className="muted">{h.when}</span>
          </div>
        ))}
        <div>
          <dt>Spiko instant withdrawal</dt>
          <dd>€500,000</dd>
          <span className="muted">a day, euros only</span>
        </div>
      </dl>
      <p>
        Spiko pays out{' '}
        <a href="https://docs.spiko.io/documentation/account_management/deposits_withdrawals" target="_blank" rel="noreferrer">
          instantly in euros only, up to €500,000 a day
        </a>
        . A dollar withdrawal follows the fund’s daily schedule, on business days. Holders do move shares outside it: on Sunday
        27 December two USTBL transfers between wallets carried{' '}
        <a href="https://stellar.expert/explorer/public/tx/372e768fb7ff4b5bfb5e02ba9de86febda03ad2aab35d9f9090a72aea0b018d2" target="_blank" rel="noreferrer">
          753,708
        </a>{' '}
        and{' '}
        <a href="https://stellar.expert/explorer/public/tx/cf186700ffd4a2532c64b9f25aa71ba2cdc82af6fafe4f230415ba35cbb00b99" target="_blank" rel="noreferrer">
          76,755
        </a>{' '}
        shares. The one contract we found on
        Spiko’s mainnet allowlist is Spiko’s own redemption contract. We found no pool that can take these shares.
      </p>
      <p className="muted">
        Stellar mainnet, read 28 Dec 2026.{' '}
        <a href={`${REPO_URL}/blob/main/evidence/holders.md`} target="_blank" rel="noreferrer">
          Sources, method and transfers to open
        </a>
      </p>
    </section>
  );
}

export function Why() {
  return (
    <>
      <div className="lead">
        <h1>The fund keeps office hours</h1>
        <p>
          <a href={SCHEDULE} target="_blank" rel="noreferrer">
            Spiko’s order schedule
          </a>{' '}
          closes at 11:30 AM Paris time for USTBL and 3 PM for SAFO. Later orders wait for the next business day.{' '}
          <a href={`${REPO_URL}/blob/main/evidence/schedule.md`} target="_blank" rel="noreferrer">
            Quoted and read 28 Dec 2026
          </a>
          .
        </p>
      </div>
      <Need />
      <Shares />
    </>
  );
}
