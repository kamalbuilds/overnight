// What every run on the Try it page shares.
import { USDC } from '../config.ts';
import { balance, buyWithXlm, quoteBuy, type Progress, type Signer } from '../lib/chain.ts';
import type { Share } from '../lib/desk.ts';
import { fmt, plain } from '../lib/format.ts';
import type { Move } from '../ui.tsx';

export type Role = 'seller' | 'lender' | 'lenderA' | 'lenderB' | 'supplier' | 'owner' | 'key';
export const NAMES: Record<Role, string> = {
  seller: 'You (seller)',
  lender: 'Lender (also you)',
  lenderA: 'Lender A',
  lenderB: 'Lender B',
  supplier: 'Your supplier',
  owner: 'Treasury owner (also you)',
  key: 'Limited key (also you)',
};

export type Ctx = {
  who: Record<Role, Signer>;
  share: Share;
  /** shares per trade */
  lot: bigint;
  ids: Record<string, string>;
};
export type Step = {
  title: string;
  why: string;
  signer: string;
  action: string;
  preview: (c: Ctx) => Promise<Move[]>;
  run: (c: Ctx, progress: Progress, sent: (hash: string | null) => void) => Promise<string>;
};

export const usdc = (v: bigint) => `${fmt(v)} test USDC`;
export const shares = (c: Ctx, v: bigint) => `${fmt(v, c.share.decimals)} ${c.share.code} (test share)`;
export const bal = async (token: string, who: string) => (await balance(token, who)) ?? 0n;

/** Buys from the testnet DEX only what the account is short of. */
export async function topUp(s: Signer, target: bigint, p: Progress, sent: (h: string | null) => void) {
  const short = target - (await bal(USDC.sac, s.address));
  if (short <= 0n) return 0n;
  sent((await buyWithXlm(s, USDC.code, USDC.issuer, plain(short), p)).hash);
  return short;
}
export async function dexMove(s: Signer, name: string, target: bigint): Promise<Move[]> {
  const short = target - (await bal(USDC.sac, s.address));
  if (short <= 0n) return [{ kind: 'flag', what: `${name} already holds ${usdc(target)}. Nothing to buy.` }];
  const q = await quoteBuy(USDC.code, USDC.issuer, plain(short));
  return [
    { kind: 'xlm', what: `about ${q.xlm.toFixed(2)} test XLM (at most 5% more)`, from: name, to: 'testnet DEX' },
    { kind: 'cash', what: usdc(short), from: 'testnet DEX', to: name },
  ];
}

