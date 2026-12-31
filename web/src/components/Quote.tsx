import { useState } from 'react';
import { ArrowDown, ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Slider } from '@/components/ui/slider';
import { DEPLOYMENT } from '../config.ts';
import type { Offer } from '../lib/desk.ts';
import { bondFor, cashFor, fmt, interest, parseAmount, pct, perShare, scale } from '../lib/format.ts';
import { quoteSheet, termSheet, whyLess } from '../lib/terms.ts';
import { Link } from '../router.tsx';
import { save } from '../ui.tsx';
import { Cover } from './Cover.tsx';
import { Row, Status } from './site.tsx';
import { TokenPill } from './Token.tsx';

const DAY = 86_400n;

/** A quote from one offer on the desk: shares in, dollars out, and the price to undo it. */
export function Quote({ offer, state, code, decimals }: { offer: Offer; state: string; code: string; decimals: number }) {
  const [text, setText] = useState('100');
  const [hours, setHours] = useState(72);
  let units = 0n;
  try {
    units = parseAmount(text || '0', decimals);
  } catch {
    // half typed: keep zero until it reads as a number
  }
  const live = state === 'live';
  const over = live && units > offer.units_left;
  const cash = cashFor(units, offer.price);
  const secs = BigInt(hours * 3600);
  // on a term of a day or more the contract bills at least one day
  const cost = interest(cash, offer.rate_bps, secs > DAY ? secs : DAY);
  const well = 'flex items-center justify-between gap-3 rounded-lg border bg-muted px-4 py-4';
  return (
    <div className="w-full rounded-2xl border bg-card shadow-[0_1px_2px_rgb(16_24_40/0.04),0_24px_48px_-24px_rgb(16_24_40/0.16)]">
      <div className="flex items-center justify-between border-b px-6 py-4">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">Sell now, buy back later</h2>
        <Status tone={live ? 'good' : 'idle'}>{live ? 'Open offer, testnet' : state === 'reading' ? 'Reading testnet' : 'Last offer, testnet'}</Status>
      </div>
      <div className="p-6">
        <div className="relative grid gap-2">
          <div className={well}>
            <label className="min-w-0 flex-1 text-sm text-muted-foreground">
              You sell
              <input
                inputMode="decimal"
                value={text}
                onChange={(e) => setText(e.target.value.replace(/[^\d.]/g, ''))}
                aria-label={`Shares of ${code} to sell`}
                className="mt-1 block w-full bg-transparent text-[30px] leading-9 font-semibold tracking-[-0.02em] text-foreground tabular-nums outline-none"
              />
            </label>
            <TokenPill code={code} />
          </div>
          <span aria-hidden="true" className="absolute top-1/2 left-1/2 grid size-9 -translate-1/2 place-items-center rounded-lg border bg-card">
            <ArrowDown className="size-4" />
          </span>
          <div className={well}>
            <div className="min-w-0 text-sm text-muted-foreground">
              You get at once
              <output className="mt-1 block truncate text-[30px] leading-9 font-semibold tracking-[-0.02em] text-foreground tabular-nums">{fmt(cash)}</output>
            </div>
            <TokenPill code="USDC" />
          </div>
        </div>

        <p data-why className="mt-3 text-[13px] leading-5 text-muted-foreground">
          {whyLess(perShare(offer.price, decimals), cost)}.
        </p>

        <div className="mt-6 flex items-baseline justify-between text-[15px]">
          <span id="back-l" className="text-muted-foreground">
            Buy the shares back after
          </span>
          <strong className="font-semibold tabular-nums">{hours % 24 ? `${hours} hours` : hours === 24 ? '1 day' : `${hours / 24} days`}</strong>
        </div>
        <Slider aria-labelledby="back-l" className="mt-3" min={6} max={72} step={6} value={[hours]} onValueChange={([h]) => setHours(h)} />

        <dl className="mt-6 grid gap-2.5 border-t pt-5">
          <Row label={`Interest at ${pct(offer.rate_bps)} a year`}>{fmt(cost)} USDC</Row>
          <Row label="Paid to you if the lender fails">{fmt(bondFor(cash, offer.bond_bps))} USDC</Row>
          <Row label="You pay to get the shares back" strong>
            {fmt(cash + cost)} USDC
          </Row>
        </dl>
        <div className="mt-5 border-t pt-5">
          <Cover units={units} price={offer.price} bondBps={offer.bond_bps} decimals={decimals} />
        </div>
        {over && (
          <p role="alert" className="mt-4 rounded-lg bg-warn-soft px-4 py-3 text-sm text-warn">
            This offer has {fmt(offer.units_left, decimals)} shares left.
          </p>
        )}
        <Button asChild size="lg" className="mt-6 w-full">
          <Link to="/try/spiko">
            Try this sale with test money <ArrowRight />
          </Link>
        </Button>
        {DEPLOYMENT && units > 0n && !over && (
          <Button
            variant="outline"
            size="lg"
            className="mt-3 w-full"
            onClick={() =>
              save(
                `overnight-testnet-offer-${offer.id}-terms.txt`,
                termSheet(quoteSheet(offer, units, { code, decimals }, DEPLOYMENT!.desk), new Date()),
                'text/plain',
              )
            }
          >
            Download these terms
          </Button>
        )}
      </div>
    </div>
  );
}
