// Sealed repo on testnet, through the app's own client code (web/src/lib). Needs `npm ci` in web/.
//
//   node web/e2e/sealed.mjs deploy    deploy the cash wrapper, proof keys and auditor registry, write deployments/sealed.json
//   node web/e2e/sealed.mjs           one full repo with new accounts, against that deployment
//   node web/e2e/sealed.mjs record    the same, and leave two repos open for `finish`; writes the hashes to the record
//   node web/e2e/sealed.mjs finish    about two hours later: close the default and claim the failed delivery
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as sdk from '@stellar/stellar-sdk';
import { createServer } from 'vite';

const root = new URL('../..', import.meta.url);
const at = (p) => new URL(p, root);
const mode = process.argv[2] ?? 'play';
const RECORD = at('deployments/sealed.json');
const KEYS = at('.stellar/sealed.json');

const vite = await createServer({
  root: at('web').pathname, configFile: false, server: { middlewareMode: true, fs: { allow: [root.pathname] } },
  appType: 'custom', logLevel: 'error',
});
const load = (p) => vite.ssrLoadModule(p);
const [chain, crypto, sealed, { USDC, DEPLOYMENT }] = await Promise.all([
  load('/src/lib/chain.ts'), load('/src/lib/sealed/crypto.ts'), load('/src/lib/sealed/repo.ts'), load('/src/config.ts'),
]);
const { Address, Keypair, Operation, nativeToScVal } = sdk;
const UNIT = 10_000_000n;
const usdc = (v) => (Number(v) / 1e7).toFixed(4);
const steps = [];
const say = (step, sent, expect = 'success') => {
  steps.push({ step, hash: sent.hash, expect });
  console.log('  ' + step.padEnd(58), sent.hash);
  return sent;
};
const u64 = (v) => nativeToScVal(BigInt(v), { type: 'u64' });
const cost = async (hash) => {
  const tx = await chain.server.getTransaction(hash);
  const env = tx.envelopeXdr.toXdr();
  const res = JSON.parse(JSON.stringify(tx.envelopeXdr, (k, v) => (typeof v === 'bigint' ? String(v) : v)));
  const found = [];
  (function walk(o) { if (o && typeof o === 'object') { if ('instructions' in o) found.push(o); Object.values(o).forEach(walk); } })(res);
  return { hash, instructions: Number(found[0]?.instructions ?? 0), tx_bytes: env.length };
};

async function deploy() {
  const who = chain.keypairSigner(Keypair.random().secret(), 'deployer');
  await chain.friendbot(who.address);
  const wasm = (n) => new Uint8Array(readFileSync(at(`target/wasm32v1-none/release/${n}.wasm`)));
  const hex = (b) => Buffer.from(b).toString('hex');
  const upload = async (n) => {
    const sent = say('upload ' + n, await chain.pushSigned(who, Operation.uploadContractWasm({ wasm: wasm(n) }), true));
    return hex(sent.value);
  };
  const create = async (n, args) => {
    const wasm_hash = await upload(n);
    const op = Operation.createCustomContract({
      address: new Address(who.address), wasmHash: Buffer.from(wasm_hash, 'hex'), constructorArgs: args,
    });
    const sent = say('create ' + n, await chain.pushSigned(who, op, true));
    return { id: String(sent.value), wasm_hash };
  };
  const names = ['register', 'withdraw', 'transfer', 'spender_transfer', 'set_spender'];
  const keys = names.map((n) => nativeToScVal(new Uint8Array(readFileSync(at(`contracts/proof_keys/keys/${n}.vk.bin`)))));
  const proof_keys = await create('proof_keys', [sdk.xdr.ScVal.scvVec(keys)]);
  const auditor_keys = await create('auditor_keys', []);
  const sealed_cash = await create('sealed_cash', [USDC.sac, proof_keys.id, auditor_keys.id].map((a) => new Address(a).toScVal()));
  const sealed_repo = { wasm_hash: await upload('sealed_repo') };
  writeFileSync(RECORD, JSON.stringify({
    network: 'Test SDF Network ; September 2015', deployed_at: new Date().toISOString(), underlying: USDC.sac,
    sealed_cash, proof_keys, auditor_keys, sealed_repo,
    source: { repo: 'https://github.com/OpenZeppelin/stellar-contracts', commit: 'bb10b0a51dd331e6cacb6adf7bf87b706e413a12' },
    steps,
  }, null, 2) + '\n');
}

const read = () => JSON.parse(readFileSync(RECORD));
async function play(record) {
  await crypto.ready();
  const dep = read();
  const token = DEPLOYMENT.spikoToken;
  const shares = (who) => chain.view(token, 'balance', [chain.addr(who)]);
  const [seller, lender] = ['seller', 'lender'].map((n) => ({ secret: Keypair.random().secret(), n }))
    .map(({ secret, n }) => ({ secret, signer: chain.keypairSigner(secret, n) }));

  console.log('New accounts. Seller and lender join Spiko\'s allowlist, each with 1,000 test shares, and buy test USDC');
  for (const { signer } of [seller, lender]) {
    await chain.friendbot(signer.address);
    await chain.trust(signer, USDC.code, USDC.issuer);
    say(signer.name + ' joins the allowlist', await chain.invoke(signer, DEPLOYMENT.spikoFaucet, 'claim', [chain.addr(signer.address)]));
  }
  await chain.buyWithXlm(seller.signer, USDC.code, USDC.issuer, '20');
  await chain.buyWithXlm(lender.signer, USDC.code, USDC.issuer, '61');

  // The auditor is this run's own: nobody else holds its key.
  const auditor = crypto.randomField();
  const auditorKey = crypto.encodePoint(crypto.publicKey(auditor));
  const added = say('auditor publishes its key', await chain.invoke(seller.signer, dep.auditor_keys.id, 'add_key', [nativeToScVal(auditorKey)]));
  const s = { cash: dep.sealed_cash.id, repoWasm: dep.sealed_repo.wasm_hash, auditorId: Number(added.value), auditorKey };

  for (const [p, amount] of [[seller, 20n], [lender, 60n]]) {
    const { party, sent } = await sealed.joinCash(s, p.signer);
    p.party = party;
    say(p.signer.name + ' registers on the sealed cash token', sent);
    say(`${p.signer.name} moves ${amount} USDC into it (public)`, await sealed.sealCash(s, party, amount * UNIT));
  }

  const units = 1_000_000n; // 10 shares at 5 decimals
  const [price, buyBack, bond] = [98_000_000n, 98_100_000n, 5_000_000n];
  const opened = async (label) => {
    const deal = {
      seller: seller.signer.address, lender: lender.signer.address, shares: token, units,
      open_by: BigInt(Math.floor(Date.now() / 1000) + 3600), term_secs: 3600n, grace_secs: 3600n, delivery_secs: 3600n, price, bond, buyBack,
    };
    const id = await sealed.proposeSealed(s, lender.party, deal, (step, sent) => say(`${label}: lender ${{ create: 'creates the repo', register: 'gives it an account', fund: 'locks the bond' }[step]}`, sent));
    const later = await sealed.sellerTerms(s, seller.party, id, buyBack);
    const offer = await sealed.preparePrice(s, lender.party, seller.signer.address, price);
    await sealed.sellerReads(s, seller.party, id, deal, offer.data, later);
    await sealed.lenderReads(s, lender.party, id, deal, later);
    await assert.rejects(sealed.sellerReads(s, seller.party, id, { ...deal, units: units - 1n }, offer.data, later), /Do not sign/);
    const before = [await shares(seller.signer.address), await shares(lender.signer.address)];
    const sent = say(label + ': both sign, shares and price change hands', await sealed.openSealed(s, seller.party, lender.party, id, deal, offer, later));
    assert.equal(await shares(seller.signer.address), before[0] - units);
    assert.equal(await shares(lender.signer.address), before[1] + units);
    assert.equal(await shares(id), 0n);
    // Anyone can pay an account. The merge must count what it did not expect.
    const dust = [lender.signer.address, seller.signer.address].map(chain.addr);
    say(label + ': someone sends the seller 0.0000001 USDC', await chain.invoke(lender.signer, s.cash, 'deposit', [...dust, chain.i128(1n)]));
    const had = seller.party.spend.v;
    await sealed.mergeIn(s, seller.party);
    assert.equal(seller.party.spend.v, had + price + 1n);
    return { id, sent };
  };
  const status = async (id) => sealed.SEALED_STATUS[(await sealed.getSealed(id)).status];

  console.log('One repo: 10 shares');
  const one = await opened('repo');
  await assert.rejects(sealed.underpay(s, seller.party, one.id, buyBack - 1n), /not the amount agreed at opening/);
  console.log('  a buy back one unit short is refused'.padEnd(60), 'Error(Contract, #415)');
  const asked = say('repo: seller pays the agreed price and asks for the shares', await sealed.requestSealedReturn(s, seller.party, one.id));
  const held = await shares(seller.signer.address);
  const delivered = say('repo: lender delivers the shares', await sealed.deliverSealed(lender.signer, one.id));
  assert.equal(await shares(seller.signer.address), held + units);
  assert.equal(await status(one.id), 'Repurchased');
  const { sent: collected, received } = await sealed.collectSealed(s, lender.party, one.id);
  say('repo: lender collects the payment and the bond', collected);
  assert.equal(received.v, buyBack + bond);
  await sealed.mergeIn(s, lender.party);
  const back = say('lender moves 5 USDC out (public)', await sealed.unsealCash(s, lender.party, 5n * UNIT));

  console.log('What the auditor key reads from the chain');
  const audit = [];
  for (const [what, hash, expected] of [['price', one.sent.hash, price], ['buy back', asked.hash, buyBack], ['collected', collected.hash, buyBack + bond]]) {
    const amount = await sealed.auditPayment(s, auditor, hash);
    assert.equal(amount, expected);
    audit.push({ what, hash, usdc: usdc(amount) });
    console.log(`  ${what.padEnd(12)} ${usdc(amount)} USDC`);
  }

  const costs = {};
  for (const [k, h] of Object.entries({ open: one.sent.hash, request_return: asked.hash, deliver: delivered.hash, collect: collected.hash, withdraw: back.hash })) costs[k] = await cost(h);
  console.log(costs);
  console.log('Repo contract', one.id);
  if (!record) return;

  console.log('Two more repos, for the deadlines');
  const [late, fails] = [await opened('default'), await opened('failed delivery')];
  say('failed delivery: seller pays and asks for the shares', await sealed.requestSealedReturn(s, seller.party, fails.id));
  const f = await sealed.getSealed(fails.id);
  const d = await sealed.getSealed(late.id);
  mkdirSync(at('.stellar'), { recursive: true });
  const keep = (p) => ({ secret: p.secret, sk: String(p.party.keys.sk), v: String(p.party.spend.v), r: String(p.party.spend.r), since: p.party.since });
  writeFileSync(KEYS, JSON.stringify({ seller: keep(seller), lender: keep(lender), auditorId: s.auditorId, auditorKey: Buffer.from(auditorKey).toString('hex'), auditor: String(auditor) }), { mode: 0o600 });
  chmodSync(KEYS, 0o600);
  writeFileSync(RECORD, JSON.stringify({
    ...dep, repo: one.id, auditor_id: s.auditorId, accounts: { seller: seller.signer.address, lender: lender.signer.address },
    steps: [...dep.steps, ...steps], audit, costs,
    pending: { default: { id: late.id, after: Number(d.grace_ends_at), closed: false }, claim: { id: fails.id, after: Number(f.deliver_by), closed: false } },
  }, null, 2) + '\n');
  console.log('after', new Date(Math.max(Number(d.grace_ends_at), Number(f.deliver_by)) * 1000 + 15_000).toISOString(), 'run: node web/e2e/sealed.mjs finish');
}

async function finish() {
  assert(existsSync(KEYS), 'run record first');
  await crypto.ready();
  const dep = read();
  const k = JSON.parse(readFileSync(KEYS));
  const s = { cash: dep.sealed_cash.id, repoWasm: dep.sealed_repo.wasm_hash, auditorId: k.auditorId, auditorKey: new Uint8Array(Buffer.from(k.auditorKey, 'hex')) };
  const party = (p, n) => ({
    signer: chain.keypairSigner(p.secret, n), keys: crypto.keysFor(BigInt(p.sk), crypto.addressField(s.cash)), spend: { v: BigInt(p.v), r: BigInt(p.r) }, since: p.since,
  });
  const [seller, lender] = [party(k.seller, 'seller'), party(k.lender, 'lender')];
  const { default: late, claim: fails } = dep.pending;
  say('default: anyone closes it, lender keeps the shares', await sealed.defaultSealed(seller.signer, late.id));
  const a = await sealed.collectSealed(s, lender, late.id);
  say('default: lender collects the bond', a.sent);
  say('failed delivery: seller claims', await sealed.claimSealed(seller.signer, fails.id));
  const b = await sealed.collectSealed(s, seller, fails.id);
  say('failed delivery: seller collects its payment and the bond', b.sent);
  assert.equal(a.received.v, 5_000_000n);
  assert.equal(b.received.v, 98_100_000n + 5_000_000n);
  late.closed = fails.closed = true;
  dep.steps.push(...steps);
  writeFileSync(RECORD, JSON.stringify(dep, null, 2) + '\n');
}

try {
  await { deploy, play: () => play(false), record: () => play(true), finish }[mode]();
} catch (e) {
  console.error('FAIL', e.hash ?? '', e);
  process.exitCode = 1;
} finally {
  await vite.close();
}
