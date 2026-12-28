import { Link } from '../router.tsx';

const STEPS = [
  {
    name: 'A lender posts an offer',
    says: 'It names a price, a yearly rate and a term. The USDC and a bond are locked in the desk with it.',
    seller: 'Holds the shares',
    desk: 'USDC and the bond',
    lender: 'Waits',
  },
  {
    name: 'You sell',
    says: 'The shares go straight to the lender’s wallet and the USDC comes to yours, in one transaction.',
    seller: 'Holds the USDC',
    desk: 'The bond',
    lender: 'Holds the shares',
  },
  {
    name: 'You buy back',
    says: 'You pay the price plus interest for the time you used, with one day as the minimum on a longer term. The same number of shares returns.',
    seller: 'Holds the shares',
    desk: 'Nothing of this repo',
    lender: 'Price, interest and bond',
  },
];

export function HowItWorks() {
  return (
    <>
      <div className="lead">
        <h1>A sale with a way back</h1>
        <p>A repo is two trades agreed at once: sell today, buy back later at a known price.</p>
      </div>
      <ol className="stations">
        {STEPS.map((s) => (
          <li key={s.name}>
            <div>
              <h2>{s.name}</h2>
              <p>{s.says}</p>
            </div>
            <dl>
              <div className={s.seller.includes('shares') ? 'has' : undefined}>
                <dt>Seller</dt>
                <dd>{s.seller}</dd>
              </div>
              <div>
                <dt>Desk</dt>
                <dd>{s.desk}</dd>
              </div>
              <div className={s.lender.includes('shares') ? 'has' : undefined}>
                <dt>Lender</dt>
                <dd>{s.lender}</dd>
              </div>
            </dl>
          </li>
        ))}
      </ol>
      <section className="section extra">
        <div>
          <h2>Longer than planned</h2>
          <p>Roll the repo to a new lender and settle only the difference, or buy back part and roll the rest.</p>
          <Link className="more" to="/try/roll">
            Roll part of a repo
          </Link>
        </div>
        <div>
          <h2>Out of the public record</h2>
          <p>In a sealed repo the price and the bond move as encrypted amounts. Both parties and their auditor can read them.</p>
          <Link className="more" to="/try/sealed">
            Run a sealed repo
          </Link>
        </div>
        <div>
          <h2>From a treasury</h2>
          <p>A treasury gives a key the right to post offers up to a limit, for one asset, until a date.</p>
          <Link className="more" to="/try/treasury">
            Run a limited key
          </Link>
        </div>
      </section>
    </>
  );
}
