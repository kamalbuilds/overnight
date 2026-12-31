import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Offer, Repo } from '../src/lib/desk.ts';
import { calendar, quoteSheet, repoSheet, termSheet, whyLess } from '../src/lib/terms.ts';

const DESK = 'CCL3DL6CZQIRYWP5F4NLIU7YWD6U3735JVZSZ24I3ZQCKSPT7FDI7WAJ';
const SHARE = { code: 'tUSTBL', decimals: 5 };
const T0 = 1_798_000_000n;
const WRITTEN = new Date('2026-12-29T12:00:00Z');
const repo = {
  id: 26n, units: 10_000_000n, cash: 990_000_000n, bond: 29_700_000n, rate_bps: 500, opened_at: T0, matures_at: T0 + 259_200n,
  grace_ends_at: T0 + 345_600n, delivery: 1, delivery_secs: 86_400n, deliver_by: 0n, owed: 0n,
} as Repo;

test('a quote sheet says testnet and carries the figures of the offer', () => {
  const offer = { id: 18n, price: 9_900_000_000n, bond_bps: 300, rate_bps: 500, term_secs: 259_200n, grace_secs: 86_400n, delivery: 1, delivery_secs: 86_400n } as Offer;
  // the contract prices 10,000,000 raw units, so 0.99 a share of 5 decimals
  const out = termSheet(quoteSheet({ ...offer, price: 990_000_000n }, 10_000_000n, SHARE, DESK), WRITTEN);
  for (const line of [
    'Overnight: terms (TESTNET)', `Desk contract: ${DESK}`, 'Offer: #18', 'Shares: 100.00 tUSTBL', 'Price per share: 0.99 USDC',
    'Cash for the sale: 99.00 USDC', 'Lender bond: 2.97 USDC', 'Repayment estimate: 99.04125 USDC if bought back at maturity',
    'If the lender does not return the shares: the seller ends with 101.97 USDC, price plus bond',
  ])
    assert.ok(out.includes(line), line);
  assert.doesNotMatch(out, /^Repo:|Matures|Grace ends/m);
});

test('a repo sheet has its id, hashes and UTC deadlines', () => {
  const out = termSheet(repoSheet(repo, SHARE, DESK, 'Open', [{ what: 'Sale transaction', hash: 'ab'.repeat(32) }]), WRITTEN);
  for (const line of ['Repo: #26', 'Status: Open', `Sale transaction: ${'ab'.repeat(32)}`, 'Term: 3d 0h', 'Grace after maturity: 1d 0h', 'Matures: 2026-12-26 04:26:40 UTC', 'Grace ends: 2026-12-27 04:26:40 UTC'])
    assert.ok(out.includes(line), `${line}\n${out}`);
});

test('the calendar has one UTC event per deadline and legal lines', () => {
  const open = calendar(repoSheet(repo, SHARE, DESK, 'Open', []), WRITTEN);
  assert.deepEqual(open.match(/^DTSTART:.*$/gm)!.map((l) => l.trim()), ['DTSTART:20261226T042640Z', 'DTSTART:20261227T042640Z']);
  const returning = calendar(repoSheet({ ...repo, deliver_by: T0 + 400_000n }, SHARE, DESK, 'Returning', []), WRITTEN);
  assert.equal(returning.match(/^BEGIN:VEVENT/gm)!.length, 3);
  assert.match(returning, /DTSTART:20261227T193320Z/);
  assert.match(returning, /SUMMARY:Lender delivery due: repo #26\\, 100\.00 tUSTBL \(TESTNET\)/);
  for (const line of returning.split('\r\n')) assert.ok(line.length <= 75 && !line.includes('\n'), line);
});

test('why a lender pays less than the shares are worth, with the figures it is given', () => {
  const out = whyLess(9_900_000n, 412_500n);
  assert.match(out, /normally bids under what the shares are worth/);
  assert.match(out, /cushion if you never buy back/);
  assert.match(out, /at the same 0\.99 USDC a share and you pay only the interest, 0\.04125 USDC$/);
});

test('a sheet states the cost in USDC and what happens to the gap', () => {
  const offer = { id: 18n, price: 990_000_000n, bond_bps: 300, rate_bps: 500, term_secs: 259_200n, grace_secs: 86_400n, delivery: 0 } as Offer;
  const quote = termSheet(quoteSheet(offer, 10_000_000n, SHARE, DESK), WRITTEN);
  assert.match(quote, /^Cost of the trade: 0\.04125 USDC interest if bought back at maturity$/m);
  assert.match(quote, /^The gap: .*normally under what the shares are worth.*comes back to the seller on buy back/m);
  const returning = termSheet(repoSheet({ ...repo, owed: repo.cash + 1_234_567n }, SHARE, DESK, 'Returning', []), WRITTEN);
  assert.match(returning, /^Cost of the trade: 0\.1234567 USDC interest$/m);
});
