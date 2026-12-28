import type { ComponentProps, ReactNode } from 'react';
import { ArrowUpRight, Check } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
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
    <dd data-metric className="mt-1 text-[26px] leading-8 font-semibold tracking-[-0.02em] tabular-nums">{children}</dd>
    {note && <dd className="mt-0.5 text-[13px] text-muted-foreground">{note}</dd>}
  </div>
);

/** A section head in two columns: the title left, the sentence that explains it right. */
export const SectionHead = ({ title, id, children }: { title: ReactNode; id?: string; children?: ReactNode }) => (
  <div className="mb-9 grid items-start gap-x-12 gap-y-3 md:grid-cols-2">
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
    <dd className="text-right whitespace-nowrap tabular-nums">{children}</dd>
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

/** A card like the home page quote: a head with a title and a status, then the body. */
export function Ticket({ title, status, children, className, ...rest }: { title: ReactNode; status?: ReactNode } & Omit<ComponentProps<'section'>, 'title'>) {
  return (
    <section
      className={cn('w-full rounded-2xl border bg-card shadow-[0_1px_2px_rgb(16_24_40/0.04),0_24px_48px_-24px_rgb(16_24_40/0.16)]', className)}
      {...rest}
    >
      <div className="flex items-center justify-between gap-4 border-b px-5 py-4 sm:px-6">
        <h2 className="text-[17px] font-semibold tracking-[-0.01em]">{title}</h2>
        {status}
      </div>
      <div className="grid gap-5 p-5 sm:p-6">{children}</div>
    </section>
  );
}

/** A form field: label above, a 44px control below. */
export const Field = ({ label, children, className }: { label: ReactNode; children: ReactNode; className?: string }) => (
  <label className={cn('grid gap-1.5 text-sm font-medium', className)}>
    {label}
    {children}
  </label>
);
export const control = 'h-11 w-full rounded-lg border border-input bg-card px-3 text-base tabular-nums shadow-none outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/30 disabled:opacity-50';

const NOTES = { warn: 'bg-warn-soft text-warn', bad: 'bg-bad-soft text-bad', good: 'bg-good-soft text-good', idle: 'bg-muted text-muted-foreground' };
export const Note = ({ tone = 'idle', children, ...rest }: { tone?: keyof typeof NOTES } & ComponentProps<'p'>) => (
  <p className={cn('rounded-lg px-4 py-3 text-sm leading-6', NOTES[tone])} {...rest}>
    {children}
  </p>
);

/** A small plain label on a record: a pill, not a color band. */
export const Chip = ({ tone = 'idle', children }: { tone?: keyof typeof NOTES; children: ReactNode }) => (
  <span className={cn('inline-flex h-6 items-center rounded-full px-2.5 text-xs font-medium whitespace-nowrap', NOTES[tone])}>{children}</span>
);

/** A list of records as a table. On a phone each row stacks into a card and the cells carry their own label. */
export function Records({ columns, children, label }: { columns: { name: string; right?: boolean }[]; children: ReactNode; label: string }) {
  return (
    <div className="overflow-hidden rounded-xl border bg-card">
      <Table aria-label={label} className="max-md:block">
        <TableHeader className="max-md:hidden">
          <TableRow className="hover:bg-transparent">
            {columns.map((c) => (
              <TableHead key={c.name} className={cn('h-11 px-4 text-[13px] font-medium text-muted-foreground first:pl-6 last:pr-6', c.right && 'text-right')}>
                {c.name}
              </TableHead>
            ))}
          </TableRow>
        </TableHeader>
        <TableBody className="max-md:block">{children}</TableBody>
      </Table>
    </div>
  );
}
export const Rec = ({ className, ...p }: ComponentProps<typeof TableRow>) => (
  <TableRow data-row className={cn('md:h-[72px] max-md:block max-md:px-5 max-md:py-4', className)} {...p} />
);
export const Cell = ({ label, right, className, ...p }: { label?: string; right?: boolean } & ComponentProps<typeof TableCell>) => (
  <TableCell
    data-label={label}
    className={cn(
      'px-4 whitespace-normal first:pl-6 last:pr-6',
      right && 'tabular-nums md:text-right',
      'max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-4 max-md:px-0 max-md:py-1.5 max-md:text-[15px] max-md:before:text-[13px] max-md:before:text-muted-foreground max-md:before:content-[attr(data-label)] max-md:first:pl-0 max-md:last:pr-0',
      !label && 'max-md:before:hidden max-md:justify-start',
      className,
    )}
    {...p}
  />
);

/** One step in a vertical stepper: a number or a check, a title, and what the step did. */
export function StepItem({ n, state, title, last, children }: { n: number; state: 'done' | 'now' | 'later'; title: ReactNode; last?: boolean; children?: ReactNode }) {
  return (
    <li data-state={state} aria-current={state === 'now' ? 'step' : undefined} className="relative flex gap-4 pb-8 last:pb-0">
      {!last && <span aria-hidden="true" className="absolute top-9 bottom-1 left-[13px] w-px bg-border" />}
      <span
        className={cn(
          'relative z-10 grid size-7 shrink-0 place-items-center rounded-full border text-[13px] font-semibold tabular-nums',
          state === 'done' && 'border-transparent bg-good text-primary-foreground',
          state === 'now' && 'border-transparent bg-brand text-primary-foreground',
          state === 'later' && 'bg-card text-muted-foreground',
        )}
      >
        {state === 'done' ? <Check aria-hidden="true" className="size-4" /> : n}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">
        <h3 className={cn('text-[15px] leading-6 font-semibold', state === 'later' && 'text-muted-foreground')}>
          {title}
          {state === 'done' && <span className="sr-only"> (done)</span>}
        </h3>
        {children}
      </div>
    </li>
  );
}

export const prose = 'max-w-[68ch] text-[17px] leading-7';
