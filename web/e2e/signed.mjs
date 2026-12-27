// Runs the app's own Signed-delivery calls (src/lib) on testnet against the deployed Spiko test token.
// Usage: node e2e/signed.mjs <stellar config dir holding the "deployer" key that administers the token's allowlist>
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { createServer } from 'vite';
import { Keypair } from '@stellar/stellar-sdk';

const config = process.argv[2];
assert(config, 'pass the stellar config dir');
const dep = JSON.parse(readFileSync(new URL('../../deployments/testnet.json', import.meta.url)));
const token = dep.spiko_token.id;

const vite = await createServer({ server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const chain = await vite.ssrLoadModule('/src/lib/chain.ts');
const desk = await vite.ssrLoadModule('/src/lib/desk.ts');
const { USDC } = await vite.ssrLoadModule('/src/config.ts');

const admin = (...args) =>
  execFileSync(
    'stellar',
    ['--config-dir', config, 'contract', 'invoke', '--network', 'testnet', '--source', 'deployer', '--send=yes', ...args],
    { timeout: 120_000, stdio: ['ignore', 'pipe', 'pipe'] },
  );
const deployer = dep.accounts.deployer;
const done = (label, r) => console.log(label.padEnd(34), r.hash);

try {
  const [seller, lender] = ['seller', 'lender'].map((n) => chain.keypairSigner(Keypair.random().secret(), n));
  for (const s of [seller, lender]) {
    await chain.friendbot(s.address);
    await chain.trust(s, USDC.code, USDC.issuer);
    await chain.buyWithXlm(s, USDC.code, USDC.issuer, '20');
    admin('--id', dep.spiko_permission_manager.id, '--', 'grant_role', '--caller', deployer, '--account', s.address, '--role', 'WLISTED');
  }
  admin('--id', token, '--', 'mint', '--account', seller.address, '--amount', '2000000', '--caller', deployer);

  const share = await desk.getAsset(token);
  assert.equal(share.decimals, 5);
  const ten = 10n * 10n ** 5n;
  const terms = {
    asset: token,
    price: 1_000_000_000n, // 1 USDC per 5-decimal share
    rate_bps: 500,
    term_secs: 3600,
    grace_secs: 3600,
    bond_bps: 200,
    min_units: ten,
    units: ten,
    life_secs: 3600,
  };
  const usdc = (who) => chain.balance(USDC.sac, who);
  const held = (who) => chain.balance(token, who);

  const offer = await desk.postSignedOffer(lender, terms, 3600);
  done('post_signed_offer', offer);
  const posted = await desk.getOffer(offer.value);
  assert.equal(posted.delivery, desk.SIGNED);
  assert.equal(posted.units_left, ten);

  const sold = await desk.sell(seller, offer.value, ten, seller.address);
  done('sell', sold);
  assert.equal(await held(lender.address), ten);
  assert.equal(await held(desk_id()), 0n);

  let repo = await desk.getRepo(sold.value);
  const req = await desk.requestReturn(seller, repo.id, desk.maxPay(await desk.getOwed(repo.id), repo));
  done('request_return', req);
  repo = await desk.getRepo(repo.id);
  assert.equal(repo.status, desk.RETURNING);
  assert.equal(repo.deliver_by, repo.matures_at + repo.delivery_secs);

  const before = await held(seller.address);
  done('deliver', await desk.deliver(lender, repo.id));
  assert.equal((await desk.getRepo(repo.id)).status, 1);
  assert.equal((await held(seller.address)) - before, ten);
  assert.equal(await desk.getCredit(lender.address), repo.owed + repo.bond);

  done('withdraw', await desk.withdraw(lender));
  const again = await desk.postSignedOffer(lender, terms, 3600);
  const funded = await usdc(lender.address);
  done('cancel_offer', await desk.cancelOffer(lender, again.value));
  assert((await usdc(lender.address)) > funded);
  console.log('PASS signed delivery through src/lib');
} finally {
  await vite.close();
}

function desk_id() {
  return dep.desk.id;
}
