export const UNIT = 10_000_000n;
const YEAR_DENOM = 10_000n * 360n * 86_400n;

/** 7-decimal chain amount to text, keeping at least 2 and at most 7 decimals. */
export function fmt(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = (a / UNIT).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  let frac = (a % UNIT).toString().padStart(7, '0').replace(/0+$/, '');
  if (frac.length < 2) frac = frac.padEnd(2, '0');
  return `${neg ? '-' : ''}${whole}.${frac}`;
}

export function parseAmount(s: string): bigint {
  const m = /^(\d+)(?:\.(\d{0,7}))?$/.exec(s.trim().replace(/,/g, ''));
  if (!m) throw new Error(`"${s}" is not an amount (digits, at most 7 decimals)`);
  return BigInt(m[1]) * UNIT + BigInt((m[2] ?? '').padEnd(7, '0'));
}

/** Decimal string without separators, as classic Stellar operations expect. */
export function plain(v: bigint): string {
  return `${v / UNIT}.${(v % UNIT).toString().padStart(7, '0')}`;
}

export const cashFor = (units: bigint, price: bigint) => (units * price) / UNIT;
export const bondFor = (cash: bigint, bondBps: number) => (cash * BigInt(bondBps)) / 10_000n;

/** Interest, rounded up, actual/360. Mirrors contracts/INTERFACE.md. */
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

export const short = (a: string) => `${a.slice(0, 4)}…${a.slice(-4)}`;
export const pct = (bps: number) => `${(bps / 100).toFixed(2)}%`;
