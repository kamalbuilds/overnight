import { Coins, Fuel, Layers, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { EXPLORER } from './config.ts';
import { UserError, explain } from './lib/errors.ts';
import { fmt, scale, short } from './lib/format.ts';

/** A balance to the cent: the seven decimal form is for contracts, not for reading. */
export const cents = (v: bigint, decimals = 7) => {
  const [whole, frac] = fmt(v + scale(decimals) / 200n, decimals).split('.');
  return `${whole}.${frac.slice(0, 2)}`;
};

const ink = 'font-mono text-[13px] underline decoration-border underline-offset-4 hover:decoration-current';

export const TxLink = ({ hash }: { hash: string }) => (
  <a className={ink} href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer">
    tx {short(hash)}
  </a>
);

export const Account = ({ id }: { id: string }) => (
  <a
    className={ink}
    href={`${EXPLORER}/${id.startsWith('C') ? 'contract' : 'account'}/${id}`}
    target="_blank"
    rel="noreferrer"
    title={id}
  >
    {short(id)}
  </a>
);

export type Move = { kind: 'cash' | 'share' | 'flag' | 'xlm'; what: string; from?: string; to?: string };

const MOVE_ICON = { cash: Coins, share: Layers, flag: ShieldCheck, xlm: Fuel };

/** Hands the browser a file built here; nothing is uploaded. */
export function save(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type: `${type};charset=utf-8` }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** What a signature will change, one line per movement. */
export function Moves({ moves }: { moves: Move[] }) {
  return (
    <ul data-moves className="divide-y rounded-lg border bg-muted text-[15px]">
      {moves.map((m, i) => {
        const Icon = MOVE_ICON[m.kind];
        return (
          <li key={i} className="flex items-start gap-3 px-4 py-3">
            <span aria-hidden="true" className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-full bg-brand-soft text-brand">
              <Icon className="size-3.5" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{m.what}</span>
              {m.from && (
                <span className="block text-sm wrap-anywhere text-muted-foreground">
                  {m.from}
                  {m.to && (
                    <>
                      <span aria-hidden="true"> → </span>
                      <span className="sr-only"> to </span>
                      {m.to}
                    </>
                  )}
                </span>
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function Failure({ error }: { error: { message: string; hash?: string } | null }) {
  if (!error) return null;
  return (
    <p data-failure role="alert" className="rounded-lg bg-bad-soft px-4 py-3 text-sm leading-6 text-bad">
      {error.message} {error.hash && <TxLink hash={error.hash} />}
    </p>
  );
}

export function toError(e: unknown) {
  return { message: explain(e), hash: e instanceof UserError ? e.hash : undefined };
}

/** Loads on mount and on demand; keeps the last good value while reloading. `first` shows until the first read lands. */
export function useLoad<T>(load: () => Promise<T>, deps: unknown[], first?: T) {
  const [data, setData] = useState(first);
  const [error, setError] = useState<{ message: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    try {
      const value = await load();
      if (mine === seq.current) {
        setData(value);
        setError(null);
      }
    } catch (e) {
      if (mine === seq.current) setError(toError(e));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, loading, reload };
}
