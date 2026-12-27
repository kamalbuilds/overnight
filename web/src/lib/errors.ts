export type Target = 'desk' | 'test_fund' | 'classic';

const DESK: Record<number, string> = {
  1: 'No offer with that id.',
  2: 'No repo with that id.',
  3: 'Price must be above zero.',
  4: 'Rate must be between 0% and 100%.',
  5: 'Term must be between 1 hour and 30 days.',
  6: 'Grace must be between 1 hour and 3 days.',
  7: 'Offer expiry must be in the future and at most 7 days away.',
  8: 'Bond must be between 0.01% and 50%.',
  9: 'Invalid number of shares.',
  10: 'The share asset cannot be the cash asset.',
  11: 'The lender account is not approved by the fund issuer (not approved, or frozen).',
  12: 'Seller, lender and new lender must be different accounts.',
  13: 'Below the minimum size of this offer.',
  14: 'The offer does not have that many shares left.',
  15: 'This offer has expired.',
  16: 'The trade is too small: cash or bond rounds to zero.',
  17: 'Your account cannot receive the shares back (frozen, not approved, or no trustline). Nothing moved.',
  18: 'The share transfer failed on your side. Nothing moved.',
  19: 'The current lender cannot deliver. Use Buy back instead: you keep the cash and receive the bond.',
  20: 'This repo is already closed.',
  21: 'The grace period is over. The lender keeps the shares.',
  22: 'The grace period is not over yet.',
  23: 'The new offer is for a different share asset.',
  24: 'The amount owed is above the maximum you signed. Try again.',
  25: 'There is nothing to withdraw.',
  26: 'Number too large.',
  27: 'This offer is closed.',
};

const TEST_FUND: Record<number, string> = {
  1: 'This account already received its test shares.',
  2: 'This account has not been onboarded to the test fund.',
};

export class UserError extends Error {
  hash?: string;
  constructor(message: string, hash?: string) {
    super(message);
    this.hash = hash;
  }
}

/** Turns a wallet, RPC or contract failure into one sentence a person can act on. */
export function explain(err: unknown, target: Target = 'desk'): string {
  if (err instanceof UserError) return err.message;
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err);

  if (/reject|declin|denied|cancell?ed|closed the modal/i.test(raw) && !/Error\(/.test(raw))
    return 'You rejected the signature. Nothing was sent.';
  // token errors share code numbers with the desk, so match their text first
  if (/balance is deauthorized|op_not_authorized|trustline.*not authorized/i.test(raw))
    return 'An account in this transfer is frozen or not approved by the asset issuer. Nothing moved.';
  if (/trustline entry is missing|op_no_trust/i.test(raw)) return 'An account is missing the trustline for this asset.';
  if (/resulting balance is not within|balance is not sufficient|op_underfunded/i.test(raw))
    return 'Not enough balance of the token being paid (USDC or shares). Nothing moved.';
  if (/not enough allowance/i.test(raw)) return 'The lender’s share allowance to the desk is too low.';
  if (/op_over_source_max|op_too_few_offers/.test(raw))
    return 'The testnet DEX could not fill that USDC order at the quoted price. Try again.';

  const code = /Error\(Contract, #(\d+)\)/.exec(raw);
  if (code) {
    const msg = (target === 'test_fund' ? TEST_FUND : DESK)[Number(code[1])];
    return msg ?? `The contract refused the call (error #${code[1]}).`;
  }
  if (/timeout|timed out|Failed to fetch|NetworkError|ECONN|status code 5\d\d|status code 429/i.test(raw))
    return 'The network did not answer in time. Check your connection and try again.';
  return raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
}
