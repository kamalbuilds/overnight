import usdc from 'cryptocurrency-icons/svg/color/usdc.svg';
import { cn } from '@/lib/utils';

/** A token by its mark: Circle's for USDC, and a plain fund tile for a share. */
export const TokenMark = ({ code, className }: { code: string; className?: string }) =>
  code === 'USDC' ? (
    <img src={usdc} alt="" className={cn('size-7 shrink-0', className)} />
  ) : (
    <span aria-hidden="true" className={cn('grid size-7 shrink-0 place-items-center rounded-full bg-brand text-[11px] font-bold text-brand-foreground', className)}>
      {code.replace(/^t(?=[A-Z])/, '').slice(0, 1)}
    </span>
  );

export const TokenPill = ({ code }: { code: string }) => (
  <span className="inline-flex items-center gap-2 rounded-full border bg-card py-1.5 pr-3.5 pl-1.5 text-[15px] font-semibold">
    <TokenMark code={code} />
    {code}
  </span>
);
