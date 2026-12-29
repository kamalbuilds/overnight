// Submits a deposit of a permissioned share into a contract the issuer has not approved.
// The transaction is recorded on testnet as failed. Needs `npm ci` in web/ first.
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
const require = createRequire(new URL('../web/package.json', import.meta.url));
const { Address, Asset, BASE_FEE, Contract, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc } =
  require('@stellar/stellar-sdk');

const server = new rpc.Server('https://soroban-testnet.stellar.org');
const passphrase = Networks.TESTNET;
const pool = JSON.parse(readFileSync(new URL('../deployments/testnet.json', import.meta.url))).desk.id;
const issuer = Keypair.random();
const holder = Keypair.random();
const share = new Asset('SHARE', issuer.publicKey());
const sac = new Contract(share.contractId(passphrase));
const addr = (a) => new Address(a).toScVal();

async function build(source, ops) {
  const b = new TransactionBuilder(await server.getAccount(source.publicKey()), { fee: String(BASE_FEE * 100), networkPassphrase: passphrase });
  for (const op of ops) b.addOperation(op);
  return b.setTimeout(120).build();
}
async function submit(tx, signers) {
  tx.sign(...signers);
  const sent = await server.sendTransaction(tx);
  if (sent.status !== 'PENDING') throw new Error(`not accepted: ${sent.status}`);
  const done = await server.pollTransaction(sent.hash, { attempts: 40 });
  return { hash: sent.hash, status: done.status };
}
async function must(tx, signers) {
  const r = await submit(tx, signers);
  if (r.status !== 'SUCCESS') throw new Error(`${r.hash} ${r.status}`);
  return r.hash;
}
const call = async (source, op) => server.prepareTransaction(await build(source, [op]));
const approve = (yes) => sac.call('set_authorized', addr(pool), nativeToScVal(yes));
const deposit = () => sac.call('transfer', addr(holder.publicKey()), addr(pool), nativeToScVal(10_000_000n, { type: 'i128' }));

for (const k of [issuer, holder]) await server.requestAirdrop(k.publicKey());
await must(await build(issuer, [Operation.setOptions({ setFlags: 2 })]), [issuer]);
await must(await build(issuer, [Operation.setOptions({ setFlags: 1 })]), [issuer]);
await must(await build(holder, [
  Operation.changeTrust({ asset: share }),
  Operation.setTrustLineFlags({ source: issuer.publicKey(), trustor: holder.publicKey(), asset: share, flags: { authorized: true } }),
  Operation.payment({ source: issuer.publicKey(), destination: holder.publicKey(), asset: share, amount: '100' }),
]), [holder, issuer]);
await must(await call(issuer, Operation.createStellarAssetContract({ asset: share })), [issuer]);

// A refused call cannot be simulated into a footprint, so approve once, prepare, then withdraw approval.
const approved = await must(await call(issuer, approve(true)), [issuer]);
const control = await must(await call(holder, deposit()), [holder]);
const prepared = await call(holder, deposit());
const revoked = await must(await call(issuer, approve(false)), [issuer]);
const refused = await submit(prepared, [holder]);
if (refused.status !== 'FAILED') throw new Error(`the unapproved deposit did not fail: ${refused.status}`);
const why = await server.simulateTransaction(await build(holder, [deposit()]));
if (!/#11/.test(why.error ?? '')) throw new Error(`unexpected refusal: ${why.error}`);
console.log(JSON.stringify({ share: sac.contractId(), contract: pool, approved, deposit_while_approved: control, approval_withdrawn: revoked, deposit_refused: refused.hash, error: 'Error(Contract, #11): balance is deauthorized' }, null, 2));
