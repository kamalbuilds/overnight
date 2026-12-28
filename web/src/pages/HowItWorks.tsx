import { ArrowRight } from 'lucide-react';
import { PageHead, SectionHead } from '../components/site.tsx';
import { Link } from '../router.tsx';

const STEPS = [
  {
    name: 'A lender posts an offer',
    says: 'It names a price, a yearly rate and a term. The USDC and a bond are locked in the desk with it.',
    seller: 'Holds the shares',
    desk: 'USDC and the bond',
    lender: 'Waits',
  },
  {
    name: 'You sell',
    says: 'The shares go straight to the lender’s wallet and the USDC comes to yours, in one transaction.',
    seller: 'Holds the USDC',
    desk: 'The bond',
    lender: 'Holds the shares',
  },
  {
    name: 'You buy back',
    says: 'You pay the price plus interest for the time you used, with one day as the minimum on a longer term. The same number of shares returns.',
    seller: 'Holds the shares',
    desk: 'Nothing of this repo',
    lender: 'Price, interest and bond',
  },
];

const MORE = [
  {
    title: 'Longer than planned',
    says: 'Roll the repo to a new lender and settle only the difference, or buy back part and roll the rest.',
    to: '/try/roll',
    go: 'Roll part of a repo',
  },
  {
    title: 'Out of the public record',
    says: 'In a sealed repo the price and the bond move as encrypted amounts. Both parties and their auditor can read them.',
    to: '/try/sealed',
    go: 'Run a sealed repo',
  },
  {
    title: 'From a treasury',
    says: 'A treasury gives a key the right to post offers up to a limit, for one asset, until a date.',
    to: '/try/treasury',
    go: 'Run a limited key',
  },
];

const cell = 'grid gap-0.5 md:block';
const tag = 'text-[13px] text-muted-foreground md:hidden';

export function HowItWorks() {
  return (
    <>
      <PageHead title="A sale with a way back">A repo is two trades agreed at once: sell today, buy back later at a known price.</PageHead>
      <section className="pt-14" aria-label="The three steps and who holds what">
        <div className="overflow-hidden rounded-xl border bg-card">
          <div aria-hidden="true" className="hidden grid-cols-[1.5fr_1fr_1fr_1fr] gap-x-6 border-b px-6 py-3 text-[13px] font-medium text-muted-foreground md:grid">
            <span>Step</span>
            <span>Seller holds</span>
            <span>Desk holds</span>
            <span>Lender holds</span>
          </div>
          <ol className="divide-y">
            {STEPS.map((s, i) => (
              <li key={s.name} className="grid gap-x-6 gap-y-3 px-5 py-6 text-[15px] sm:px-6 md:grid-cols-[1.5fr_1fr_1fr_1fr]">
                <div className="flex gap-4">
                  <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-full border text-[13px] font-semibold tabular-nums">
                    {i + 1}
                  </span>
                  <div>
                    <h2 className="text-[17px] leading-7 font-semibold">{s.name}</h2>
                    <p className="mt-1 text-muted-foreground">{s.says}</p>
                  </div>
                </div>
                <div className={cell}>
                  <span className={tag}>Seller holds</span>
                  <span className={s.seller.includes('shares') ? 'font-medium text-brand' : undefined}>{s.seller}</span>
                </div>
                <div className={cell}>
                  <span className={tag}>Desk holds</span>
                  <span>{s.desk}</span>
                </div>
                <div className={cell}>
                  <span className={tag}>Lender holds</span>
                  <span className={s.lender.includes('shares') ? 'font-medium text-brand' : undefined}>{s.lender}</span>
                </div>
              </li>
            ))}
          </ol>
        </div>
      </section>
      <section className="py-16" aria-labelledby="more-h">
        <SectionHead id="more-h" title="Three ways to go further" />
        <div className="grid gap-5 md:grid-cols-3">
          {MORE.map((m) => (
            <div key={m.title} className="flex flex-col rounded-xl border bg-card p-6">
              <h3 className="text-[17px] font-semibold">{m.title}</h3>
              <p className="mt-2 flex-1 text-[15px] leading-6 text-muted-foreground">{m.says}</p>
              <Link to={m.to} className="mt-5 inline-flex min-h-11 items-center gap-1.5 text-[15px] font-medium text-brand hover:underline">
                {m.go} <ArrowRight aria-hidden="true" className="size-4" />
              </Link>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
