export const UNIT = 10_000_000n;
const YEAR_DENOM = 10_000n * 360n * 86_400n;

export const scale = (decimals: number) => 10n ** BigInt(decimals);

/** Raw chain amount to text, keeping at least 2 decimals. USDC has 7; shares are read from their token. */
export function fmt(v: bigint, decimals = 7): string {
  const unit = scale(decimals);
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = (a / unit).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let frac = (decimals ? (a % unit).toString().padStart(decimals, '0') : '').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function parseAmount(s: string, decimals = 7): bigint {
  const m = /^(\d+)(?:\.(\d*))?$/.exec(s.trim().replace(/,/g, ''));
  if (!m || (m[2] ?? '').length > decimals)
    throw new Error(`"${s}" is not an amount (digits, at most ${decimals} decimals)`);
  return BigInt(m[1]) * scale(decimals) + BigInt((m[2] ?? '').padEnd(decimals, '0') || '0');
}

/** Decimal string without separators, as classic Stellar operations expect. */
export function plain(v: bigint): string {
  return `${v / UNIT}.${(v % UNIT).toString().padStart(7, '0')}`;
}

/** The contract prices 10_000_000 raw share units; people price one whole share. */
export const contractPrice = (perShare: bigint, decimals: number) => (perShare * UNIT) / scale(decimals);
export const perShare = (price: bigint, decimals: number) => (price * scale(decimals)) / UNIT;

export const cashFor = (units: bigint, price: bigint) => (units * price) / UNIT;
export const bondFor = (cash: bigint, bondBps: number) => (cash * BigInt(bondBps)) / 10_000n;

/**
 * If the lender does not return the shares the seller ends with price plus bond for the lot. `worth` is the seller's own
 * value of one whole share in USDC; the lot is rounded up, so a shortfall is never understated.
 */
export function cover(units: bigint, price: bigint, bondBps: number, worth: bigint, decimals: number) {
  const cash = cashFor(units, price);
  const held = cash + bondFor(cash, bondBps);
  const lot = (units * worth + scale(decimals) - 1n) / scale(decimals);
  return { held, lot, short: lot > held ? lot - held : 0n };
}

/** The most shares a wallet can sell into an offer. A signed sale keeps one smallest unit, as the contract requires. */
export function sellable(have: bigint, left: bigint, signed: boolean): bigint {
  const spare = have - (signed ? 1n : 0n);
  if (spare <= 0n) return 0n;
  return spare < left ? spare : left;
}

/** Interest, rounded up, actual/360. Mirrors contracts/METHODS.md. */
export function interest(cash: bigint, rateBps: number, elapsedSecs: bigint): bigint {
  const n = cash * BigInt(rateBps) * elapsedSecs;
  return n === 0n ? 0n : (n + YEAR_DENOM - 1n) / YEAR_DENOM;
}

export function duration(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const d = Math.floor(s / 86_400);
  const h = Math.floor((s % 86_400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return m ? `${m}m ${s % 60}s` : `${s}s`;
}

/** The recorded transactions that opened and bought back this exact repo, if any were recorded. */
export function repoHashes(steps: { step: string; hash?: string; expect?: string }[], id: bigint) {
  const find = (pattern: RegExp) => steps.find((s) => s.expect === 'success' && pattern.test(s.step))?.hash;
  return {
    sell: find(new RegExp(`^(sell|claimer sells) .*\\brepo ${id}$`)),
    buyBack: find(new RegExp(`^(repurchase|maker delivers) repo ${id}$`)),
  };
}

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
export const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
