import type { ComponentProps, ReactNode } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { cn } from '@/lib/utils';

export const Wrap = ({ className, ...p }: ComponentProps<'div'>) => <div className={cn('mx-auto w-full max-w-[1200px] px-5 sm:px-8', className)} {...p} />;

/** The top of an inner page: what it is, one sentence, and the figures that matter on the right. */
export function PageHead({ title, children, figures }: { title: ReactNode; children?: ReactNode; figures?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-x-12 gap-y-8 border-b pt-12 pb-9 sm:pt-16">
      <div className="max-w-[640px]">
        <h1 className="text-[34px] leading-[1.12] font-semibold tracking-[-0.02em] sm:text-[44px]">{title}</h1>
        {children && <div className="mt-4 text-[17px] leading-7 text-muted-foreground">{children}</div>}
      </div>
      {figures && <dl className="flex flex-wrap gap-x-12 gap-y-5">{figures}</dl>}
    </div>
  );
}

export const Figure = ({ label, children, note }: { label: string; children: ReactNode; note?: ReactNode }) => (
  <div>
    <dt className="text-sm text-muted-foreground">{label}</dt>
    <dd className="mt-1 text-[26px] leading-8 font-semibold tracking-[-0.02em] tabular-nums">{children}</dd>
    {note && <dd className="mt-0.5 text-[13px] text-muted-foreground">{note}</dd>}
  </div>
);

/** A section head in two columns: the title left, the sentence that explains it right. */
export const SectionHead = ({ title, id, children }: { title: ReactNode; id?: string; children?: ReactNode }) => (
  <div className="mb-9 grid items-end gap-x-12 gap-y-3 md:grid-cols-2">
    <h2 id={id} className="text-[28px] leading-[1.15] font-semibold tracking-[-0.02em] sm:text-[34px]">
      {title}
    </h2>
    {children && <p className="max-w-[52ch] text-[17px] leading-7 text-muted-foreground">{children}</p>}
  </div>
);

/** A label and its value on one line. */
export const Row = ({ label, children, strong }: { label: ReactNode; children: ReactNode; strong?: boolean }) => (
  <div className={cn('flex items-baseline justify-between gap-6 text-[15px]', strong && 'font-semibold')}>
    <dt className={strong ? undefined : 'text-muted-foreground'}>{label}</dt>
    <dd className="text-right tabular-nums">{children}</dd>
  </div>
);

const TONES = { good: 'bg-good', warn: 'bg-warn', bad: 'bg-bad', idle: 'bg-muted-foreground/50' };
export const Status = ({ tone, children }: { tone: keyof typeof TONES; children: ReactNode }) => (
  <span className="inline-flex items-center gap-2 text-sm whitespace-nowrap text-muted-foreground">
    <span aria-hidden="true" className={cn('size-2 rounded-full', TONES[tone])} />
    {children}
  </span>
);

export const Out = ({ href, children, className }: { href: string; children: ReactNode; className?: string }) => (
  <a href={href} target="_blank" rel="noreferrer" className={cn('inline-flex items-center gap-1 underline decoration-border underline-offset-4 hover:decoration-current', className)}>
    {children}
    <ArrowUpRight aria-hidden="true" className="size-3.5" />
  </a>
);
