import { Figure, Note, PageHead, SectionHead } from '../components/site.tsx';
import { DEPLOYMENT } from '../config.ts';
import { getAsset, getRepo } from '../lib/desk.ts';
import { fmt } from '../lib/format.ts';
import { Failure, TxLink, useLoad } from '../ui.tsx';

const CLAIMED = DEPLOYMENT?.steps.find((s) => s.step.startsWith('claim_failed repo'));
const CLAIMED_REPO = BigInt(/repo (\d+)/.exec(CLAIMED?.step ?? '')?.[1] ?? 0);

const RULES = [
  ['The lender cannot deliver the shares', 'The seller keeps the cash, pays nothing, and receives the lender’s bond.'],
  ['The contract cannot pull the shares back by itself', 'The seller asks for the shares back. The lender signs them over within a window, or the seller is paid the bond.'],
  ['The seller does not buy back', 'After the grace period the lender keeps the shares and gets the bond back.'],
  ['A price moves', 'No price feed is read. The lender’s own bid is the price, fixed for the term.'],
];

/** A lender that never gave the shares back, read from the chain. */
function FailedLender() {
  const { data, error } = useLoad(async () => {
    const repo = await getRepo(CLAIMED_REPO);
    return { repo, share: await getAsset(repo.asset) };
  }, []);
  if (!CLAIMED?.hash) return null;
  return (
    <section aria-labelledby="failed-h">
      <SectionHead
        id="failed-h"
        title={data ? `This seller ended with ${fmt(data.repo.cash + data.repo.bond)} USDC instead of the shares` : 'A lender who never gave the shares back'}
      />
      <div className="grid gap-6">
        <Failure error={error} />
        {data && (
          <dl className="grid gap-x-10 gap-y-6 rounded-xl border bg-card p-6 sm:grid-cols-3">
            <Figure label="The seller sold for">{fmt(data.repo.cash)} USDC</Figure>
            <Figure label="The lender’s bond">{fmt(data.repo.bond)} USDC</Figure>
            <Figure label="The seller kept" note="the cash plus the bond">
              {fmt(data.repo.cash + data.repo.bond)} USDC
            </Figure>
          </dl>
        )}
        <div className="grid max-w-[68ch] gap-4 text-[17px] leading-7">
        {data && (
          <p>
            Repo #{String(data.repo.id)}: the seller sold {fmt(data.repo.units, data.share.decimals)} {data.share.code} for{' '}
            {fmt(data.repo.cash)} USDC, then paid {fmt(data.repo.owed)} USDC to get them back. The lender missed the deadline.
            The seller’s claim returned that payment and moved the lender’s {fmt(data.repo.bond)} USDC bond to the seller.
          </p>
        )}
        <p>
          <TxLink hash={CLAIMED.hash} />
        </p>
        <Note tone="warn">
          You see the bond amount before you sign. If the shares are worth more than cash and bond together, the bond does not
          cover the difference.
        </Note>
        </div>
      </div>
    </section>
  );
}

export function Safety() {
  return (
    <>
      <PageHead title="If the other side fails">Each outcome is fixed when the repo opens. Nobody decides it afterwards.</PageHead>
      <div className="grid gap-20 pt-14">
        <FailedLender />
        <section aria-labelledby="rules-h">
          <SectionHead id="rules-h" title="Who ends up with what" />
          <dl className="divide-y overflow-hidden rounded-xl border bg-card">
            {RULES.map(([what, then]) => (
              <div key={what} className="grid gap-1 px-5 py-5 sm:px-6 md:grid-cols-[1fr_1.4fr] md:gap-10">
                <dt className="text-[17px] leading-7 font-semibold">{what}</dt>
                <dd className="text-[17px] leading-7 text-muted-foreground">{then}</dd>
              </div>
            ))}
          </dl>
        </section>
      </div>
    </>
  );
}
