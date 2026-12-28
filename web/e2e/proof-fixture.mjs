// Writes one real transfer proof and its public inputs for contracts/proof_keys.
// Run from the repo root: node web/e2e/proof-fixture.mjs
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({ root: fileURLToPath(new URL('..', import.meta.url)), server: { middlewareMode: true }, appType: 'custom', logLevel: 'error' });
try {
  const [c, p] = await Promise.all(['/src/lib/sealed/crypto.ts', '/src/lib/sealed/prove.ts'].map((m) => vite.ssrLoadModule(m)));
  await c.ready();
  const token = c.randomField();
  const [from, to, a, b] = [1, 2, 3, 4].map(() => c.keysFor(c.randomField(), token));
  const spend = { v: 1_000n, r: c.randomField() };
  const { payload, rE } = c.transferValues(from, spend, to.pvk, 400n, { from: a.y, to: b.y }, c.randomField());
  const auditors = { from: c.encodePoint(a.y), to: c.encodePoint(b.y) };
  const proof = await p.proveTransfer({ from, spend, toPvk: c.encodePoint(to.pvk), amount: 400n, rE, tokenField: token, auditors, payload });
  const field = Buffer.from(token.toString(16).padStart(64, '0'), 'hex');
  // The order the confidential token builds before it calls the verifier.
  const inputs = Buffer.concat([
    c.encodePoint(c.commit(spend.v, spend.r)), c.encodePoint(from.y), c.encodePoint(to.pvk), field, auditors.to, auditors.from,
    ...['c_spend_new', 'c_transfer', 'r_e_point', 'v_tilde', 'b_tilde', 'sigma', 'v_tilde_aud_r', 'r_tilde_aud_r', 'v_tilde_aud_s', 'b_tilde_aud_s', 'r_tilde_aud_s'].map((k) => payload[k]),
  ]);
  const dir = new URL('../../contracts/proof_keys/fixtures/', import.meta.url);
  mkdirSync(dir, { recursive: true });
  writeFileSync(new URL('transfer.proof.bin', dir), proof);
  writeFileSync(new URL('transfer.inputs.bin', dir), inputs);
  console.log('proof', proof.length, 'inputs', inputs.length);
} finally {
  await vite.close();
}
