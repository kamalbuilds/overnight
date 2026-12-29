// What the Proof page may say about a repo and the desk's balances: only what was read.
import { fmt } from './format.ts';

/** A balance as read: null when the holder has no entry, undefined when it was not read. Neither is zero. */
export type Balance = bigint | null | undefined;

export const balanceText = (v: Balance, decimals: number) =>
  v === undefined ? 'Unavailable' : v === null ? 'No entry' : fmt(v, decimals);

/** Only a repo bought back has finished with the shares home. */
export const isBoughtBack = (status: number) => status === 1;

export const headline = (id: bigint, status: number, label: string) =>
  isBoughtBack(status)
    ? `Repo #${id} on testnet: finished, the shares came back`
    : `Repo #${id} on testnet: status ${label}`;
