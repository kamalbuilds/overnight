import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bondFor, cashFor, contractPrice, perShare, fmt, interest, parseAmount, plain, UNIT } from '../src/lib/format.ts';
import { explain } from '../src/lib/errors.ts';

test('amounts round trip at 7 decimals', () => {
  assert.equal(parseAmount('1,234.5'), 12_345_000_000n);
  assert.equal(fmt(12_345_000_000n), '1,234.50');
  assert.equal(fmt(1n), '0.0000001');
  assert.equal(plain(5_250_000_001n), '525.0000001');
  assert.throws(() => parseAmount('1.00000001'));
  assert.throws(() => parseAmount('-1'));
});

test('cash, bond and interest match contracts/INTERFACE.md', () => {
  const cash = cashFor(500n * UNIT, UNIT);
  assert.equal(cash, 500n * UNIT);
  assert.equal(bondFor(cash, 500), 25n * UNIT);
  // 500 USDC at 5% for 360 days is 25 USDC exactly
  assert.equal(interest(cash, 500, 360n * 86_400n), 25n * UNIT);
  // one second rounds up, never down
  assert.equal(interest(cash, 500, 1n), 9n);
  assert.equal(interest(cash, 500, 0n), 0n);
});

test('5-decimal shares price and print from the token decimals', () => {
  const price = contractPrice(UNIT, 5); // 1 USDC per share
  assert.equal(cashFor(parseAmount('500', 5), price), 500n * UNIT);
  assert.equal(perShare(price, 5), UNIT);
  assert.equal(fmt(50_000_001n, 5), '500.00001');
  assert.throws(() => parseAmount('1.000001', 5));
});

test('failures read as what happened', () => {
  const sim = (n: number, extra = '') => new Error(`HostError: Error(Contract, #${n}) ${extra}`);
  assert.match(explain(sim(115)), /expired/);
  assert.match(explain(sim(11, '"balance is deauthorized"')), /frozen/);
  assert.match(explain(sim(10, 'resulting balance is not within the allowed range')), /Not enough balance/);
  assert.match(explain(sim(201)), /already received/);
  assert.match(explain(sim(133)), /cannot be rolled/);
  assert.match(explain(sim(11)), /#11/);
  assert.match(explain(new Error('User rejected the request')), /rejected the signature/);
  assert.match(explain({ code: -1, message: 'The user closed the modal.' }), /rejected the signature/);
  assert.match(explain(new Error('Request timed out')), /did not answer/);
});
