import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Offer, Repo } from '../src/lib/desk.ts';
import { cashOnOffer, listedFor, nextStep, reposOf, rollPayment, rollTargets } from '../src/lib/repos.ts';

const NOW = 1_000_000;
const repo = (over: Partial<Repo> = {}) =>
  ({ id: 1n, seller: 'me', lender: 'old', asset: 'A', units: 100_000_000n, status: 0, delivery: 0, matures_at: BigInt(NOW + 100), grace_ends_at: BigInt(NOW + 200), deliver_by: 0n, ...over }) as Repo;
const offer = (over: Partial<Offer> = {}) =>
  ({ id: 9n, lender: 'new', asset: 'A', price: 10_000_000n, rate_bps: 500, bond_bps: 200, min_units: 1n, units_left: 100_000_000n, expires_at: BigInt(NOW + 100), delivery: 0, ...over }) as Offer;

test('a roll is offered only where the contract would take it', () => {
  const ids = (r: Repo, ...o: Offer[]) => rollTargets(r, o, 'me', NOW).map((x) => x.id);
  assert.deepEqual(ids(repo(), offer()), [9n]);
  // signed, closed, past grace, or somebody else's
  for (const r of [repo({ delivery: 1 }), repo({ status: 1 }), repo({ grace_ends_at: BigInt(NOW) }), repo({ seller: 'other' })])
    assert.deepEqual(ids(r, offer()), []);
  for (const o of [
    offer({ delivery: 1 }), offer({ asset: 'B' }), offer({ lender: 'old' }), offer({ lender: 'me' }), offer({ expires_at: BigInt(NOW) }),
    offer({ units_left: 99_999_999n }), offer({ min_units: 200_000_000n, units_left: 300_000_000n }), offer({ bond_bps: 0 }),
  ])
    assert.deepEqual(ids(repo(), o), []);
  assert.deepEqual(ids(repo(), offer({ id: 2n, rate_bps: 600 }), offer({ id: 3n, rate_bps: 400 })), [3n, 2n]);
});

test('the net payment is what is owed less what the new offer pays', () => {
  assert.deepEqual(rollPayment(1_010n, 1_015n, 900n), { net: 110n, max: 115n });
  // the new offer pays more than is owed: the seller signs nothing and receives the difference
  assert.deepEqual(rollPayment(1_010n, 1_015n, 1_100n), { net: -90n, max: 0n });
});

test('expired offers are not advertised as cash on offer', () => {
  const offers = [offer({ cash_left: 100n }), offer({ cash_left: 40n, expires_at: BigInt(NOW) }), offer({ cash_left: 7n, expires_at: BigInt(NOW - 1) })];
  assert.equal(cashOnOffer(offers, NOW), 100n);
});

test('the list is cut to the wallet when asked, or to a whole pasted address without one', () => {
  const G = 'GBYCWH2QQX4LPAAE7AXJQDXR5EZEGYFMUFNBDP4DS3KU7QB6WPJKFI2F';
  const C = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
  assert.equal(listedFor('me', true, G), 'me');
  assert.equal(listedFor('me', false, G), null);
  assert.equal(listedFor(undefined, false, ` ${G} `), G);
  assert.equal(listedFor(undefined, false, C), C);
  for (const half of ['', 'G', G.slice(0, -1), `${G.slice(0, -1)}A`]) assert.equal(listedFor(undefined, true, half), null);
});

test('only mine keeps both sides, soonest deadline first and closed ones last', () => {
  const at = (id: bigint, over: Partial<Repo>) => repo({ id, ...over });
  const list = [
    at(5n, { status: 1 }),
    at(4n, { matures_at: BigInt(NOW + 500), grace_ends_at: BigInt(NOW + 900) }),
    at(3n, { seller: 'x', lender: 'me', status: 5, deliver_by: BigInt(NOW + 50) }),
    at(2n, { matures_at: BigInt(NOW - 500), grace_ends_at: BigInt(NOW - 100) }),
    at(1n, { seller: 'x', lender: 'y' }),
  ];
  assert.deepEqual(reposOf(list, 'me', NOW).map((r) => r.id), [2n, 3n, 4n, 5n]);
});

test('a repo past a deadline says who can do what next, at the contract boundaries', () => {
  const at = (over: Partial<Repo>, now = NOW) => nextStep(repo(over), now);
  const open = { matures_at: BigInt(NOW - 10), grace_ends_at: BigInt(NOW) };
  assert.equal(at({ matures_at: BigInt(NOW), grace_ends_at: BigInt(NOW + 9) }), '');
  // grace includes its last second: the contract refuses only now > grace_ends_at
  assert.match(at(open), /seller can still buy back/);
  assert.match(at({ ...open, delivery: 1 }), /seller can still request the return/);
  assert.match(at(open, NOW + 1), /Anyone with a connected wallet can close it as defaulted/);
  const back = { status: 5, deliver_by: BigInt(NOW) };
  assert.equal(at(back), '');
  assert.match(at(back, NOW + 1), /seller can claim/);
  assert.match(at(back, NOW + 1), /lender can still deliver/);
  assert.doesNotMatch(at(back, NOW + 604_800), /unwind/);
  assert.match(at(back, NOW + 604_801), /Anyone can now unwind/);
  assert.match(at({ status: 2 }), /seller kept the cash/);
  assert.match(at({ status: 3 }), /lender kept the shares/);
  assert.match(at({ status: 6 }), /Withdraw/);
  for (const status of [1, 4]) assert.equal(at({ status }), '');
});
