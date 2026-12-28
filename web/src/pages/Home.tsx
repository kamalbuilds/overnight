import { Networks, rpc } from '@stellar/stellar-sdk';
import { DEPLOYMENT, MAINNET_RPC, REPO_URL, SEALED, SPIKO_API, SPIKO_TOKENS, USDC } from '../config.ts';
import { balance, view } from '../lib/chain.ts';
import { SIGNED, allOffers, getAsset, getRepo, recordedOffer, recordedRepo } from '../lib/desk.ts';
import { bondFor, cashFor, fmt, interest, pct, repoHashes, scale, short } from '../lib/format.ts';
import { Account, Failure, TxLink, useLoad } from '../ui.tsx';
import { playOnOpen } from './TryIt.tsx';

const RECORD = DEPLOYMENT?.home;
const SCHEDULE = 'https://docs.spiko.io/embedded/distributor_api_recipes/order_lifecycle';

/** The recorded repo, so the page has it on first paint. The desk's balances and the repo are then read again. */
const recorded = RECORD && {
  repo: recordedRepo(RECORD),
  share: RECORD.share,
  deskShares: 0n,
  deskCash: BigInt(RECORD.desk_cash),
  readAt: new Date(RECORD.read_at),
};
async function readFinished() {
  if (!recorded) return undefined;
  const { asset, id } = recorded.repo;
  const desk = DEPLOYMENT!.desk;
  const [repo, share, deskShares, deskCash] = await Promise.all([
    getRepo(id),
    getAsset(asset),
    balance(asset, desk),
    balance(USDC.sac, desk),
  ]);
  return { repo, share, deskShares: deskShares ?? 0n, deskCash: deskCash ?? 0n, readAt: new Date() };
}

function Finished() {
  const { data: done, error, loading, reload } = useLoad(readFinished, [], recorded);
  const repo = done?.repo;
  const units = done ? `${fmt(done.repo.units, done.share.decimals)} ${done.share.code}` : '';
  // repo ids start at 1, so 0 matches nothing
  const tx = repoHashes(DEPLOYMENT?.steps ?? [], repo?.id ?? 0n);
  const signed = repo?.delivery === SIGNED;
  const interestRule = repo ? `${fmt(repo.cash)} USDC plus interest at ${pct(repo.rate_bps)} a year` : '';
  const steps = [
    {
      name: 'Offer',
      text: 'The lender locks USDC and a bond, and names the price.',
      seller: repo && `Holds ${units}`,
      lender: repo && `${fmt(repo.cash)} USDC and ${fmt(repo.bond)} bond locked in the desk`,
    },
    {
      name: 'Sell',
      text: 'Shares go wallet to wallet and the seller gets the USDC.',
      seller: repo && `Sold ${units} for ${fmt(repo.cash)} USDC`,
      lender: repo && `Holds ${units}; bond stays locked`,
      hash: tx.sell,
    },
    {
      name: 'Buy back',
      text: 'The seller pays price plus interest and the same number of shares returns.',
      seller: repo && `Has ${units} back; paid ${signed ? `${fmt(repo.owed)} USDC` : interestRule}`,
      lender:
        repo &&
        `Returned the shares; credited ${signed ? `${fmt(repo.owed)} USDC` : 'price, interest'} and the ${fmt(repo.bond)} bond`,
      hash: tx.buyBack,
    },
  ];
  return (
    <section className="panel" aria-labelledby="done-h" aria-busy={loading}>
      <h2 id="done-h">
        {repo ? `Repo #${repo.id} on testnet: finished, the shares came back` : 'A finished repo on testnet'}
      </h2>
      {!done && (
        <p>
          This build has no record of a finished repo. <a href="#/try">Run one now</a>.
        </p>
      )}
      <Failure error={error && { message: `Could not read the desk, so this is the record. ${error.message}` }} />
      {done && (
        <dl className="metrics">
          <div>
            <dt>Shares sold and returned</dt>
            <dd>{units}</dd>
          </div>
          <div>
            <dt>Price paid</dt>
            <dd>{fmt(done.repo.cash)} USDC</dd>
          </div>
          <div>
            <dt>Lender’s bond</dt>
            <dd>{fmt(done.repo.bond)} USDC</dd>
          </div>
          <div>
            <dt>Desk holds now, {done.share.code}</dt>
            <dd>{fmt(done.deskShares, done.share.decimals)}</dd>
          </div>
          <div>
            <dt>Desk holds now, USDC</dt>
            <dd>{fmt(done.deskCash)}</dd>
          </div>
        </dl>
      )}
      <ol className="trail">
        {steps.map((s, i) => (
          <li key={s.name}>
            <p>
              <strong>
                {i + 1}. {s.name}.
              </strong>{' '}
              {s.text}
              {s.hash && (
                <>
                  {' '}
                  <TxLink hash={s.hash} />
                </>
              )}
            </p>
            {repo && (
              <dl>
                <div>
                  <dt>
                    Seller <Account id={repo.seller} />
                  </dt>
                  <dd>{s.seller}</dd>
                </div>
                <div>
                  <dt>
                    Lender <Account id={repo.lender} />
                  </dt>
                  <dd>{s.lender}</dd>
                </div>
              </dl>
            )}
          </li>
        ))}
      </ol>
      {done && (
        <p className="muted" role="status">
          {loading ? 'Reading it again on testnet. Last read' : 'Read'} {done.readAt.toLocaleString()} from the desk contract{' '}
          <Account id={DEPLOYMENT!.desk} />
          <button className="link" onClick={() => void reload()} disabled={loading}>
            Read again
          </button>
        </p>
      )}
    </section>
  );
}

const THREE_DAYS = 259_200n;

/** Our standing three day offer: the newest one still open, or the newest one. */
async function readWeekend() {
  if (!RECORD) return undefined;
  const first = recordedOffer(RECORD);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const ours = (await allOffers()).filter(
    (o) => o.lender === first.lender && o.asset === first.asset && o.term_secs === THREE_DAYS,
  );
  const live = ours.filter((o) => o.expires_at > now && o.units_left > 0n).at(-1);
  return { offer: live ?? ours.at(-1) ?? first, state: live ? 'live' : 'closed' };
}

function Weekend() {
  const { data, error } = useLoad(readWeekend, [], RECORD && { offer: recordedOffer(RECORD), state: 'reading' });
  if (!data) return null;
  const { offer, state } = data;
  const { code, decimals } = RECORD!.share;
  const lot = 100n * scale(decimals);
  const units = state === 'live' && offer.units_left < lot ? offer.units_left : lot;
  const cash = cashFor(units, offer.price);
  const cost = interest(cash, offer.rate_bps, offer.term_secs);
  const shares = `${fmt(units, decimals)} ${code}`;
  return (
    <section className="panel" aria-labelledby="week-h">
      <h2 id="week-h">You need dollars on Friday afternoon</h2>
      <div className="week">
        <ol className="days" aria-hidden="true">
          <li>Fri</li>
          <li>Sat</li>
          <li>Sun</li>
          <li>Mon</li>
        </ol>
        <h3>Redeem with the fund</h3>
        <p className="span wait">
          <span>Order placed after the cut-off waits</span>
          <span>Executed Monday, 4 to 8 PM Paris time</span>
        </p>
        <h3>Sell on the desk</h3>
        <p className="span paid">
          <span>
            <strong>{fmt(cash)} USDC</strong> in your wallet, in the same transaction
          </span>
          <span>
            Buy back for <strong>{fmt(cash + cost)} USDC</strong>
          </span>
        </p>
      </div>
      <Failure error={error} />
      <p>
        Three days of cash cost <strong>{fmt(cost)} USDC</strong> on {shares} (test token). That is {pct(offer.rate_bps)} a
        year, at the price of{' '}
        {state === 'live' ? `offer #${offer.id}, open on the desk now` : `offer #${offer.id}${state === 'closed' ? ', which has closed' : ''}`}.
        The same number of shares comes back, so what they gain over the weekend is yours. If the lender fails, you keep the
        cash and take a bond of {fmt(bondFor(cash, offer.bond_bps))} USDC. <a href="#/desk">See it on the desk</a>.
      </p>
      <p className="muted">
        <a href={SCHEDULE} target="_blank" rel="noreferrer">
          Spiko’s order schedule
        </a>
        , <a href={`${REPO_URL}/blob/main/evidence/schedule.md`} target="_blank" rel="noreferrer">quoted and read 28 Dec 2026</a>: the
        cut-off is 11:30 AM Paris time for USTBL and 3 PM for SAFO, and later orders wait for the next
        business day.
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

const CLAIMED = DEPLOYMENT?.steps.find((s) => s.step.startsWith('claim_failed repo'));
const CLAIMED_REPO = BigInt(/repo (\d+)/.exec(CLAIMED?.step ?? '')?.[1] ?? 0);

/** A lender that never gave the shares back, read from the chain. */
function FailedLender() {
  const { data, error } = useLoad(async () => {
    const repo = await getRepo(CLAIMED_REPO);
    return { repo, share: await getAsset(repo.asset) };
  }, []);
  if (!CLAIMED?.hash) return null;
  return (
    <section className="panel" aria-labelledby="failed-h">
      <h2 id="failed-h">A lender who never gave the shares back</h2>
      <Failure error={error} />
      {data && (
        <p>
          Repo #{String(data.repo.id)}: the seller sold {fmt(data.repo.units, data.share.decimals)} {data.share.code} for{' '}
          {fmt(data.repo.cash)} USDC, then paid {fmt(data.repo.owed)} USDC to get them back. The lender missed the deadline.
          The seller’s claim returned that payment and moved the lender’s {fmt(data.repo.bond)} USDC bond to the seller. The
          seller ended with <strong>{fmt(data.repo.cash + data.repo.bond)} USDC</strong> instead of the shares.
        </p>
      )}
      <p>
        <TxLink hash={CLAIMED.hash} /> The seller sees this amount before signing. If the shares are worth more than it, the
        bond does not cover the difference.
      </p>
    </section>
  );
}

function SealedCash() {
  const price = SEALED?.audit?.find((a) => a.what === 'price');
  if (!SEALED || !price) return null;
  return (
    <section className="panel" aria-labelledby="sealed-h">
      <h2 id="sealed-h">Keep the price out of the public record</h2>
      <p>
        In a sealed repo the price, the buy back price and the bond move on OpenZeppelin’s confidential token. The issuer
        still sees who holds its shares. The amounts are not published in readable form. Both parties and the auditor they
        name can read them. OpenZeppelin states that these proofs carry no full zero-knowledge guarantee, so this keeps amounts
        off the public record and does not promise secrecy against analysis.
      </p>
      <p>
        <TxLink hash={price.hash} /> is one sale. The explorer shows 10 shares moving and an encrypted amount. The auditor
        key of that run reads <strong>{price.usdc} USDC</strong>.
      </p>
      <p className="actions">
        <a className="btn" href="#/try" onClick={() => sessionStorage.setItem('overnight.try.run', 'sealed')}>
          Run a sealed repo
        </a>
      </p>
    </section>
  );
}

export function Home() {
  return (
    <>
      <div className="lead">
        <h1>Sell your fund shares for USDC on Friday. Buy the same shares back on Monday, at a price fixed today.</h1>
        <p>
          <strong>
            Redeem Spiko’s dollar funds after the Friday cut-off, and the order is not executed until Monday evening.
          </strong>{' '}
          The desk takes the sale at any hour, and you keep your position.
        </p>
        <p>
          For treasury and fund desks that hold permissioned shares, and for approved holders who want a short, secured return
          on idle USDC.
        </p>
        <p className="actions">
          <a className="btn primary" href="#/try" onClick={playOnOpen}>
            Play the whole repo, no wallet needed
          </a>
          <a className="btn" href="#/desk">
            Open the desk
          </a>
        </p>
      </div>
      <Weekend />
      <Finished />
      <Need />
      <FailedLender />
      <SealedCash />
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
