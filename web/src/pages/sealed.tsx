// The run where the cash terms are not in the public record, and the three ways to read it.
import { Ticket } from '../components/site.tsx';
import { DEPLOYMENT, SEALED, USDC } from '../config.ts';
import { addr, balance, eventsOf, invoke, trust } from '../lib/chain.ts';
import type { Share } from '../lib/desk.ts';
import { UNIT, cashFor, contractPrice, fmt, short } from '../lib/format.ts';
import type { Agreed, Later, Party, Price, Sealed } from '../lib/sealed/repo.ts';
import { Failure, TxLink, useLoad } from '../ui.tsx';
import { NAMES, dexMove, topUp, usdc, type Ctx, type Role, type Step } from './run.ts';
import { nativeToScVal } from '@stellar/stellar-sdk';

export const SEALED_ROLES = ['seller', 'lender'] as const;
type Side = (typeof SEALED_ROLES)[number];

// The prover is several megabytes, so it loads with the first sealed step.
async function lib() {
  const [repo, crypto] = await Promise.all([import('../lib/sealed/repo.ts'), import('../lib/sealed/crypto.ts')]);
  await crypto.ready();
  return { ...repo, ...crypto };
}

const HOUR = 3600n;
/** What each account seals. Public, so it is a round number above what the repo needs. */
const SEAL: Record<Side, bigint> = { seller: 5n * UNIT, lender: 60n * UNIT };
const priceOf = (c: Ctx) => cashFor(c.lot, contractPrice(UNIT, c.share.decimals));
const buyBackOf = (c: Ctx) => priceOf(c) + 200_000n;
const bondOf = (c: Ctx) => priceOf(c) / 20n;
const lotText = (c: Ctx) => `${fmt(c.lot, c.share.decimals)} ${c.share.code} (test token)`;

const unhex = (h: string) => Uint8Array.from(h.match(/../g) ?? [], (x) => parseInt(x, 16));

const deployment = (ids: Record<string, string>): Sealed => ({
  cash: SEALED!.sealed_cash.id,
  repoWasm: SEALED!.sealed_repo.wasm_hash,
  auditorId: Number(ids.auditorId),
  auditorKey: unhex(ids.auditorKey),
});

async function partyOf(c: Ctx, side: Side): Promise<Party> {
  const { keysFor, addressField } = await lib();
  return {
    signer: c.who[side],
    keys: keysFor(BigInt(c.ids[side + 'Sk']), addressField(SEALED!.sealed_cash.id)),
    spend: { v: BigInt(c.ids[side + 'V']), r: BigInt(c.ids[side + 'R']) },
    since: c.ids[side + 'Since'],
  };
}
function keep(c: Ctx, side: Side, p: Party) {
  c.ids[side + 'Sk'] = String(p.keys.sk);
  c.ids[side + 'V'] = String(p.spend.v);
  c.ids[side + 'R'] = String(p.spend.r);
  c.ids[side + 'Since'] = p.since;
}

/** The deal both parties hold the contract to. */
const agreedOf = (c: Ctx): Agreed => ({
  seller: c.who.seller.address,
  lender: c.who.lender.address,
  shares: c.share.sac,
  units: c.lot,
  open_by: BigInt(c.ids.openBy),
  term_secs: HOUR,
  grace_secs: HOUR,
  delivery_secs: HOUR,
  price: priceOf(c),
  bond: bondOf(c),
  buyBack: buyBackOf(c),
});

type Prepared = { id: string; later: Later; price: Price };
let prepared: Prepared | null = null;
/** The seller fixes the buy back, the lender proves the price, then each checks what the other made. */
async function prepare(c: Ctx): Promise<Prepared> {
  if (prepared?.id === c.ids.repo) return prepared;
  const l = await lib();
  const s = deployment(c.ids);
  const [seller, lender] = await Promise.all([partyOf(c, 'seller'), partyOf(c, 'lender')]);
  const later = await l.sellerTerms(s, seller, c.ids.repo, buyBackOf(c));
  const price = await l.preparePrice(s, lender, seller.signer.address, priceOf(c));
  await l.sellerReads(s, seller, c.ids.repo, agreedOf(c), price.data, later);
  await l.lenderReads(s, lender, c.ids.repo, agreedOf(c), later);
  return (prepared = { id: c.ids.repo, later, price });
}

export const sealedSteps = (setup: Step[]): Step[] => [
  ...setup,
  {
    title: 'Get test USDC',
    why: 'Circle testnet USDC, bought with test XLM on the testnet exchange.',
    signer: 'both accounts',
    action: 'Sign the setup transactions',
    preview: async (c) => [
      { kind: 'flag', what: 'Trustlines for USDC on both accounts' },
      ...(await dexMove(c.who.lender, NAMES.lender, SEAL.lender)),
      ...(await dexMove(c.who.seller, NAMES.seller, SEAL.seller)),
    ],
    run: async (c, p, sent) => {
      for (const r of SEALED_ROLES) {
        if ((await balance(USDC.sac, c.who[r].address)) === null) sent((await trust(c.who[r], USDC.code, USDC.issuer, p)).hash);
        await topUp(c.who[r], SEAL[r], p, sent);
      }
      return 'Both accounts hold USDC.';
    },
  },
  {
    title: 'Open sealed cash accounts and name an auditor',
    why: 'Each account gets a second key that opens its sealed amounts. You also make an auditor key in this tab: it can read every payment of these accounts and move none. The keys live only in this tab: if you close it, the run ends.',
    signer: 'both accounts',
    action: 'Make the keys and register',
    preview: async () => [
      { kind: 'flag', what: 'The auditor’s public key goes on the chain. Its secret key stays in this tab.' },
      { kind: 'flag', what: 'Both accounts register on the sealed cash token. Each sends a proof made in this browser, which can take some seconds.' },
    ],
    run: async (c, p, sent) => {
      const l = await lib();
      if (!c.ids.auditorId) {
        const secret = l.randomField();
        const key = l.encodePoint(l.publicKey(secret));
        const r = await invoke(c.who.seller, SEALED!.auditor_keys.id, 'add_key', [nativeToScVal(key)], p);
        sent(r.hash);
        Object.assign(c.ids, { auditor: String(secret), auditorKey: l.toHex(key), auditorId: String(r.value) });
      }
      for (const r of SEALED_ROLES) {
        if (c.ids[r + 'Sk']) continue;
        const { party, sent: tx } = await l.joinCash(deployment(c.ids), c.who[r], p);
        keep(c, r, party);
        sent(tx.hash);
      }
      return 'Both accounts can hold sealed USDC.';
    },
  },
  {
    title: 'Move USDC into the sealed balance',
    why: 'This step is public, like moving it out again. Move a round number that is larger than the trade.',
    signer: 'both accounts',
    action: 'Sign both deposits',
    preview: async () => SEALED_ROLES.map((r) => ({ kind: 'cash' as const, what: usdc(SEAL[r]), from: NAMES[r], to: 'its own sealed balance' })),
    run: async (c, p, sent) => {
      const l = await lib();
      for (const r of SEALED_ROLES) {
        if (BigInt(c.ids[r + 'V']) > 0n) continue;
        const party = await partyOf(c, r);
        const s = deployment(c.ids);
        // after a merge that failed the deposit is already in
        const here = (await balance(USDC.sac, c.who[r].address)) ?? 0n;
        sent((here < SEAL[r] ? await l.mergeIn(s, party, p) : await l.sealCash(s, party, SEAL[r], p)).hash);
        keep(c, r, party);
      }
      return 'Both sealed balances are ready.';
    },
  },
  {
    title: 'Lender proposes the repo and locks a bond',
    why: 'Each sealed repo is its own contract. It has an account on the cash token and none for shares. The bond goes in as a sealed payment.',
    signer: NAMES.lender,
    action: 'Sign as the lender',
    preview: async (c) => [
      { kind: 'flag', what: `Public terms: ${lotText(c)}, 1 hour term, 1 hour grace, return signed within 1 hour, open for 1 hour` },
      { kind: 'cash', what: `${usdc(bondOf(c))} bond, sealed`, from: NAMES.lender, to: 'repo contract' },
    ],
    run: async (c, p, sent) => {
      const l = await lib();
      const lender = await partyOf(c, 'lender');
      c.ids.openBy = String(BigInt(Math.floor(Date.now() / 1000)) + HOUR);
      const id = await l.proposeSealed(deployment(c.ids), lender, agreedOf(c), (_, tx) => sent(tx.hash), p);
      keep(c, 'lender', lender);
      c.ids.repo = id;
      return `Repo ${short(id)} is funded.`;
    },
  },
  {
    title: 'Sell your shares, both sign once',
    why: 'Your key opened the lender’s payment and bond and found the agreed amounts. This page also checked the contract code and every public term. The shares and the cash change hands in one transaction.',
    signer: 'both accounts',
    action: 'Sign as both',
    preview: async (c) => {
      await prepare(c);
      const read = agreedOf(c);
      const each = ((read.price + read.bond) * 10n ** BigInt(c.share.decimals)) / c.lot;
      return [
        { kind: 'share', what: `${lotText(c)}, public`, from: NAMES.seller, to: NAMES.lender },
        { kind: 'cash', what: `${usdc(read.price)}, sealed`, from: NAMES.lender, to: NAMES.seller },
        { kind: 'flag', what: `You may buy the shares back for ${usdc(read.buyBack)}. The amount is fixed now and does not grow.` },
        {
          kind: 'flag',
          what: `If the lender does not return your shares you end with ${usdc(read.price + read.bond)} instead of them: the price plus the ${usdc(read.bond)} bond, ${fmt(each)} per share`,
        },
      ];
    },
    run: async (c, p, sent) => {
      const l = await lib();
      const { later, price } = await prepare(c);
      const [seller, lender] = await Promise.all([partyOf(c, 'seller'), partyOf(c, 'lender')]);
      if (!c.ids.openTx) {
        const tx = await l.openSealed(deployment(c.ids), seller, lender, c.ids.repo, agreedOf(c), price, later, p);
        sent(tx.hash);
        c.ids.openTx = tx.hash;
        keep(c, 'lender', lender);
      }
      sent((await l.mergeIn(deployment(c.ids), seller, p)).hash);
      keep(c, 'seller', seller);
      prepared = null;
      return 'The lender has the shares and you have the cash. Read the same transaction three ways in the panel beside this.';
    },
  },
  {
    title: 'Pay the agreed price and ask for your shares',
    why: 'The contract cannot read the amount. It holds the commitment both of you signed and refuses a payment that does not carry it.',
    signer: NAMES.seller,
    action: 'Sign as you',
    preview: async (c) => {
      const l = await lib();
      const seller = await partyOf(c, 'seller');
      const [amount, repo] = await Promise.all([l.sealedBuyBack(deployment(c.ids), seller.keys, c.ids.repo), l.getSealed(c.ids.repo)]);
      const due = Math.max(Date.now() / 1000, Number(repo.matures_at)) + Number(repo.terms.delivery_secs);
      const at = (secs: number) => new Date(secs * 1000).toLocaleString();
      return [
        { kind: 'cash', what: `${usdc(amount)}, sealed`, from: NAMES.seller, to: 'repo contract, held until delivery' },
        { kind: 'flag', what: `The lender has until ${at(due)} to deliver. After that you can claim this payment back plus the bond, until ${at(due + l.CLAIM_SECS)}. Later the lender may take the bond and leave you the payment.` },
      ];
    },
    run: async (c, p, sent) => {
      const l = await lib();
      const seller = await partyOf(c, 'seller');
      const tx = await l.requestSealedReturn(deployment(c.ids), seller, c.ids.repo, p);
      sent(tx.hash);
      c.ids.returnTx = tx.hash;
      keep(c, 'seller', seller);
      return 'Return requested. The repo holds your payment.';
    },
  },
  {
    title: 'Lender delivers the shares',
    why: 'In this run you are also the lender, so you can deliver at once. A lender who misses the deadline loses the bond to you.',
    signer: NAMES.lender,
    action: 'Sign as the lender',
    preview: async (c) => [{ kind: 'share', what: `${lotText(c)}, public`, from: NAMES.lender, to: NAMES.seller }],
    run: async (c, p, sent) => {
      const l = await lib();
      sent((await l.deliverSealed(c.who.lender, c.ids.repo, p)).hash);
      return 'Your shares are back. The balance of the repo now belongs to the lender.';
    },
  },
  {
    title: 'Lender collects',
    why: 'The repo contract pays its whole balance to the one party its final state names.',
    signer: NAMES.lender,
    action: 'Sign as the lender',
    preview: async (c) => {
      const l = await lib();
      const { spend } = await l.sealedBalance(deployment(c.ids), (await partyOf(c, 'lender')).keys, c.ids.repo);
      return [{ kind: 'cash', what: `${usdc(spend.v)}, sealed`, from: 'repo contract', to: NAMES.lender }];
    },
    run: async (c, p, sent) => {
      const l = await lib();
      const lender = await partyOf(c, 'lender');
      const s = deployment(c.ids);
      sent((await l.collectSealed(s, lender, c.ids.repo, p)).sent.hash);
      sent((await l.mergeIn(s, lender, p)).hash);
      keep(c, 'lender', lender);
      return 'The lender has the cash, the interest and the bond in its sealed balance.';
    },
  },
];

/** One transaction as the issuer, the auditor and the two parties can read it. */
export function Readers({ ids, share }: { ids: Record<string, string>; share: Share }) {
  const { data, error, loading } = useLoad(async () => {
    if (!ids.openTx) return null;
    const l = await lib();
    const s = deployment(ids);
    const events = await eventsOf(ids.openTx);
    const moved = events.find((e) => e.contract === share.sac && e.topics[0] === 'transfer');
    const paid = events.find((e) => e.contract === s.cash && e.topics[0] === 'transfer');
    if (!moved || !paid) return null;
    const units = typeof moved.data === 'bigint' ? moved.data : (moved.data as { amount: bigint }).amount;
    const sealed = paid.data as { v_tilde: Uint8Array };
    const mine = l.keysFor(BigInt(ids.sellerSk), l.addressField(s.cash));
    const { notes } = await l.getSealed(ids.repo);
    return {
      units,
      field: l.toHex(sealed.v_tilde),
      audited: await l.auditPayment(s, BigInt(ids.auditor), ids.openTx),
      price: l.openNote(mine.vk, notes.price!).v,
      buyBack: await l.sealedBuyBack(s, mine, ids.repo),
    };
  }, [ids.openTx]);
  if (!ids.openTx) return null;
  return (
    <Ticket title="The sale, read three ways" aria-labelledby="readers-h" aria-busy={loading}>
      <p>
        <TxLink hash={ids.openTx} />
      </p>
      {loading && !data && <p className="text-sm text-muted-foreground">Reading the transaction from testnet.</p>}
      <Failure error={error} />
      {data && (
        <dl className="grid gap-5 text-[15px] leading-6">
          <div>
            <dt className="font-semibold">The issuer, or anyone without a key</dt>
            <dd className="mt-1 text-muted-foreground">
              {fmt(data.units, share.decimals)} {share.code} moved from the seller to the lender. A sealed payment went the other
              way. Its amount field:
              <span className="mt-2 block rounded-lg bg-muted px-3 py-2 font-mono text-xs break-all text-foreground">{data.field}</span>
            </dd>
          </div>
          <div>
            <dt className="font-semibold">The auditor, with the auditor key</dt>
            <dd className="mt-1 text-muted-foreground">
              The payment is <strong className="font-semibold text-foreground">{fmt(data.audited)} USDC</strong>.
            </dd>
          </div>
          <div>
            <dt className="font-semibold">The seller and the lender, each with its own key</dt>
            <dd className="mt-1 text-muted-foreground">
              Price <strong className="font-semibold text-foreground">{fmt(data.price)} USDC</strong>, buy back{' '}
              <strong className="font-semibold text-foreground">{fmt(data.buyBack)} USDC</strong>.
            </dd>
          </div>
        </dl>
      )}
    </Ticket>
  );
}
