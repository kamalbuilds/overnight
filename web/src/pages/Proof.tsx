import { DEPLOYMENT, SEALED, USDC } from '../config.ts';
import { balance } from '../lib/chain.ts';
import { SIGNED, getAsset, getRepo, recordedRepo } from '../lib/desk.ts';
import { fmt, pct, repoHashes } from '../lib/format.ts';
import { Button } from '@/components/ui/button';
import { Figure, PageHead, SectionHead, StepItem, prose } from '../components/site.tsx';
import { Link, href } from '../router.tsx';
import { Account, Failure, TxLink, cents, useLoad } from '../ui.tsx';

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
    <section aria-labelledby="done-h" aria-busy={loading}>
      <SectionHead id="done-h" title={repo ? `Repo #${repo.id} on testnet: finished, the shares came back` : 'A finished repo on testnet'} />
      {!done && (
        <p className={prose}>
          This build has no record of a finished repo. <a className="underline underline-offset-4" href={href('/try')}>Run one now</a>.
        </p>
      )}
      <div className="grid gap-6">
        <Failure error={error && { message: `Could not read the desk, so this is the record. ${error.message}` }} />
        {done && (
          <dl className="grid gap-x-10 gap-y-6 rounded-xl border bg-card p-6 sm:grid-cols-2 lg:grid-cols-5">
            <Figure label="Shares sold and returned">{units}</Figure>
            <Figure label="Price paid">{fmt(done.repo.cash)} USDC</Figure>
            <Figure label="Lender’s bond">{fmt(done.repo.bond)} USDC</Figure>
            <Figure label={`Desk holds now, ${done.share.code}`}>{cents(done.deskShares, done.share.decimals)}</Figure>
            <Figure label="Desk holds now, USDC">{cents(done.deskCash)}</Figure>
          </dl>
        )}
        <ol className="rounded-xl border bg-card p-6" aria-label="The three steps of the repo">
          {steps.map((s, i) => (
            <StepItem key={s.name} n={i + 1} state="done" last={i === steps.length - 1} title={s.name}>
              <p className="text-[15px] leading-6 text-muted-foreground">
                {s.text}
                {s.hash && (
                  <>
                    {' '}
                    <TxLink hash={s.hash} />
                  </>
                )}
              </p>
              {repo && (
                <dl data-trail className="mt-3 grid gap-x-8 gap-y-2 text-[15px] md:grid-cols-2">
                  <div>
                    <dt className="text-[13px] text-muted-foreground">
                      Seller <Account id={repo.seller} />
                    </dt>
                    <dd>{s.seller}</dd>
                  </div>
                  <div>
                    <dt className="text-[13px] text-muted-foreground">
                      Lender <Account id={repo.lender} />
                    </dt>
                    <dd>{s.lender}</dd>
                  </div>
                </dl>
              )}
            </StepItem>
          ))}
        </ol>
        {done && (
          <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm text-muted-foreground">
            <span>
              {loading ? 'Reading it again on testnet. Last read' : 'Read'} {done.readAt.toLocaleString()} from the desk contract{' '}
              <Account id={DEPLOYMENT!.desk} />
            </span>
            <Button variant="outline" size="sm" className="h-11 sm:h-8" onClick={() => void reload()} disabled={loading}>
              Read again
            </Button>
          </p>
        )}
      </div>
    </section>
  );
}

function SealedCash() {
  const price = SEALED?.audit?.find((a) => a.what === 'price');
  if (!SEALED || !price) return null;
  return (
    <section aria-labelledby="sealed-h">
      <SectionHead id="sealed-h" title="Keep the price out of the public record" />
      <div className={`${prose} grid gap-4`}>
        <p>
          In a sealed repo the price, the buy back price and the bond move on OpenZeppelin’s confidential token. The issuer
          still sees who holds its shares. The amounts are not published in readable form. Both parties and the auditor they
          name can read them. OpenZeppelin states that these proofs carry no full zero-knowledge guarantee, so this keeps amounts
          off the public record and does not promise secrecy against analysis.
        </p>
        <p>
          <TxLink hash={price.hash} /> is one sale. The explorer shows 10 shares moving and an encrypted amount. The auditor key
          of that run reads <strong>{price.usdc} USDC</strong>.
        </p>
        <div>
          <Button asChild size="lg">
            <Link to="/try/sealed">Run a sealed repo</Link>
          </Button>
        </div>
      </div>
    </section>
  );
}

export function Proof() {
  return (
    <>
      <PageHead title="Every step has a transaction">Read from Stellar testnet by your browser. Open any of them in the explorer.</PageHead>
      <div className="grid gap-20 pt-14">
        <Finished />
        <SealedCash />
      </div>
    </>
  );
}
