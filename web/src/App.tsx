import { useEffect, useRef, useState } from 'react';
import { Home } from './pages/Home.tsx';
import { TryIt } from './pages/TryIt.tsx';
import { Desk } from './pages/Desk.tsx';
import { DEPLOYMENT, EXPLORER } from './config.ts';

const ROUTES = [
  ['', 'Overview'],
  ['try', 'Try it'],
  ['desk', 'Desk'],
] as const;

const current = () => location.hash.replace(/^#\/?/, '');

export function App() {
  const [route, setRoute] = useState(current);
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    const on = () => {
      setRoute(current());
      window.scrollTo(0, 0);
      main.current?.focus({ preventScroll: true });
    };
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    const label = ROUTES.find((r) => r[0] === route)?.[1];
    document.title = route && label ? `${label} · Overnight` : 'Overnight: sell fund shares for USDC, buy them back at a fixed price';
  }, [route]);

  return (
    <>
      <header className="bar">
        <a className="brand" href="#/">
          Overnight
        </a>
        <nav aria-label="Main">
          {ROUTES.map(([path, label]) => (
            <a key={path} href={`#/${path}`} aria-current={route === path ? 'page' : undefined}>
              {label}
            </a>
          ))}
        </nav>
        <span className="chip warn">Testnet</span>
      </header>
      <main ref={main} tabIndex={-1}>
        {route === 'try' ? <TryIt /> : route === 'desk' ? <Desk /> : <Home />}
      </main>
      <footer>
        <span>Test assets only. The share used here is a test share. USDC is Circle's testnet USDC.</span>
        {DEPLOYMENT && (
          <span className="links">
            <a href={`${EXPLORER}/contract/${DEPLOYMENT.desk}`} target="_blank" rel="noreferrer">
              Desk contract
            </a>
            <a href={`${EXPLORER}/contract/${DEPLOYMENT.testFund}`} target="_blank" rel="noreferrer">
              Test fund contract
            </a>
          </span>
        )}
      </footer>
    </>
  );
}
