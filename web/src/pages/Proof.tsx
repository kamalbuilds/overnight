import { DEPLOYMENT, SEALED, USDC } from '../config.ts';
import { balance } from '../lib/chain.ts';
import { SIGNED, getAsset, getRepo, recordedRepo } from '../lib/desk.ts';
import { fmt, pct, repoHashes } from '../lib/format.ts';
import { Link, href } from '../router.tsx';
import { Account, Failure, TxLink, useLoad } from '../ui.tsx';

const RECORD = DEPLOYMENT?.home;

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
          This build has no record of a finished repo. <a href={href('/try')}>Run one now</a>.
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
        <Link className="btn" to="/try/sealed">          Run a sealed repo
        </Link>
      </p>
    </section>
  );
}

export function Proof() {
  return (
    <>
      <div className="lead">
        <h1>Every step has a transaction</h1>
        <p>Read from Stellar testnet by your browser. Open any of them in the explorer.</p>
      </div>
      <Finished />
      <SealedCash />
    </>
  );
}
