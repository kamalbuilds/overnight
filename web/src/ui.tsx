import { useCallback, useEffect, useRef, useState } from 'react';
import { EXPLORER } from './config.ts';
import { UserError, explain } from './lib/errors.ts';
import { short } from './lib/format.ts';

export const TxLink = ({ hash }: { hash: string }) => (
  <a className="mono" href={`${EXPLORER}/tx/${hash}`} target="_blank" rel="noreferrer">
    tx {short(hash)}
  </a>
);

export const Account = ({ id }: { id: string }) => (
  <a
    className="mono"
    href={`${EXPLORER}/${id.startsWith('C') ? 'contract' : 'account'}/${id}`}
    target="_blank"
    rel="noreferrer"
    title={id}
  >
    {short(id)}
  </a>
);

export type Move = { kind: 'cash' | 'share' | 'flag' | 'xlm'; what: string; from?: string; to?: string };

/** What a signature will change, one line per movement. */
export function Moves({ moves }: { moves: Move[] }) {
  return (
    <ul className="moves">
      {moves.map((m, i) => (
        <li key={i}>
          <span className={`token ${m.kind}`} aria-hidden="true" />
          <span className="what">{m.what}</span>
          {m.from && (
            <span className="route">
              {m.from}
              {m.to && (
                <>
                  <span aria-hidden="true"> → </span>
                  <span className="sr"> to </span>
                  {m.to}
                </>
              )}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

export function Failure({ error }: { error: { message: string; hash?: string } | null }) {
  if (!error) return null;
  return (
    <p className="failure" role="alert">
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
