import { Weekend } from '../components/Weekend.tsx';
import { DEPLOYMENT, SEALED } from '../config.ts';
import { allOffers, recordedOffer } from '../lib/desk.ts';
import { bondFor, cashFor, fmt, interest, pct, scale } from '../lib/format.ts';
import { Link } from '../router.tsx';
import { Failure, useLoad } from '../ui.tsx';

const RECORD = DEPLOYMENT?.home;
const DAY = 86_400n;

/** Our standing three day offer: the newest one still open, or the newest one. */
async function readWeekend() {
  if (!RECORD) return undefined;
  const first = recordedOffer(RECORD);
  const now = BigInt(Math.floor(Date.now() / 1000));
  const ours = (await allOffers()).filter((o) => o.lender === first.lender && o.asset === first.asset && o.term_secs === 3n * DAY);
  const live = ours.filter((o) => o.expires_at > now && o.units_left > 0n).at(-1);
  return { offer: live ?? ours.at(-1) ?? first, state: live ? 'live' : 'closed' };
}

export const RUNS = [
  { to: '/try/spiko', name: 'A fund token, start to finish', says: 'Sell, ask for the shares, get them delivered.' },
  { to: '/try/classic', name: 'A lender who fails', says: 'The seller keeps the cash and takes the bond.' },
  { to: '/try/roll', name: 'Repay part, move the rest', says: 'A second lender takes over in one transaction.' },
  { to: '/try/sealed', name: 'Sealed cash', says: 'The price moves as an encrypted amount.' },
  { to: '/try/treasury', name: 'A treasury with a limited key', says: 'The key posts offers inside its owner’s limits.' },
].filter((r) => r.to !== '/try/sealed' || SEALED);

export function Home() {
  const { data, error } = useLoad(readWeekend, [], RECORD && { offer: recordedOffer(RECORD), state: 'reading' });
  if (!data || !RECORD) return <p className="wrap failure">This build has no record of the desk’s offers.</p>;
  const { offer, state } = data;
  const { code, decimals } = RECORD.share;
  const lot = 100n * scale(decimals);
  const units = state === 'live' && offer.units_left < lot ? offer.units_left : lot;
  const cash = cashFor(units, offer.price);
  // on a term of a day or more the contract bills at least one day
  const cost = (hours: number) => {
    const secs = BigInt(Math.round(hours * 3600));
    return fmt(interest(cash, offer.rate_bps, secs > DAY ? secs : DAY));
  };
  return (
    <>
      <Weekend cash={fmt(cash)} units={(units / scale(decimals)).toLocaleString('en-US')} cost={cost}>
        <h1>
          Sell fund shares Friday. <br />
          Get them back Monday.
        </h1>
        <p>Get digital dollars (USDC) in the same transaction. The price to buy the same shares back is fixed before you sell.</p>
        <p className="actions">
          <Link className="btn lamp" to="/try/spiko">
            Try a sale and buy back
          </Link>
          <Link className="btn clear" to="/desk">
            Open the desk
          </Link>
        </p>
      </Weekend>

      <section className="wrap receipt" aria-labelledby="cost-h">
        <div>
          <h2 id="cost-h">Three days of cash</h2>
          <p>
            Redeem Spiko’s dollar funds after the Friday cut-off, and the order is executed on Monday evening. The desk takes the
            sale at any hour. The same number of shares comes back, so what they earn over the weekend is yours.
          </p>
          <Link className="more" to="/why">
            The fund’s schedule, and who waits on it
          </Link>
        </div>
        <div className="ticket">
          <dl>
            <div>
              <dt>You sell</dt>
              <dd>
                {fmt(units, decimals)} {code}
              </dd>
            </div>
            <div>
              <dt>You get at once</dt>
              <dd>{fmt(cash)} USDC</dd>
            </div>
            <div className="total">
              <dt>Three days cost</dt>
              <dd>{cost(72)} USDC</dd>
            </div>
          </dl>
          <p>
            {pct(offer.rate_bps)} a year, at the price of {state === 'live' ? 'a test offer that is open now' : 'our last test offer'}. {code} is a test token.
          </p>
          <Failure error={error} />
        </div>
      </section>

      <section className="band" aria-labelledby="hold-h">
        <div className="wrap">
          <h2 id="hold-h">The shares never enter a contract</h2>
          <div className="wallets" role="img" aria-label="Shares go straight from the seller's wallet to the lender's. The desk holds only USDC and the bond.">
            <div className="wallet">
              <b>Seller</b>
              <span>approved by the issuer</span>
            </div>
            <div className="paths">
              <p className="path">Shares, wallet to wallet</p>
              <div className="till-box">
                <b>Desk</b>
                <span>USDC and the bond. Zero shares.</span>
              </div>
            </div>
            <div className="wallet">
              <b>Lender</b>
              <span>approved by the issuer</span>
            </div>
          </div>
          <p>
            A permissioned fund share can only sit in a wallet its issuer has approved, so a pool needs that approval before it can
            take one. Here they move straight from your wallet to the lender’s, and both are approved.
          </p>
          <Link className="more" to="/how-it-works">
            Follow the shares and the cash
          </Link>
        </div>
      </section>

      <section className="wrap runs" aria-labelledby="runs-h">
        <div>
          <h2 id="runs-h">Play both sides</h2>
          <p>Your browser makes throwaway testnet accounts and plays every party. No wallet, no sign-up.</p>
        </div>
        <ul>
          {RUNS.map((r) => (
            <li key={r.to}>
              <Link to={r.to}>
                <b>{r.name}</b>
                <span>{r.says}</span>
              </Link>
            </li>
          ))}
        </ul>
      </section>

      <section className="wrap fails" aria-labelledby="fails-h">
        <h2 id="fails-h">If the lender fails, you are paid {fmt(bondFor(cash, offer.bond_bps))} USDC on top</h2>
        <div>
          <p>You keep the cash, pay nothing back and receive the lender’s bond. The amount is on screen before you sign.</p>
          <p className="actions">
            <Link className="btn primary" to="/safety">
              Every way it can go wrong
            </Link>
            <Link className="btn" to="/proof">
              See it happen on testnet
            </Link>
          </p>
        </div>
      </section>
    </>
  );
}
