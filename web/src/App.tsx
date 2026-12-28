import { useEffect, useState } from 'react';
import { Menu } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from '@/components/ui/sheet';
import { cn } from '@/lib/utils';
import { Wrap } from './components/site.tsx';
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

const here = (path: string, to: string) => path === to || path.startsWith(`${to}/`);

const Brand = () => (
  <Link className="flex items-center gap-2.5 text-[19px] font-semibold tracking-[-0.02em]" to="/">
    <svg viewBox="0 0 24 24" aria-hidden="true" className="size-6">
      <rect width="24" height="24" rx="6" className="fill-brand" />
      <path d="M6.5 9.5h9l-2.6-2.6M17.5 14.5h-9l2.6 2.6" fill="none" stroke="#fff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
    Overnight
  </Link>
);

const FOOT = [
  ['Learn', [['/how-it-works', 'How it works'], ['/why', 'Who needs it'], ['/safety', 'If it fails']]],
  ['Use', [['/try', 'Try it'], ['/desk', 'Offers'], ['/desk/lend', 'Lend'], ['/desk/repos', 'Repos']]],
] as const;

export function App() {
  const asked = usePath();
  const path = PAGES.some((p) => p.path === asked) ? asked : '/';
  const [open, setOpen] = useState(false);
  useEffect(() => {
    document.title = PAGES.find((p) => p.path === path)!.title;
    setOpen(false);
  }, [path]);
  const foot = 'text-[15px] text-muted-foreground transition-colors hover:text-foreground';
  return (
    <>
      <a className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-md focus:bg-card focus:px-4 focus:py-2" href="#main">
        Skip to content
      </a>
      <header className="sticky top-0 z-40 border-b bg-background/90 backdrop-blur">
        <Wrap className="flex h-[72px] items-center gap-8">
          <Brand />
          <nav aria-label="Main" className="hidden flex-1 items-center gap-1 lg:flex">
            {NAV.slice(0, 4).map(([to, label]) => (
              <Link
                key={to}
                to={to}
                aria-current={here(path, to) ? 'page' : undefined}
                className={cn('rounded-md px-3 py-2 text-[15px] font-medium text-muted-foreground transition-colors hover:text-foreground', here(path, to) && 'text-foreground')}
              >
                {label}
              </Link>
            ))}
          </nav>
          <div className="ml-auto flex items-center gap-2.5">
            <span className="mr-1 hidden rounded-full border px-2.5 py-1 text-[13px] text-muted-foreground xl:inline">Stellar testnet</span>
            <Button asChild variant="outline" className="hidden sm:inline-flex">
              <Link to="/desk">Open the desk</Link>
            </Button>
            <Button asChild>
              <Link to="/try">Try it</Link>
            </Button>
            <Sheet open={open} onOpenChange={setOpen}>
              <SheetTrigger asChild>
                <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Menu">
                  <Menu />
                </Button>
              </SheetTrigger>
              <SheetContent aria-describedby={undefined}>
                <SheetTitle className="px-6 pt-6">Menu</SheetTitle>
                <nav aria-label="Menu" className="grid px-3">
                  {NAV.map(([to, label]) => (
                    <Link key={to} to={to} className="rounded-md px-3 py-3 text-lg font-medium">
                      {label}
                    </Link>
                  ))}
                </nav>
              </SheetContent>
            </Sheet>
          </div>
        </Wrap>
      </header>
      <main id="main" tabIndex={-1} className="min-h-[70svh] outline-none">
        {path === '/' ? page(path) : <Wrap className="pb-24">{page(path)}</Wrap>}
      </main>
      <footer className="border-t bg-card">
        <Wrap className="grid gap-10 py-14 md:grid-cols-[1.6fr_1fr_1fr_1fr]">
          <div>
            <Brand />
            <p className="mt-4 max-w-[34ch] text-[15px] text-muted-foreground">Cash for tokenized fund shares, with a fixed price to buy them back.</p>
          </div>
          {FOOT.map(([head, links]) => (
            <nav key={head} aria-label={head} className="grid content-start gap-2.5">
              <h2 className="text-[15px] font-semibold">{head}</h2>
              {links.map(([to, label]) => (
                <Link key={to} to={to} className={foot}>
                  {label}
                </Link>
              ))}
            </nav>
          ))}
          <nav aria-label="Check" className="grid content-start gap-2.5">
            <h2 className="text-[15px] font-semibold">Check</h2>
            <Link to="/proof" className={foot}>
              Proof
            </Link>
            <a href={REPO_URL} target="_blank" rel="noreferrer" className={foot}>
              Source
            </a>
            {DEPLOYMENT && (
              <a href={`${EXPLORER}/contract/${DEPLOYMENT.desk}`} target="_blank" rel="noreferrer" className={foot}>
                Desk contract
              </a>
            )}
          </nav>
        </Wrap>
        <Wrap>
          <p className="max-w-none border-t py-6 text-sm text-muted-foreground">
            Runs on Stellar testnet with test assets. The share is a test share. USDC is Circle’s testnet USDC.
          </p>
        </Wrap>
      </footer>
    </>
  );
}
