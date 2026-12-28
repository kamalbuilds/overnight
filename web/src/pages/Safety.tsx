import { DEPLOYMENT } from '../config.ts';
import { getAsset, getRepo } from '../lib/desk.ts';
import { fmt } from '../lib/format.ts';
import { Failure, TxLink, useLoad } from '../ui.tsx';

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
      <h2 id="failed-h">
        {data ? `This seller ended with ${fmt(data.repo.cash + data.repo.bond)} USDC instead of the shares` : 'A lender who never gave the shares back'}
      </h2>
      <Failure error={error} />
      {data && (
        <p>
          Repo #{String(data.repo.id)}: the seller sold {fmt(data.repo.units, data.share.decimals)} {data.share.code} for{' '}
          {fmt(data.repo.cash)} USDC, then paid {fmt(data.repo.owed)} USDC to get them back. The lender missed the deadline.
          The seller’s claim returned that payment and moved the lender’s {fmt(data.repo.bond)} USDC bond to the seller.
        </p>
      )}
      <p>
        <TxLink hash={CLAIMED.hash} /> You see the bond amount before you sign. If the shares are worth more than cash and bond
        together, the bond does not cover the difference.
      </p>
    </section>
  );
}

export function Safety() {
  return (
    <>
      <div className="lead">
        <h1>If the other side fails</h1>
        <p>Each outcome is fixed when the repo opens. Nobody decides it afterwards.</p>
      </div>
      <FailedLender />
      <section className="panel" aria-labelledby="rules-h">
        <h2 id="rules-h">Who ends up with what</h2>
        <dl className="rules">
          <div>
            <dt>The lender cannot deliver the shares</dt>
            <dd>The seller keeps the cash, pays nothing, and receives the lender’s bond.</dd>
          </div>
          <div>
            <dt>The contract cannot pull the shares back by itself</dt>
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
