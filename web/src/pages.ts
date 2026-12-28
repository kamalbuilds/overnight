/** Every address of the site. The build writes one HTML file for each, with its own title. */
export const PAGES = [
  { path: '/', title: 'Overnight: sell fund shares Friday, get them back Monday', description: 'Sell permissioned fund shares for USDC and buy the same shares back at a price fixed today. A repo desk on Stellar testnet.' },
  { path: '/how-it-works', title: 'How a repo works · Overnight', description: 'Offer, sale, buy back: who holds the shares and who holds the cash at every step.' },
  { path: '/why', title: 'Who needs it · Overnight', description: 'Fund shares on Stellar mainnet, who holds them, and why a pool cannot take them.' },
  { path: '/safety', title: 'If the other side fails · Overnight', description: 'What the seller and the lender end up with when the other side does not do its part.' },
  { path: '/proof', title: 'Proof on testnet · Overnight', description: 'A finished repo, a failed lender and a sealed sale, each with its transactions.' },
  { path: '/desk', title: 'Offers · Overnight desk', description: 'Open offers on the desk: price, rate, term and bond, read from testnet.' },
  { path: '/desk/lend', title: 'Lend · Overnight desk', description: 'Post an offer: lock USDC and a bond, name the price, the rate and the term.' },
  { path: '/desk/repos', title: 'Repos · Overnight desk', description: 'Open and finished repos: buy back, roll, deliver or claim a bond.' },
  { path: '/try', title: 'Try it · Overnight', description: 'Five guided runs on Stellar testnet. No wallet needed.' },
  { path: '/try/spiko', title: 'A fund token, start to finish · Overnight', description: 'A whole repo on a permissioned fund token, played by two throwaway testnet accounts.' },
  { path: '/try/roll', title: 'Buy back part, roll the rest · Overnight', description: 'Keep part of the loan open with a new lender, in one transaction.' },
  { path: '/try/sealed', title: 'Sealed cash · Overnight', description: 'The price, the buy back price and the bond move as encrypted amounts.' },
  { path: '/try/treasury', title: 'A treasury with a limited key · Overnight', description: 'A key that can post offers inside its owner limits and nothing else.' },
  { path: '/try/classic', title: 'A lender who fails · Overnight', description: 'A Stellar classic asset with issuer approval, rolled to a second lender who never gives it back.' },
];
