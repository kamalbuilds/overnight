// A treasury account whose limited key can only post offers and deliver, on testnet with new accounts.
//   node web/e2e/treasury.mjs            one repo from offer to payment, and what the key is refused
//   node web/e2e/treasury.mjs record     the same, and writes the hashes to deployments/treasury.json
//   node web/e2e/treasury.mjs deploy     uploads the contract code first (needs `stellar contract build`)
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { Keypair, Operation } from '@stellar/stellar-sdk';
import { createServer } from 'vite';

const root = new URL('../..', import.meta.url);
const RECORD = new URL('deployments/treasury.json', root);
const mode = process.argv[2] ?? 'play';
const vite = await createServer({
  root: new URL('web', root).pathname, configFile: false, server: { middlewareMode: true, fs: { allow: [root.pathname] } },
  appType: 'custom', logLevel: 'error',
});
const load = (p) => vite.ssrLoadModule(p);
const chain = await load('/src/lib/chain.ts');
const steps = [];
const say = (step, sent) => {
  steps.push({ step, hash: sent.hash, expect: 'success' });
  console.log('  ' + step.padEnd(58), sent.hash);
  return sent;
};
const account = async (name) => {
  const s = chain.keypairSigner(Keypair.random().secret(), name);
  await chain.friendbot(s.address);
  return s;
};

async function deploy() {
  const wasm = new Uint8Array(readFileSync(new URL('target/wasm32v1-none/release/treasury.wasm', root)));
  const sent = say('upload treasury', await chain.pushSigned(await account('deployer'), Operation.uploadContractWasm({ wasm }), true));
  writeFileSync(RECORD, JSON.stringify({
    network: 'Test SDF Network ; September 2015', deployed_at: new Date().toISOString(),
    treasury: { wasm_hash: Buffer.from(sent.value).toString('hex') }, steps,
  }, null, 2) + '\n');
}

async function play(record) {
  const [desk, t, { USDC, DEPLOYMENT }, { UNIT, fmt }] = await Promise.all(
    ['/src/lib/desk.ts', '/src/lib/treasury.ts', '/src/config.ts', '/src/lib/format.ts'].map(load),
  );
  const token = DEPLOYMENT.spikoToken;
  const shares = (who) => chain.view(token, 'balance', [chain.addr(who)]);
  const usdc = (who) => chain.balance(USDC.sac, who);
  const [owner, key, seller] = await Promise.all(['owner', 'limited key', 'seller'].map(account));

  console.log('The owner opens a treasury account, pays 30 USDC into it and allows one limited key');
  const id = String(say('owner deploys the treasury account', await t.openTreasury(owner)).value);
  for (const s of [owner, seller]) {
    await chain.trust(s, USDC.code, USDC.issuer);
    await chain.buyWithXlm(s, USDC.code, USDC.issuer, s === owner ? '30' : '1');
  }
  say('owner pays 30 USDC into it', await chain.invoke(owner, USDC.sac, 'transfer', [chain.addr(owner.address), chain.addr(id), chain.i128(30n * UNIT)]));
  say('treasury joins the issuer\'s allowlist, owner signs', await t.claimFor(id, owner));
  say('seller joins the issuer\'s allowlist', await desk.claim(seller));
  const asset = await desk.getAsset(token);
  const units = 10n * 10n ** BigInt(asset.decimals);
  const price = (UNIT * UNIT) / 10n ** BigInt(asset.decimals); // 1.00 USDC a share
  const until = BigInt(Math.floor(Date.now() / 1000) + 7 * 86_400);
  const limits = {
    asset: token, cash: 15n * UNIT, max_price: price, min_rate_bps: 400, max_bond_bps: 200,
    max_term_secs: 86_400n, min_delivery_secs: 3600n, until,
  };
  say('owner allows a key: 7 days, 15 USDC, this share, this price', await t.allowKey(owner, id, key.address, limits));

  console.log('The key runs a repo. The owner signs only to collect');
  const terms = {
    asset: token, price, rate_bps: 500, term_secs: 3600, grace_secs: 3600, bond_bps: 200, min_units: units, units, life_secs: 3600,
  };
  const refused = async (what, call, why) => {
    const before = [await usdc(id), await shares(id)];
    await assert.rejects(call, why, what);
    assert.deepEqual([await usdc(id), await shares(id)], before);
    console.log('  refused: ' + what);
  };
  await refused('an offer 1% above the owner\'s price', t.postFor(id, key, { ...terms, price: (price * 101n) / 100n }, 3600), /outside the limits/);
  await refused('an offer for 20 shares, more cash than allowed', t.postFor(id, key, { ...terms, units: 2n * units }, 3600), /more cash than the owner/);
  await refused('sending 1 USDC to the key', t.sendFrom(id, key, USDC.sac, key.address, UNIT), /may only post offers/);
  await refused('sending one share to the seller', t.sendFrom(id, key, token, seller.address, 100_000n), /may only post offers/);
  const offer = say('key posts an offer for 10 shares at 1.00 USDC', await t.postFor(id, key, terms, 3600)).value;
  assert.equal((await t.getLimits(id, key.address)).cash, 48_000_000n); // 15 less 10 and the 0.20 bond
  await refused('a second offer, now above what is left', t.postFor(id, key, terms, 3600), /more cash than the owner/);

  const held = await shares(id);
  const repo = say('seller sells 10 shares to the treasury for 10 USDC', await desk.sell(seller, BigInt(offer), units, seller.address)).value;
  assert.equal(await shares(id), held + units);
  const open = await desk.getRepo(BigInt(repo));
  say('seller pays and asks for the shares', await desk.requestReturn(seller, open.id, desk.maxPay(await desk.getOwed(open.id), open)));
  say('key delivers the shares', await t.deliverFor(id, key, open.id));
  assert.equal(await shares(id), held);
  assert.equal(desk.STATUS[(await desk.getRepo(open.id)).status], 'Repurchased');
  await refused('taking the payment out of the desk', t.withdrawFor(id, key), /may only post offers/);
  say('owner collects price, interest and bond', await t.withdrawFor(id, owner));
  const now = await usdc(id);
  assert(now > 30n * UNIT, 'the treasury earned interest');
  console.log(`The treasury started with 30 USDC and has ${fmt(now)}. The shares are back with the seller.`);
  say('owner revokes the key', await t.revokeKey(owner, id, key.address));
  await refused('any offer after that', t.postFor(id, key, terms, 3600), /does not know this key/);
  console.log('Treasury account', id);
  if (!record) return;
  const dep = JSON.parse(readFileSync(RECORD));
  writeFileSync(RECORD, JSON.stringify({
    ...dep, treasury: { ...dep.treasury, id }, accounts: { owner: owner.address, key: key.address, seller: seller.address },
    limits: { ...limits, cash: '15 USDC', max_price: '1.00 USDC a share', max_term_secs: 86_400, min_delivery_secs: 3600, until: Number(until) },
    steps: [...dep.steps.filter((s) => s.step === 'upload treasury'), ...steps],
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
