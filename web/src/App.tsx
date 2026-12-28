import { useEffect, useRef } from 'react';
import { DEPLOYMENT, EXPLORER, REPO_URL } from './config.ts';
import { PAGES } from './pages.ts';
import { Link, usePath } from './router.tsx';
import { Desk } from './pages/Desk.tsx';
import { Home } from './pages/Home.tsx';
import { HowItWorks } from './pages/HowItWorks.tsx';
import { Proof } from './pages/Proof.tsx';
import { Safety } from './pages/Safety.tsx';
import { TryIt } from './pages/TryIt.tsx';
import { Why } from './pages/Why.tsx';

const NAV = [
  ['/how-it-works', 'How it works'],
  ['/why', 'Who needs it'],
  ['/safety', 'If it fails'],
  ['/proof', 'Proof'],
  ['/desk', 'Desk'],
];

function page(path: string) {
  if (path.startsWith('/desk')) return <Desk view={path === '/desk/lend' ? 'lend' : path === '/desk/repos' ? 'repos' : 'offers'} />;
  if (path.startsWith('/try')) return <TryIt run={path.split('/')[2]} />;
  if (path === '/how-it-works') return <HowItWorks />;
  if (path === '/why') return <Why />;
  if (path === '/safety') return <Safety />;
  if (path === '/proof') return <Proof />;
  return <Home />;
}

const Links = ({ path }: { path: string }) =>
  NAV.map(([to, label]) => (
    <Link key={to} to={to} aria-current={path === to || path.startsWith(`${to}/`) ? 'page' : undefined}>
      {label}
    </Link>
  ));

export function App() {
  const asked = usePath();
  const path = PAGES.some((p) => p.path === asked) ? asked : '/';
  const menu = useRef<HTMLDivElement>(null);
  useEffect(() => {
    document.title = PAGES.find((p) => p.path === path)!.title;
    if (menu.current?.matches(':popover-open')) menu.current.hidePopover();
  }, [path]);
  return (
    <>
      <a className="skip" href="#main">
        Skip to content
      </a>
      <header className={path === '/' ? 'top over' : 'top'}>
        <div className="wrap">
          <Link className="brand" to="/">
            <svg viewBox="0 0 24 24" aria-hidden="true">
              <path d="M2 2h20v20H2z" />
              <path className="glow" d="M13 12h6v7h-6z" />
            </svg>
            Overnight
          </Link>
          <nav aria-label="Main">
            <Links path={path} />
          </nav>
          <Link className="btn lamp" to="/try">
            Try it
          </Link>
          <button type="button" className="menu-button" popoverTarget="menu">
            Menu
          </button>
          <div id="menu" popover="auto" ref={menu}>
            <nav aria-label="Menu">
              <Links path={path} />
            </nav>
          </div>
        </div>
      </header>
      <main id="main" tabIndex={-1} className={path === '/' ? 'home' : 'wrap'}>
        {page(path)}
      </main>
      <footer>
        <div className="wrap">
          <p className="close">Friday’s cash. Monday’s shares.</p>
          <nav aria-label="Footer">
            <div>
              <h2>Learn</h2>
              <Link to="/how-it-works">How it works</Link>
              <Link to="/why">Who needs it</Link>
              <Link to="/safety">If it fails</Link>
            </div>
            <div>
              <h2>Use</h2>
              <Link to="/try">Try it</Link>
              <Link to="/desk">Offers</Link>
              <Link to="/desk/lend">Lend</Link>
              <Link to="/desk/repos">Repos</Link>
            </div>
            <div>
              <h2>Check</h2>
              <Link to="/proof">Proof</Link>
              <a href={REPO_URL} target="_blank" rel="noreferrer">
                Source
              </a>
              {DEPLOYMENT && (
                <a href={`${EXPLORER}/contract/${DEPLOYMENT.desk}`} target="_blank" rel="noreferrer">
                  Desk contract
                </a>
              )}
            </div>
          </nav>
          <p className="fine">Runs on Stellar testnet with test assets. The share is a test share. USDC is Circle’s testnet USDC.</p>
        </div>
      </footer>
    </>
  );
}
