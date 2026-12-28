import { ArrowLeft, ArrowRight, Check, KeyRound, Landmark, Lock, Repeat2, ShieldCheck, Wallet } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Gap } from '../components/Gap.tsx';
import { Quote } from '../components/Quote.tsx';
import { Row, SectionHead, Wrap } from '../components/site.tsx';
import { TokenMark } from '../components/Token.tsx';
import { DEPLOYMENT, SEALED } from '../config.ts';
import { allOffers, recordedOffer } from '../lib/desk.ts';
import { bondFor, cashFor, fmt, interest, scale } from '../lib/format.ts';
import { Link } from '../router.tsx';
import { Failure, useLoad } from '../ui.tsx';

const RECORD = DEPLOYMENT?.home;
const DAY = 86_400n;

/** Our standing three day offer: the newest one still open, or the newest one. */
async function readWeekend() {
  if (!RECORD) return undefined;
  const first = recordedOffer(RECORD);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const ours = (await allOffers()).filter((o) => o.lender === first.lender && o.asset === first.asset && o.term_secs === 3n * DAY);
  const live = ours.filter((o) => o.expires_at > now && o.units_left > 0n).at(-1);
  return { offer: live ?? ours.at(-1) ?? first, state: live ? 'live' : 'closed' };
}

export const RUNS = [
  { to: '/try/spiko', icon: Wallet, name: 'A fund token, start to finish', says: 'Sell, ask for the shares, get them delivered.' },
  { to: '/try/classic', icon: ShieldCheck, name: 'A lender who fails', says: 'The seller keeps the cash and takes the bond.' },
  { to: '/try/roll', icon: Repeat2, name: 'Repay part, move the rest', says: 'A second lender takes over in one transaction.' },
  { to: '/try/sealed', icon: Lock, name: 'Sealed cash', says: 'The price moves as an encrypted amount.' },
  { to: '/try/treasury', icon: KeyRound, name: 'A treasury with a limited key', says: 'The key posts offers inside its owner’s limits.' },
].filter((r) => r.to !== '/try/sealed' || SEALED);

const Node = ({ icon: Icon, name, says }: { icon: typeof Wallet; name: string; says: string }) => (
  <div className="rounded-xl border bg-card p-5">
    <span className="grid size-10 place-items-center rounded-lg border bg-muted">
      <Icon aria-hidden="true" className="size-5" />
    </span>
    <h3 className="mt-4 text-[17px] font-semibold">{name}</h3>
    <p className="mt-0.5 text-sm text-muted-foreground">{says}</p>
  </div>
);

const Lane = ({ children, code, back }: { children: string; code: string; back?: boolean }) => {
  const Arrow = back ? ArrowLeft : ArrowRight;
  return (
    <div className={cn('flex items-center gap-3 text-sm font-medium', back && 'flex-row-reverse')}>
      <TokenMark code={code} className="size-6" />
      <span className="whitespace-nowrap">{children}</span>
      <span aria-hidden="true" className="h-px flex-1 bg-border" />
      <Arrow aria-hidden="true" className="size-4 text-muted-foreground" />
    </div>
  );
};

export function Home() {
  const { data, error } = useLoad(readWeekend, [], RECORD && { offer: recordedOffer(RECORD), state: 'reading' });
  if (!data || !RECORD) return <Wrap className="py-24 text-bad">This build has no record of the desk’s offers.</Wrap>;
  const { offer, state } = data;
  const { code, decimals } = RECORD.share;
  const cash = cashFor(100n * scale(decimals), offer.price);
  const cost = interest(cash, offer.rate_bps, 3n * DAY);
  const bond = bondFor(cash, offer.bond_bps);
  return (
    <>
      <Wrap className="grid items-center gap-x-16 gap-y-12 pt-14 pb-20 lg:grid-cols-[1fr_480px] lg:pt-20 lg:pb-24">
        <div>
          <h1 className="text-[40px] leading-[1.08] font-semibold tracking-[-0.025em] sm:text-[56px]">
            Sell fund shares Friday. Get them back Monday.
          </h1>
          <p className="mt-6 max-w-[48ch] text-lg leading-[1.6] text-muted-foreground">
            Overnight pays digital dollars (USDC) for tokenized fund shares in one transaction. The price to buy the same shares back is fixed
            before you sell.
          </p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Button asChild size="lg">
              <Link to="/try">
                Try it with test money <ArrowRight />
              </Link>
            </Button>
            <Button asChild size="lg" variant="outline">
              <Link to="/desk">Open the desk</Link>
            </Button>
          </div>
          <ul className="mt-10 grid gap-3 text-[15px] text-muted-foreground">
            {['No wallet needed for the trial', 'Shares go from wallet to wallet, never into a contract', 'The lender posts a bond that is yours if they fail'].map((t) => (
              <li key={t} className="flex items-center gap-2.5">
                <Check aria-hidden="true" className="size-4 shrink-0 text-brand" />
                {t}
              </li>
            ))}
          </ul>
        </div>
        <div>
          <Quote offer={offer} state={state} code={code} decimals={decimals} />
          <Failure error={error} />
        </div>
      </Wrap>

      <section className="border-t bg-muted/60 py-20 lg:py-24" aria-labelledby="gap-h">
        <Wrap>
          <SectionHead id="gap-h" title="The fund is closed for the weekend. The desk is not.">
            An order to redeem Spiko’s dollar funds after the Friday cut-off is executed on Monday evening. The same number of shares comes back to
            you, so what they earn over the weekend stays yours.
          </SectionHead>
          <Gap cash={fmt(cash)} cost={fmt(cost)} back={fmt(cash + cost)} />
          <Button asChild variant="link" className="mt-5 px-0">
            <Link to="/why">
              The fund’s schedule, and who waits on it <ArrowRight />
            </Link>
          </Button>
        </Wrap>
      </section>

      <section className="py-20 lg:py-24" aria-labelledby="hold-h">
        <Wrap>
          <SectionHead id="hold-h" title="The shares never enter a contract">
            A permissioned fund share can only sit in a wallet its issuer has approved. Here it moves straight from your wallet to the lender’s, and
            both are approved.
          </SectionHead>
          <div className="grid items-center gap-5 lg:grid-cols-[1fr_1.1fr_1fr]">
            <Node icon={Wallet} name="You, the seller" says="Approved by the issuer" />
            <div className="grid gap-5 px-1 py-2">
              <Lane code={code}>Shares, straight to the lender</Lane>
              <Lane code="USDC" back>
                {`${fmt(cash)} USDC to you, at once`}
              </Lane>
              <div className="rounded-xl border border-dashed bg-muted/70 px-5 py-4 text-center">
                <h3 className="text-[15px] font-semibold">Desk contract</h3>
                <p className="text-sm text-muted-foreground">USDC and the bond. Zero shares.</p>
              </div>
              <Lane code="USDC">Interest and price, on buy back</Lane>
            </div>
            <Node icon={Landmark} name="The lender" says="Approved by the issuer" />
          </div>
          <Button asChild variant="link" className="mt-5 px-0">
            <Link to="/how-it-works">
              Follow the shares and the cash <ArrowRight />
            </Link>
          </Button>
        </Wrap>
      </section>

      <section className="border-t py-20 lg:py-24" aria-labelledby="runs-h">
        <Wrap>
          <SectionHead id="runs-h" title="Play both sides in your browser">
            Your browser makes throwaway testnet accounts and plays every party. No wallet, no sign-up.
          </SectionHead>
          <ul className="overflow-hidden rounded-2xl border bg-card">
            {RUNS.map((r) => (
              <li key={r.to} className="border-b last:border-0">
                <Link to={r.to} className="group flex items-center gap-4 px-5 py-4 transition-colors hover:bg-muted sm:px-6">
                  <span className="grid size-10 shrink-0 place-items-center rounded-lg border bg-muted group-hover:bg-card">
                    <r.icon aria-hidden="true" className="size-5" />
                  </span>
                  <span className="grid flex-1 gap-x-8 md:grid-cols-[320px_1fr] md:items-center">
                    <b className="text-base font-semibold">{r.name}</b>
                    <span className="text-[15px] text-muted-foreground">{r.says}</span>
                  </span>
                  <ArrowRight aria-hidden="true" className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                </Link>
              </li>
            ))}
          </ul>
        </Wrap>
      </section>

      <section className="pb-20 lg:pb-24" aria-labelledby="fails-h">
        <Wrap>
          <div className="grid overflow-hidden rounded-2xl border bg-card lg:grid-cols-[1.15fr_1fr]">
            <div className="p-7 sm:p-10">
              <h2 id="fails-h" className="text-[28px] leading-[1.15] font-semibold tracking-[-0.02em] sm:text-[34px]">
                If the lender fails, you are paid
              </h2>
              <p className="mt-4 max-w-[48ch] text-[17px] leading-7 text-muted-foreground">
                You keep the cash, pay nothing back and receive the lender’s bond. The amount is on screen before you sign.
              </p>
              <div className="mt-7 flex flex-wrap gap-3">
                <Button asChild>
                  <Link to="/safety">Every way it can go wrong</Link>
                </Button>
                <Button asChild variant="outline">
                  <Link to="/proof">See it happen on testnet</Link>
                </Button>
              </div>
            </div>
            <dl className="grid content-center gap-3 border-t bg-muted p-7 sm:p-10 lg:border-t-0 lg:border-l">
              <Row label="You sold 100 shares for">{fmt(cash)} USDC</Row>
              <Row label="The lender’s bond">{fmt(bond)} USDC</Row>
              <div className="my-1 border-t" />
              <Row label="You end with" strong>
                {fmt(cash + bond)} USDC
              </Row>
              <p className="text-sm text-muted-foreground">If the shares are worth more than that, the bond does not cover the difference.</p>
            </dl>
          </div>
        </Wrap>
      </section>
    </>
  );
}
