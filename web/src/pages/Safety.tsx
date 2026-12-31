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

/** Stands where a chain figure will land, so nothing moves when it does. */
const Wait = ({ as = '00.00' }: { as?: string }) => (
  <span aria-hidden="true" className="animate-pulse rounded bg-muted-foreground/20 text-transparent select-none">
    {as}
  </span>
);

/** A lender that never gave the shares back, read from the chain. */
function FailedLender() {
  const { data, error } = useLoad(async () => {
    const repo = await getRepo(CLAIMED_REPO);
    return { repo, share: await getAsset(repo.asset) };
  }, []);
  if (!CLAIMED?.hash) return null;
  const usdc = (v?: bigint) => (v === undefined ? <Wait /> : fmt(v));
  const repo = data?.repo;
  const total = repo && repo.cash + repo.bond;
  // the failed read leaves no figures to wait for
  const show = !!data || !error;
  return (
    <section aria-labelledby="failed-h" aria-busy={!data && !error}>
      <SectionHead
        id="failed-h"
        title={
          show ? (
            <>This seller ended with <span className="tabular-nums">{usdc(total)}</span> USDC instead of the shares</>
          ) : (
            'A lender who never gave the shares back'
          )
        }
      />
      <div className="grid gap-6">
        <Failure error={error} />
        {!data && !error && (
          <p role="status" className="sr-only">
            Reading the repo from testnet.
          </p>
        )}
        {show && (
          <dl className="grid gap-x-10 gap-y-6 rounded-xl border bg-card p-6 sm:grid-cols-3">
            <Figure label="The seller sold for">{usdc(repo?.cash)} USDC</Figure>
            <Figure label="The lender’s bond">{usdc(repo?.bond)} USDC</Figure>
            <Figure label="The seller kept" note="the cash plus the bond">
              {usdc(total)} USDC
            </Figure>
          </dl>
        )}
        <div className="grid max-w-[68ch] gap-4 text-[17px] leading-7">
        {show && (
          <p>
            Repo #{String(CLAIMED_REPO)}: the seller sold {data ? fmt(data.repo.units, data.share.decimals) : <Wait />} {data?.share.code ?? <Wait as="tUSTBL" />} for{' '}
            {usdc(repo?.cash)} USDC, then paid {usdc(repo?.owed)} USDC to get them back. The lender missed the deadline.
            The seller’s claim returned that payment and moved the lender’s {usdc(repo?.bond)} USDC bond to the seller.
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
