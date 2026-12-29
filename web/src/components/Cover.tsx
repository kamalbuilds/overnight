import { useState } from 'react';
import { cover, fmt, parseAmount } from '../lib/format.ts';
import { Field, Note, control } from './site.tsx';

/** The seller's own value of a share against what they hold if the lender fails. It only informs: it is not part of the sale. */
export function Cover({ units, price, bondBps, decimals }: { units: bigint; price: bigint; bondBps: number; decimals: number }) {
  const [text, setText] = useState('');
  let worth: bigint | null = null;
  try {
    worth = parseAmount(text);
  } catch {
    // empty or half typed: nothing to compare yet
  }
  const c = worth === null || units === 0n ? null : cover(units, price, bondBps, worth, decimals);
  return (
    <div data-cover className="grid gap-2">
      <Field label="What one share is worth to you, USDC">
        <input className={control} inputMode="decimal" autoComplete="off" value={text} onChange={(e) => setText(e.target.value)} />
      </Field>
      <p className="text-[13px] leading-5 text-muted-foreground">Your own valuation. The desk reads no price.</p>
      {text.trim() !== '' && worth === null && (
        <Note tone="warn" role="status">
          Enter digits, at most 7 decimals.
        </Note>
      )}
      {c &&
        (c.short === 0n ? (
          <Note tone="good" role="status">
            Covered. If the lender does not return your shares you hold {fmt(c.held)} USDC, price plus bond, for a lot you value at{' '}
            {fmt(c.lot)} USDC.
          </Note>
        ) : (
          <Note tone="warn" role="status">
            Short by <strong className="font-semibold">{fmt(c.short)} USDC</strong> for the whole lot. If the lender does not return your
            shares you hold {fmt(c.held)} USDC, price plus bond, for a lot you value at {fmt(c.lot)} USDC.
          </Note>
        ))}
    </div>
  );
}
