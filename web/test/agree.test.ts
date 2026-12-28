import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { nativeToScVal } from '@stellar/stellar-sdk';
import { type Agreed, type Later, type Seen, checkForLender, checkForSeller, repoKeys } from '../src/lib/sealed/agree.ts';
import {
  type Keys, type Note, addressField, encodePoint, keysFor, makeNote, publicKey, randomField, ready, toBytes,
} from '../src/lib/sealed/crypto.ts';

before(ready);

const CASH = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const REPO = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
const s = { cash: CASH, repoWasm: 'ab'.repeat(32), auditorId: 7, auditorKey: new Uint8Array(64) };
const agreed: Agreed = {
  seller: 'seller', lender: 'lender', shares: 'shares', units: 1_000_000n, open_by: 100n, term_secs: 3600n, grace_secs: 3600n,
  delivery_secs: 3600n, price: 98_000_000n, bond: 5_000_000n, buyBack: 98_100_000n,
};

/** The payment as the token takes it. The check reads only the four fields that the seller opens. */
const paid = ({ commitment, r_e_point, sigma, v_tilde }: Note) => {
  const struct = { payload: { c_transfer: commitment, r_e_point, sigma, v_tilde }, proof: new Uint8Array(4) };
  const names = (o: object) => Object.fromEntries(Object.keys(o).map((k) => [k, ['symbol', null]]));
  const payload = nativeToScVal(struct.payload, { type: names(struct.payload) as never });
  const all = nativeToScVal({ payload, proof: struct.proof }, { type: names(struct) as never });
  return nativeToScVal(all.toXdr());
};

function deal() {
  const [seller, lender] = [1, 2].map(() => keysFor(randomField(), addressField(CASH)));
  const repo = repoKeys(s, seller, encodePoint(lender.pvk), REPO);
  const account = (k: Keys) => ({
    spending_public_key: encodePoint(k.y), viewing_public_key: encodePoint(k.pvk), auditor_id: 7,
    spendable_commitment: new Uint8Array(64), receiving_commitment: new Uint8Array(64),
  });
  const bond: Note = makeNote(lender.vk, repo.pvk, agreed.bond, randomField());
  const seen: Seen = {
    wasm: s.repoWasm,
    repo: {
      terms: { ...agreed, cash: CASH }, status: 1, notes: { bond }, matures_at: 0n, grace_ends_at: 0n, deliver_by: 0n,
    },
    account: { ...account(repo), receiving_commitment: bond.commitment },
    seller: account(seller),
    lender: account(lender),
  };
  const price: Note = makeNote(lender.vk, seller.pvk, agreed.price, randomField());
  const later: Later = {
    repay: makeNote(seller.vk, repo.pvk, agreed.buyBack, randomField()),
    refund: makeNote(repo.vk, seller.pvk, agreed.buyBack, randomField()),
  };
  return { seller, lender, repo, seen, price, later };
}
type Deal = ReturnType<typeof deal>;
const forSeller = (d: Deal) => checkForSeller(s, REPO, d.seller, d.seen, agreed, paid(d.price), d.later);
const forLender = (d: Deal) => checkForLender(s, REPO, d.lender, d.seen, agreed, d.later);

test('an honest deal passes both checks', () => {
  const d = deal();
  forSeller(d);
  forLender(d);
});

test('the seller does not sign a repo that is not the agreed one', () => {
  const cheats: Record<string, (d: Deal) => void> = {
    'other code': (d) => (d.seen.wasm = 'cd'.repeat(32)),
    'more shares': (d) => (d.seen.repo.terms.units *= 100n),
    'another share token': (d) => (d.seen.repo.terms.shares = 'hostile'),
    'another cash token': (d) => (d.seen.repo.terms.cash = 'hostile'),
    'a shorter term': (d) => (d.seen.repo.terms.term_secs = 1800n),
    'a shorter grace': (d) => (d.seen.repo.terms.grace_secs = 1800n),
    'another lender': (d) => (d.seen.repo.terms.lender = 'other'),
    'an auditor of the lender': (d) => (d.seen.account.auditor_id = 8),
    'an account with a key of its own': (d) => (d.seen.account.spending_public_key = encodePoint(d.lender.y)),
    'a bond that is not there': (d) => (d.seen.account.receiving_commitment = new Uint8Array(64)),
    'a small bond': (d) => {
      d.seen.repo.notes.bond = makeNote(d.lender.vk, d.repo.pvk, 1n, 5n);
      d.seen.account.receiving_commitment = d.seen.repo.notes.bond.commitment;
    },
    'one unit as the price': (d) => (d.price = makeNote(d.lender.vk, d.seller.pvk, 1n, 5n)),
    'a price that opens for nobody': (d) => (d.price = { ...d.price, v_tilde: toBytes(1n) }),
    'a small refund': (d) => (d.later.refund = makeNote(d.repo.vk, d.seller.pvk, 1n, 5n)),
    // Opens to the right amount with the repo key, but only the lender knows its ephemeral key.
    'a buy back that only the lender could pay': (d) => (d.later.repay = makeNote(d.lender.vk, d.repo.pvk, agreed.buyBack, 5n)),
  };
  for (const [name, cheat] of Object.entries(cheats)) {
    const d = deal();
    cheat(d);
    assert.throws(() => forSeller(d), /Do not sign/, name);
  }
});

test('the lender does not sign a buy back or a refund that is not the agreed one', () => {
  const cheats: Record<string, (d: Deal) => void> = {
    'one unit as the buy back': (d) => (d.later.repay = makeNote(d.seller.vk, d.repo.pvk, 1n, 5n)),
    'a refund that takes the bond': (d) => (d.later.refund = makeNote(d.repo.vk, d.seller.pvk, agreed.buyBack + agreed.bond, 5n)),
    'a refund that nobody can pay': (d) => (d.later.refund = { ...d.later.refund, commitment: encodePoint(publicKey(9n)) }),
  };
  for (const [name, cheat] of Object.entries(cheats)) {
    const d = deal();
    cheat(d);
    assert.throws(() => forLender(d), /Do not sign/, name);
  }
});
