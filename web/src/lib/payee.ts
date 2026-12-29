// Who may be named to receive the cash of a sale instead of the seller.
import { StrKey } from '@stellar/stellar-sdk';
import { UserError } from './errors.ts';

/**
 * Resolves when `to` can be paid. Only accounts are taken: USDC sent to a contract that cannot move it would stay there.
 * `canReceive` reads the chain and answers false for a missing account, a missing trustline or a frozen one.
 */
export async function checkPayee(to: string, seller: string, canReceive: (who: string) => Promise<boolean>) {
  if (to === seller) return;
  if (!StrKey.isValidEd25519PublicKey(to)) throw new UserError('Enter a whole testnet account address that starts with G.');
  if (!(await canReceive(to)))
    throw new UserError('This account cannot receive test USDC: it needs to exist on testnet and hold a trustline for it.');
}
