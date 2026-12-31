import { useState, type FormEvent } from 'react';
import { Networks, rpc } from '@stellar/stellar-sdk';
import { Button } from '@/components/ui/button';
import { Cell, Field, Figure, Note, Out, PageHead, Rec, Records, Row, SectionHead, Ticket, control, prose } from '../components/site.tsx';
import { TokenMark } from '../components/Token.tsx';
import { MAINNET_RPC, REPO_URL, SPIKO_API, SPIKO_MANAGER, SPIKO_TOKENS } from '../config.ts';
import { view } from '../lib/chain.ts';
import { short } from '../lib/format.ts';
import { readHolder } from '../lib/holder.ts';
import { Failure, toError, useLoad } from '../ui.tsx';

const SCHEDULE = 'https://docs.spiko.io/embedded/distributor_api_recipes/order_lifecycle';

const mainnet = { server: new rpc.Server(MAINNET_RPC), passphrase: Networks.PUBLIC as string };

/** Token supply, decimals and symbol, straight from each token on Stellar mainnet. */
async function readSpiko() {
  const funds = await Promise.all(
    SPIKO_TOKENS.map(async (token) => {
      const [raw, decimals, symbol] = await Promise.all([
        view<bigint>(token, 'total_supply', [], mainnet),
        view<number>(token, 'decimals', [], mainnet),
        view<string>(token, 'symbol', [], mainnet),
      ]);
      return { token, symbol, supply: (raw / 10n ** BigInt(decimals)).toLocaleString('en-US') };
    }),
  );
  return { funds, readAt: new Date() };
}

function Shares() {
  const { data, error, loading, reload } = useLoad(readSpiko, []);
  return (
    <section aria-labelledby="shares-h">
      <SectionHead id="shares-h" title="Fund shares that live in approved wallets">
        A permissioned fund share can only sit in a wallet its issuer has approved. A lending pool needs that approval for
        itself before it can take one share. A repo does not: title passes from one approved holder to another.
      </SectionHead>
      <div className={`${prose} grid gap-4`}>
        <p>
          <Out href="https://ascend.gl/blog/first-institutional-repo-on-stellar">Ascend’s repo on Stellar</Out> keeps the
          collateral in a smart contract opened for its client. Here the shares never enter a contract. They only move between
          holders the issuer has already approved.
        </p>
        <p>
          Spiko’s money market funds are the first target. Spiko documents that investors can allowlist a wallet they hold
          themselves, and that{' '}
          <Out href="https://docs.spiko.io/documentation/tokenization/transfers">shares move between allowlisted wallets</Out>.
          This app runs on testnet with a test share.
        </p>
      </div>
      <h3 className="mt-10 mb-4 text-[17px] font-semibold">Shares issued on Stellar mainnet, read by your browser</h3>
      <Records label="Spiko shares on Stellar mainnet" columns={[{ name: 'Fund' }, { name: 'Shares issued', right: true }, { name: 'Token', right: true }]}>
        {SPIKO_TOKENS.map((token, i) => {
          const f = data?.funds[i];
          return (
            <Rec key={token}>
              <Cell>
                <span className="flex items-center gap-3 font-medium">
                  <TokenMark code={f?.symbol ?? '?'} />
                  {f?.symbol ?? 'Spiko fund'}
                </span>
              </Cell>
              <Cell label="Shares issued" right data-metric>
                {f?.supply ?? '…'}
              </Cell>
              <Cell label="Token" right>
                <Out className="font-mono text-[13px]" href={`https://stellar.expert/explorer/public/contract/${token}`}>
                  token {short(token)}
                </Out>
              </Cell>
            </Rec>
          );
        })}
      </Records>
      <div className="mt-4 grid gap-3">
        <Failure error={error} />
        <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          <span>
            {data ? `Read ${data.readAt.toLocaleString()}. ` : loading ? 'Reading mainnet. ' : ''}
            Token addresses as listed in <Out href={SPIKO_API}>Spiko’s public API</Out>.
          </span>
          <Button variant="outline" size="sm" className="h-11 sm:h-8" onClick={() => void reload()} disabled={loading}>
            Read again
          </Button>
        </p>
      </div>
    </section>
  );
}

/** Counts from evidence/holders.md, which holds the method. They need an event archive, so the browser cannot read them again. */
const HOLDERS = [
  { what: 'SAFO holders', n: '1,250', when: '28 Dec 2026' },
  { what: 'USTBL holders', n: '453', when: '28 Dec 2026' },
  { what: 'SAFO transfers', n: '123', when: '7 days, 21 to 28 Dec 2026' },
  { what: 'USTBL transfers', n: '3', when: '7 days, 21 to 28 Dec 2026' },
];

function Need() {
  return (
    <section aria-labelledby="need-h">
      <SectionHead id="need-h" title="For holders who already exist and cannot use a pool" />
      <dl className="grid gap-x-10 gap-y-7 rounded-xl border bg-card p-6 sm:grid-cols-2 lg:grid-cols-5">
        {HOLDERS.map((h) => (
          <Figure key={h.what} label={h.what} note={h.when}>
            {h.n}
          </Figure>
        ))}
        <div>
          <dt className="text-sm text-muted-foreground">Spiko instant withdrawal</dt>
          <dd className="mt-1 text-[26px] leading-8 font-semibold tracking-[-0.02em] tabular-nums">€500,000</dd>
          <dd className="mt-0.5 text-[13px] text-muted-foreground">a day, euros only</dd>
        </div>
      </dl>
      <div className="mt-8 grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,68ch)_1fr]">
        <div className={`${prose} grid gap-4`}>
        <p>
          Spiko pays out{' '}
          <Out href="https://docs.spiko.io/documentation/account_management/deposits_withdrawals">instantly in euros only, up to €500,000 a day</Out>
          . A dollar withdrawal follows the fund’s daily schedule, on business days. Holders do move shares outside it: on
          Sunday 27 December two USTBL transfers between wallets carried 753,708 and 76,755 shares. The one contract we found on Spiko’s mainnet allowlist is Spiko’s own redemption contract. We found no pool
          that can take these shares.
        </p>
        <p>
          The Stellar Development Foundation’s <Out href="https://stellar.org/press/safo-becomes-the-world-s-largest-tokenized-fund-seven-months-after-launch">SAFO release</Out> says nine in ten SAFO investors
          hold their shares on Stellar, “most of them through the Spiko app with no wallet or keys to manage”. So a key that can
          sign is not always a key the investor holds. Overnight is for a holder with its own approved wallet, such as a
          treasury or an onchain fund.
        </p>
        <p className="text-sm text-muted-foreground">
          Stellar mainnet, read 28 Dec 2026. <Out href={`${REPO_URL}/blob/main/evidence/holders.md`}>Sources, method and transfers to open</Out>
        </p>
        </div>
        <Records label="USTBL transfers on Sunday 27 Dec 2026" columns={[{ name: 'USTBL, wallet to wallet' }, { name: 'Shares', right: true }]}>
          {[
            ['First transfer', '753,708', 'https://stellar.expert/explorer/public/tx/372e768fb7ff4b5bfb5e02ba9de86febda03ad2aab35d9f9090a72aea0b018d2'],
            ['Second transfer', '76,755', 'https://stellar.expert/explorer/public/tx/cf186700ffd4a2532c64b9f25aa71ba2cdc82af6fafe4f230415ba35cbb00b99'],
          ].map(([what, n, tx]) => (
            <Rec key={tx}>
              <Cell>{what}</Cell>
              <Cell label="Shares" right>
                <Out href={tx}>{n}</Out>
              </Cell>
            </Rec>
          ))}
        </Records>
      </div>
    </section>
  );
}

const [USTBL, , SAFO] = SPIKO_TOKENS;

/** Anyone's own address against mainnet. It stays in this component and goes to the mainnet RPC only. */
function Check() {
  const [address, setAddress] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Awaited<ReturnType<typeof readHolder>> | null>(null);
  const [error, setError] = useState<{ message: string } | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    setError(null);
    try {
      setResult(await readHolder(address.trim(), (c, fn, args) => view(c, fn, args, mainnet), { ustbl: USTBL, safo: SAFO, manager: SPIKO_MANAGER }));
    } catch (err) {
      setError(toError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="check-h">
      <SectionHead id="check-h" title="Check a wallet on mainnet">
        Paste a Stellar address to see its USTBL and SAFO, and whether USTBL lists it for transfers. Your browser asks the
        mainnet RPC and nothing is signed. The desk itself is on testnet.
      </SectionHead>
      <Ticket title="Holder check" className="max-w-[640px]">
        <form className="grid gap-4" onSubmit={submit} aria-label="Holder check">
          <Field label="Stellar address, G or C">
            <input
              className={`${control} font-mono text-[13px]!`}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value);
                // a result belongs to the address it was read for
                setResult(null);
                setError(null);
              }}
              autoComplete="off"
              spellCheck={false}
              disabled={busy}
              required
            />
          </Field>
          <Button size="lg" className="w-full" disabled={busy}>
            {busy ? 'Reading mainnet…' : 'Read mainnet'}
          </Button>
        </form>
        <Failure error={error} />
        {result && (
          <div className="grid gap-4 border-t pt-5" role="status" data-holder>
            <dl className="grid gap-2.5">
              <Row label="USTBL">{result.ustbl}</Row>
              <Row label="SAFO">{result.safo}</Row>
              <Row label="USTBL allowlist" strong>
                {result.listed ? 'Listed' : 'Not listed'}
              </Row>
            </dl>
            <Note tone={result.listed ? 'good' : 'idle'}>
              {result.listed
                ? 'This address has the WLISTED role on the USTBL permission manager, so it could trade USTBL with another listed holder.'
                : 'This address does not have the WLISTED role on the USTBL permission manager, so it could not trade USTBL with a listed holder.'}
            </Note>
          </div>
        )}
      </Ticket>
    </section>
  );
}

export function Why() {
  return (
    <>
      <PageHead title="The fund keeps office hours">
        <Out href={SCHEDULE}>Spiko’s order schedule</Out> closes at 11:30 AM Paris time for USTBL and 3 PM for SAFO. Later orders wait
        for the next business day. <Out href={`${REPO_URL}/blob/main/evidence/schedule.md`}>Quoted and read 28 Dec 2026</Out>.
      </PageHead>
      <div className="grid gap-20 pt-8 [&>[data-network]]:-mb-10">
        <Note tone="warn" role="note" data-network>
          <strong className="block text-[17px] font-semibold">The holder and transfer numbers on this page are Stellar mainnet.</strong>
          The desk runs on testnet with test shares. No real fund share trades here.
        </Note>
        <Need />
        <Check />
        <Shares />
      </div>
    </>
  );
}
