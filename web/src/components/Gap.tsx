import { cn } from '@/lib/utils';

// hours from Friday 16:00 to Tuesday 08:00, Paris time
const SPAN = 88;
const at = (h: number) => `${(h / SPAN) * 100}%`;
const DAYS = [
  ['Friday', 0, 8],
  ['Saturday', 8, 24],
  ['Sunday', 32, 24],
  ['Monday', 56, 24],
] as const;

const Lane = ({ name, says, children }: { name: string; says: string; children: React.ReactNode }) => (
  <div className="grid items-center gap-x-8 gap-y-3 border-t py-6 md:grid-cols-[220px_1fr]">
    <div>
      <h3 className="text-[17px] font-semibold tracking-[-0.01em]">{name}</h3>
      <p className="mt-0.5 text-sm text-muted-foreground">{says}</p>
    </div>
    <div className="relative h-11">{children}</div>
  </div>
);

const Bar = ({ from, to, tone, children }: { from: number; to: number; tone: string; children: React.ReactNode }) => (
  <div className={cn('absolute inset-y-0 flex items-center overflow-hidden rounded-lg px-3 text-sm font-medium whitespace-nowrap', tone)} style={{ left: at(from), width: at(to - from) }}>
    {children}
  </div>
);

/** One weekend on two lanes: when the fund pays, and when the desk pays. */
export function Gap({ cash, cost, back }: { cash: string; cost: string; back: string }) {
  return (
    <div className="rounded-2xl border bg-card px-6 pt-5 pb-2 sm:px-8">
      <div className="hidden md:grid md:grid-cols-[220px_1fr] md:gap-x-8">
        <span className="text-sm text-muted-foreground">Friday 18:00, Paris time</span>
        <div className="relative h-7 text-sm text-muted-foreground">
          {DAYS.map(([name, from]) => (
            <span key={name} className="absolute border-l pl-2" style={{ left: at(from) }}>
              {name}
            </span>
          ))}
        </div>
      </div>
      <Lane name="Redeem at the fund" says="After the Friday cut-off">
        <Bar from={2} to={72} tone="bg-secondary text-muted-foreground">
          Order waits
        </Bar>
        <Bar from={72} to={SPAN} tone="border border-border bg-card text-foreground max-md:hidden">
          Executed
        </Bar>
      </Lane>
      <Lane name="Sell on Overnight" says="At any hour, any day">
        <Bar from={2} to={72} tone="bg-brand text-brand-foreground">
          {cash} USDC is in your wallet
        </Bar>
        <Bar from={72} to={SPAN} tone="border border-brand/40 bg-brand-soft text-brand max-md:hidden">
          Shares back
        </Bar>
      </Lane>
      <p className="max-w-none border-t py-4 text-sm text-muted-foreground">
        For the sale quoted above: {cost} USDC of interest for three days, {back} USDC to take the shares back on Monday.
      </p>
    </div>
  );
}
