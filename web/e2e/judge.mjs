// One finished repo and one failed lender on testnet, from new accounts, against the deployed desk.
// Every step is read back from the chain. Run it through bench/judge.sh.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@stellar/stellar-sdk';
import { createServer } from 'vite';

const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
const [chain, desk, { USDC, DEPLOYMENT, EXPLORER }, { UNIT, fmt }] = await Promise.all(
  ['/src/lib/chain.ts', '/src/lib/desk.ts', '/src/config.ts', '/src/lib/format.ts'].map((m) => vite.ssrLoadModule(m)),
);

const started = Date.now();
const say = (label, sent) => {
  console.log(`  ${label.padEnd(46)} ${sent.hash}`);
  return sent;
};
const usdc = (who) => chain.balance(USDC.sac, who);
async function account(name, cash) {
  const s = chain.keypairSigner(Keypair.random().secret(), name);
  await chain.friendbot(s.address);
  await chain.trust(s, USDC.code, USDC.issuer);
  await chain.buyWithXlm(s, USDC.code, USDC.issuer, cash);
  return s;
}
const terms = (share, bond_bps) => {
  const units = 10n * 10n ** BigInt(share.decimals);
  return {
    asset: share.sac, price: (UNIT * UNIT) / 10n ** BigInt(share.decimals), rate_bps: 500, term_secs: 3600, grace_secs: 3600,
    bond_bps, min_units: units, units, life_secs: 3600,
  };
};

/** Spiko's token: the lender signs the shares back. */
async function finished() {
  const [seller, lender] = await Promise.all([account('seller', '2'), account('lender', '12')]);
  await Promise.all([seller, lender].map((s) => desk.claim(s)));
  const share = await desk.getAsset(DEPLOYMENT.spikoToken);
  const t = terms(share, 200);
  const held = () => chain.balance(share.sac, seller.address);
  const before = await held();
  const offer = say('lender posts an offer', await desk.postSignedOffer(lender, t, 3600));
  const sold = say('seller sells 10 shares for 10 USDC', await desk.sell(seller, offer.value, t.units, seller.address));
  assert.equal(await held(), before - t.units);
  const repo = await desk.getRepo(sold.value);
  const asked = say('seller pays and asks for the shares', await desk.requestReturn(seller, repo.id, desk.maxPay(await desk.getOwed(repo.id), repo)));
  const delivered = say('lender delivers the shares', await desk.deliver(lender, repo.id));
  assert.equal(await held(), before);
  assert.equal(desk.STATUS[(await desk.getRepo(repo.id)).status], 'Repurchased');
  say('lender collects price, interest and bond', await desk.withdraw(lender));
  assert.equal(await chain.balance(share.sac, DEPLOYMENT.desk) ?? 0n, 0n);
  assert.equal(await desk.isAllowlisted(seller.address), true);
  assert.equal(await desk.isAllowlisted(DEPLOYMENT.desk), false);
  return { repo: repo.id, sell: sold.hash, 'request return': asked.hash, deliver: delivered.hash };
}

/** A share with an issuer freeze: the lender is frozen, so the seller takes the bond. */
async function failed() {
  const share = await desk.getShare();
  const [seller, lender] = await Promise.all([account('seller 2', '12'), account('lender 2', '12')]);
  for (const s of [seller, lender]) {
    await chain.trust(s, share.code, share.issuer);
    await desk.testFund(s, 'onboard');
  }
  const t = terms(share, 500);
  const offer = await desk.postOffer(lender, t);
  const sold = await desk.sell(seller, offer.value, t.units, seller.address);
  await desk.testFund(lender, 'freeze');
  const repo = await desk.getRepo(sold.value);
  const before = await usdc(seller.address);
  const claim = await desk.repurchase(seller, repo.id, desk.maxPay(await desk.getOwed(repo.id), repo));
  assert.equal(desk.STATUS[(await desk.getRepo(repo.id)).status], 'FailedDelivery');
  assert.equal((await usdc(seller.address)) - before, repo.bond);
  return { repo: repo.id, 'bond claim': claim.hash, kept: repo.cash, bond: repo.bond };
}

try {
  console.log('Playing two repos from new testnet accounts. Transactions as they land:');
  const [good, bad] = await Promise.all([finished(), failed()]);
  const line = (k, v) => console.log(`  ${k.padEnd(16)} ${v}`);
  console.log('\nContracts');
  line('desk', `${EXPLORER}/contract/${DEPLOYMENT.desk}`);
  line('Spiko token', `${EXPLORER}/contract/${DEPLOYMENT.spikoToken}`);
  console.log(`\nRepo ${good.repo}, finished: the same 10 shares are back with the seller`);
  for (const k of ['sell', 'request return', 'deliver']) line(k, `${EXPLORER}/tx/${good[k]}`);
  console.log(`\nRepo ${bad.repo}, lender failed: the seller kept ${fmt(bad.kept)} USDC and took the ${fmt(bad.bond)} USDC bond`);
  line('bond claim', `${EXPLORER}/tx/${bad['bond claim']}`);
  console.log('\nThe issuer\'s allowlist has the seller and not the desk. The desk holds 0 shares.');
  console.log(`Finished in ${Math.round((Date.now() - started) / 1000)} s`);
} catch (e) {
  console.error('FAIL', e.hash ?? '', e);
  process.exitCode = 1;
} finally {
  await vite.close();
}
