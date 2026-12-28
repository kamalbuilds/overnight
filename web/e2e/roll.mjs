// Buy back 4 of 10 shares and roll the other 6 to a second lender at another rate, in one transaction, on testnet.
//   node web/e2e/roll.mjs            with new accounts
//   node web/e2e/roll.mjs record     the same, and writes the hashes to deployments/roll.json
//   node web/e2e/roll.mjs deploy     deploys the desk first (needs `stellar contract build`)
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { Address, Keypair, Operation } from '@stellar/stellar-sdk';
import { createServer } from 'vite';

const root = new URL('../..', import.meta.url);
const RECORD = new URL('deployments/roll.json', root);
const mode = process.argv[2] ?? 'play';
const vite = await createServer({
  root: new URL('web', root).pathname, configFile: false, server: { middlewareMode: true, fs: { allow: [root.pathname] } },
  appType: 'custom', logLevel: 'error',
});
const load = (p) => vite.ssrLoadModule(p);
const chain = await load('/src/lib/chain.ts');
const { USDC, DEPLOYMENT, EXPLORER } = await load('/src/config.ts');
const steps = [];
const say = (step, sent) => {
  steps.push({ step, hash: sent.hash, expect: 'success' });
  console.log('  ' + step.padEnd(62), sent.hash);
  return sent;
};
const account = async (name, cash) => {
  const s = chain.keypairSigner(Keypair.random().secret(), name);
  await chain.friendbot(s.address);
  if (!cash) return s;
  await chain.trust(s, USDC.code, USDC.issuer);
  await chain.buyWithXlm(s, USDC.code, USDC.issuer, cash);
  return s;
};

async function deploy() {
  const deployer = await account('deployer');
  const wasm = new Uint8Array(readFileSync(new URL('target/wasm32v1-none/release/desk_roll.wasm', root)));
  const wasmHash = (await chain.pushSigned(deployer, Operation.uploadContractWasm({ wasm }), true)).value;
  const sent = say('deploy the desk that rolls part of a repo', await chain.pushSigned(deployer, Operation.createCustomContract({
    address: new Address(deployer.address), wasmHash, constructorArgs: [chain.addr(USDC.sac)],
  }), true));
  writeFileSync(RECORD, JSON.stringify({
    network: 'Test SDF Network ; September 2015', deployed_at: new Date().toISOString(),
    desk: { id: String(sent.value), wasm_hash: Buffer.from(wasmHash).toString('hex') }, steps,
  }, null, 2) + '\n');
  console.log('Desk', String(sent.value));
}

async function play(record) {
  const [desk, roll, { UNIT, fmt, cashFor }] = await Promise.all(['/src/lib/desk.ts', '/src/lib/roll.ts', '/src/lib/format.ts'].map(load));
  const at = roll.rollDesk();
  const token = DEPLOYMENT.spikoToken;
  const [seller, lenderA, lenderB] = await Promise.all([account('seller', '1'), account('lender A', '11'), account('lender B', '7')]);
  await Promise.all([seller, lenderA, lenderB].map((s) => desk.claim(s)));
  const one = 10n ** BigInt((await desk.getAsset(token)).decimals);
  const usdc = (s) => chain.balance(USDC.sac, s.address);
  const all = async () => Promise.all([seller, lenderA, lenderB].map((s) => chain.balance(token, s.address)));
  const before = await all();
  const offer = (units, rate_bps, term_secs) => ({
    asset: token, price: (UNIT * UNIT) / one, rate_bps, term_secs, grace_secs: 3600, bond_bps: 200, min_units: units, units, life_secs: 3600,
  });
  const first = say('lender A posts an offer: 10 shares, 5% a year', await desk.postSignedOffer(lenderA, offer(10n * one, 500, 3600), 3600, undefined, at));
  const sold = say('seller sells 10 shares for 10 USDC', await desk.sell(seller, first.value, 10n * one, seller.address, undefined, at));
  const next = say('lender B posts an offer: 6 shares, 4% a year, longer term', await desk.postSignedOffer(lenderB, offer(6n * one, 400, 7200), 3600, undefined, at));

  const q = await roll.quoteRoll(sold.value, next.value, 4n * one);
  const args = [chain.u64(sold.value), chain.u64(next.value), chain.i128(q.back), chain.i128(q.max)];
  const pay = { contract: USDC.sac, fn: 'transfer', args: [chain.addr(seller.address), chain.addr(at), chain.i128(q.max)] };
  const alone = chain.invoke(seller, at, 'roll_part', args, undefined, [chain.sourceAuth({ contract: at, fn: 'roll_part', args, calls: [pay] })]);
  await assert.rejects(alone, 'the seller alone cannot move shares out of a lender');
  assert.deepEqual(await desk.getRepo(sold.value, at), q.repo);
  console.log('  refused: the same call without the signature of lender A');

  const cash = await usdc(seller);
  const rolled = say('seller buys 4 back and rolls 6 to lender B, one transaction', await roll.rollPart(seller, lenderA, sold.value, next.value, 4n * one));
  const event = (await chain.eventsOf(rolled.hash)).find((e) => e.contract === at && e.topics[0] === 'part_rolled').data;
  const [s, a, b] = await all();
  // 4 came back, 6 moved on, 10 were sold
  assert.deepEqual([s, a, b], [before[0] - 6n * one, before[1], before[2] + 6n * one]);
  assert.equal(event.units_back + event.units_rolled, 10n * one);
  assert.equal(event.new_cash, cashFor(6n * one, (UNIT * UNIT) / one));
  assert.equal((await usdc(seller)) - cash, event.new_cash - event.owed);
  assert.equal(await desk.getCredit(lenderA.address, at), event.owed + q.repo.bond);
  assert.equal(desk.STATUS[(await desk.getRepo(sold.value, at)).status], 'Rolled');
  const net = event.owed - event.new_cash;
  console.log(`  owed to lender A ${fmt(event.owed)}, paid by lender B ${fmt(event.new_cash)}, net from the seller ${fmt(net)} USDC`);

  const open = await desk.getRepo(rolled.value, at);
  assert.deepEqual([open.units, open.rate_bps, open.lender], [6n * one, 400, lenderB.address]);
  // the seller still holds the 6 USDC of the first sale that it did not spend
  say('seller pays for the 6 and asks for them', await desk.requestReturn(seller, open.id, desk.maxPay(await desk.getOwed(open.id, at), open), undefined, at));
  say('lender B delivers the 6 shares', await desk.deliver(lenderB, open.id, undefined, at));
  assert.deepEqual(await all(), before);
  say('lender A collects price, interest and bond', await desk.withdraw(lenderA, undefined, at));
  say('lender B collects price, interest and bond', await desk.withdraw(lenderB, undefined, at));
  assert.equal((await chain.balance(token, at)) ?? 0n, 0n);
  assert.equal(await desk.isAllowlisted(at), false);
  console.log(`Every share is back. Desk ${EXPLORER}/contract/${at}`);
  if (!record) return;
  const dep = JSON.parse(readFileSync(RECORD));
  writeFileSync(RECORD, JSON.stringify({
    ...dep, accounts: { seller: seller.address, lenderA: lenderA.address, lenderB: lenderB.address },
    roll: {
      repo: String(sold.value), new_repo: String(open.id), hash: rolled.hash, units_back: String(event.units_back),
      units_rolled: String(event.units_rolled), owed: String(event.owed), new_cash: String(event.new_cash),
    },
    steps: [...dep.steps.slice(0, 1), ...steps],
  }, null, 2) + '\n');
}

try {
  await { deploy, play: () => play(false), record: () => play(true) }[mode]();
} catch (e) {
  console.error('FAIL', e.hash ?? '', e);
  process.exitCode = 1;
} finally {
  await vite.close();
}
