import { test } from 'node:test';
import assert from 'node:assert/strict';
import { bondFor, cashFor, contractPrice, cover, sellable, perShare, fmt, interest, parseAmount, plain, repoHashes, UNIT } from '../src/lib/format.ts';
import { ask } from '../src/lib/ask.ts';
import { walletOps } from '../src/lib/fund.ts';
import { Asset, Keypair, Operation } from '@stellar/stellar-sdk';
import { explain } from '../src/lib/errors.ts';

test('amounts round trip at 7 decimals', () => {
  assert.equal(parseAmount('1,234.5'), 12_345_000_000n);
  assert.equal(fmt(12_345_000_000n), '1,234.50');
  assert.equal(fmt(1n), '0.0000001');
  assert.equal(plain(5_250_000_001n), '525.0000001');
  assert.throws(() => parseAmount('1.00000001'));
  assert.throws(() => parseAmount('-1'));
});

test('cash, bond and interest match contracts/METHODS.md', () => {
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

test('price plus bond against the value the seller gives the lot', () => {
  // 100 shares of 5 decimals at 0.98 with a 5% bond: the seller holds 102.90 if the lender fails
  const c = (worth: string) => cover(parseAmount('100', 5), contractPrice(parseAmount('0.98'), 5), 500, parseAmount(worth), 5);
  assert.deepEqual(c('1.029'), { held: parseAmount('102.9'), lot: parseAmount('102.9'), short: 0n });
  assert.equal(c('1').short, 0n);
  assert.equal(c('1.05').short, parseAmount('2.1'));
  // a lot that does not divide is rounded up, never down
  assert.equal(cover(1n, contractPrice(UNIT, 5), 0, 1n, 5).lot, 1n);
});

test('a sale defaults to what the wallet can part with', () => {
  const k = (n: string) => parseAmount(n, 5);
  // the offer is larger than the wallet: sell the wallet, less one unit on a signed sale
  assert.equal(sellable(k('1000'), k('1500'), false), k('1000'));
  assert.equal(sellable(k('1000'), k('1500'), true), k('999.99999'));
  // the wallet is larger than the offer
  assert.equal(sellable(k('1000'), k('200'), true), k('200'));
  assert.equal(sellable(0n, k('200'), true), 0n);
  assert.equal(sellable(1n, k('200'), true), 0n);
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

test('a repo only ever gets its own recorded hashes', async () => {
  const { steps } = (await import('../../deployments/testnet.json', { with: { type: 'json' } })).default;
  const hash = (name: string) => steps.find((s) => s.step === name)!.hash;
  assert.deepEqual(repoHashes(steps, 4n), { sell: hash('sell 10 shares, open repo 4'), buyBack: hash('repurchase repo 4') });
  assert.deepEqual(repoHashes(steps, 1n), {
    sell: hash('claimer sells 1 share(s) into standing offer 4, repo 1'),
    buyBack: hash('maker delivers repo 1'),
  });
  // opened by a roll, so there is no sale of its own
  assert.deepEqual(repoHashes(steps, 8n), { sell: undefined, buyBack: hash('repurchase repo 8') });
  assert.deepEqual(repoHashes(steps, 3n), { sell: undefined, buyBack: undefined });
  // "repurchase repo 5: bond to seller" ended in a failed delivery, not a buy back
  assert.equal(repoHashes(steps, 5n).buyBack, undefined);
});

test('a busy network is asked again, any other failure is not', async () => {
  let asked = 0;
  const busyOnce = async () => {
    if (++asked === 1) throw { code: -32004, message: 'preflight queue full; retry later' };
    return 'answer';
  };
  assert.equal(await ask(busyOnce), 'answer');
  assert.equal(asked, 2);
  await assert.rejects(ask(async () => { asked++; throw new Error('Error(Contract, #415)'); }), /#415/);
  assert.equal(asked, 3);
});

test('a slow read is asked again twice, then fails', async () => {
  let asked = 0;
  const slowOnce = async () => (++asked === 1 ? new Promise<string>(() => {}) : 'answer');
  assert.equal(await ask(slowOnce, 20), 'answer');
  assert.equal(asked, 2);
  asked = 0;
  await assert.rejects(ask(() => (asked++, new Promise<string>(() => {})), 20), /timed out/);
  assert.equal(asked, 3);
});

test('wallet setup buys only the test USDC and trustlines it lacks, in one transaction', () => {
  const usdc = new Asset('USDC', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
  const share = new Asset('TESTFUND', 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5');
  const me = Keypair.random().publicKey();
  const kinds = (have: { usdc: bigint | null; share: bigint | null }, target = 50n * UNIT) =>
    walletOps(me, usdc, share, have, target).map((o) => Operation.fromXDRObject(o).type);
  assert.deepEqual(kinds({ usdc: null, share: null }), ['changeTrust', 'pathPaymentStrictReceive', 'changeTrust']);
  assert.deepEqual(kinds({ usdc: 50n * UNIT, share: 1n }), []);
  assert.deepEqual(kinds({ usdc: 20n * UNIT, share: 1n }), ['pathPaymentStrictReceive']);
  const buy = Operation.fromXDRObject(walletOps(me, usdc, share, { usdc: 20n * UNIT, share: 1n }, 50n * UNIT)[0]) as any;
  assert.equal(buy.destAmount, '30.0000000');
  assert.equal(buy.sendMax, '60.0000000');
});
