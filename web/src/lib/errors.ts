// desk codes start at 101, test_fund at 201, spiko_faucet at 301, sealed_repo at 401, treasury
// at 501 and the sealed cash token at 3500, so lower codes come from a share token
const CONTRACT: Record<number, string> = {
  101: 'No offer with that id.',
  102: 'No repo with that id.',
  103: 'Price must be above zero.',
  104: 'Rate must be between 0% and 100%.',
  105: 'Term must be between 1 hour and 30 days.',
  106: 'Grace must be between 1 hour and 3 days.',
  107: 'Offer expiry must be in the future and at most 7 days away.',
  108: 'Bond must be between 0.01% and 50%.',
  109: 'Invalid number of shares.',
  110: 'The share asset cannot be the cash asset.',
  111: 'The lender account is not approved by the fund issuer (not approved, or frozen).',
  112: 'Seller, lender and new lender must be different accounts.',
  113: 'Below the minimum size of this offer.',
  114: 'The offer does not have that many shares left.',
  115: 'This offer has expired.',
  116: 'The trade is too small: cash or bond rounds to zero.',
  117: 'Your account cannot receive the shares back (frozen, not approved, or no trustline). Nothing moved.',
  118: 'The share transfer failed on your side. Nothing moved.',
  119: 'The current lender cannot deliver. Use Buy back instead: you keep the cash and receive the bond.',
  120: 'This repo is already closed.',
  121: 'The grace period is over. The lender keeps the shares.',
  122: 'The grace period is not over yet.',
  123: 'The new offer is for a different share asset.',
  124: 'The amount owed is above the maximum you signed. Try again.',
  125: 'There is nothing to withdraw.',
  126: 'Number too large.',
  127: 'This offer is closed.',
  128: 'The delivery window must be between 1 hour and 3 days.',
  129: 'That action does not fit how this repo returns shares.',
  130: 'No return has been requested for this repo.',
  131: 'The delivery window has closed.',
  132: 'The lender still has time to deliver.',
  133: 'A signed-delivery repo cannot be rolled. Request the shares back instead.',
  134: 'A Stellar asset uses allowance delivery, not signed delivery.',
  135: 'Keep at least one smallest share unit in your wallet when selling into a signed-delivery offer.',
  136: 'The desk cannot pay out USDC right now, so this repo cannot be closed yet.',
  201: 'This account already received its test shares.',
  202: 'This account has not been onboarded to the test fund.',
  301: 'This account already claimed from the faucet. It gives shares once per account.',
  302: 'The faucet refuses the desk contract, so the desk can never hold these shares.',
  401: 'Seller, lender and repo must be three different accounts.',
  402: 'This share token cannot be used in a sealed repo. Use the desk for a Stellar asset.',
  403: 'Invalid number of shares.',
  404: 'Term must be between 1 hour and 30 days.',
  405: 'Grace must be between 1 hour and 3 days.',
  406: 'The delivery window must be between 1 hour and 3 days.',
  407: 'The offer must end in the future and at most 7 days away.',
  408: 'This repo is not at the stage that action needs. Reload its state.',
  409: 'This offer has expired.',
  410: 'The grace period is over. The lender keeps the shares.',
  411: 'The grace period is not over yet.',
  412: 'The lender still has time to deliver.',
  413: 'Keep at least one smallest share unit in your wallet when selling.',
  414: 'The sealed payment could not be read. Nothing moved.',
  415: 'The payment is not the amount agreed at opening. Nothing moved.',
  501: 'The treasury account takes one signer at a time.',
  502: 'The treasury account does not know this key.',
  503: 'This key has passed its last day.',
  504: 'This key may only post offers and deliver shares that a seller has paid for.',
  505: 'This offer is outside the limits that the owner set for this key.',
  506: 'This offer needs more cash than the owner lets this key lock.',
  507: 'These limits cannot be set.',
  3500: 'This account is already registered on the sealed cash token.',
  3501: 'An account in this payment is not registered on the sealed cash token.',
  3506: 'The proof does not match the current balance of the paying account. Nothing moved.',
};

export class UserError extends Error {
  hash?: string;
  /** the ledger or the network definitively refused it, so nothing moved */
  refused?: boolean;
  constructor(message: string, hash?: string) {
    super(message);
    this.hash = hash;
  }
}

/** Turns a wallet, RPC or contract failure into one sentence a person can act on. */
export function explain(err: unknown): string {
  if (err instanceof UserError) return err.message;
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'object' && err && 'message' in err
        ? String((err as { message: unknown }).message)
        : String(err);

  if (/reject|declin|denied|cancell?ed|closed the modal/i.test(raw) && !/Error\(/.test(raw))
    return 'You rejected the signature. Nothing was sent.';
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
    const msg = CONTRACT[Number(code[1])];
    return msg ?? `The contract refused the call (error #${code[1]}).`;
  }
  if (/timeout|timed out|Failed to fetch|NetworkError|ECONN|status code 5\d\d|status code 429/i.test(raw))
    return 'The network did not answer in time. Check your connection and try again.';
  return raw.length > 300 ? `${raw.slice(0, 300)}…` : raw;
}
