// What an address holds of Spiko's funds, and whether the USTBL allowlist has it. Reads only.
import { Address, StrKey, nativeToScVal, type xdr } from '@stellar/stellar-sdk';
import { UserError } from './errors.ts';
import { fmt } from './format.ts';

export type Read = (contract: string, fn: string, args: xdr.ScVal[]) => Promise<unknown>;

/** Every read has to answer. One that does not throws, so a failed read can never show as zero or as not listed. */
export async function readHolder(address: string, read: Read, ids: { ustbl: string; safo: string; manager: string }) {
  if (!StrKey.isValidEd25519PublicKey(address) && !StrKey.isValidContract(address))
    throw new UserError('Enter a whole Stellar address that starts with G or C.');
  const who = new Address(address).toScVal();
  const balance = async (token: string) => {
    const [units, decimals] = await Promise.all([read(token, 'balance', [who]), read(token, 'decimals', [])]);
    if (typeof units !== 'bigint' || typeof decimals !== 'number') throw new UserError('Mainnet gave no balance. Read again.');
    return fmt(units, decimals);
  };
  const [ustbl, safo, role] = await Promise.all([
    balance(ids.ustbl),
    balance(ids.safo),
    read(ids.manager, 'has_role', [who, nativeToScVal('WLISTED', { type: 'symbol' })]),
  ]);
  // the role is its index among the holders, so 0 is a listed address; no role reads as null
  if (role !== null && typeof role !== 'number') throw new UserError('Mainnet gave no allowlist answer. Read again.');
  return { ustbl, safo, listed: role !== null };
}
