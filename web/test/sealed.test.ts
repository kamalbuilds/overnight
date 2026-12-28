import { before, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EMPTY, H, Q, R, addressField, auditTransfer, commit, decodePoint, ecdh, encodePoint, fold, fromBytes, keysFor, makeNote,
  openNote, opens, publicKey, randomField, ready, repoSecret, sponge, toBytes, transferValues, withdrawValues,
} from '../src/lib/sealed/crypto.ts';
import { proveRegister, proveTransfer, proveWithdraw, verificationKey } from '../src/lib/sealed/prove.ts';

before(ready);

const TOKEN = 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4';
const REPO = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

// Expected values: packages/confidential/circuits/lib/testdata at the pinned OpenZeppelin commit.
test('OpenZeppelin vectors', () => {
  assert.equal(addressField('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF'),
    0x1d3b0901201ea22ad61ed4600b49dee57bb73369bf07bdeab17cbf0e54debd4fn);
  assert.equal(addressField(TOKEN), 0x1997b0390a25f684e91575771f4c3ca72ac8f20f45a462838ea918bbe8c4e19cn);
  assert.equal(sponge(2n, 0xdeadn, 0xbeefn)[0], 0x208fbdb70d2faacf04f987b54f12aeeaeb432acc29d650c86ce0f6275b958eb8n);
  assert.deepEqual(sponge(11n, 0x12345n, 1n).slice(0, 3), [
    0x2787d1e01bbca7828e13e9b2b3fa11cfcfe9c3d2b121b9e17543146822fe1febn,
    0x27f3739a132c6353cd5af3edac0ac75faf7fc606acb61367774e4f764ec17b77n,
    0x1c4e67103733b87be6672e0af91fc5416b6d582bf99d5a0f78ea6aaf5fab20b0n,
  ]);
  assert.equal(ecdh(0xfeedfacen, H), 0x105fa0a0e003bf2072dff4e53da5a288bee77e894392ada1ac6ae99bb2b8568bn);
  const c = commit(0x3e8n, 0x2an).toAffine();
  assert.equal(c.x, 0x195a5d8ecd032fe1696054b28f0852b5f03a613681991ace823245ab2f97ed05n);
  assert.equal(c.y, 0x0e67489ecfee0e581dce7db22a383c635886cfb616c3b3bb033bff0c46e9789en);
});

const field = () => addressField(TOKEN);

test('both parties derive the same repo key, a stranger does not', () => {
  const [seller, lender, other] = [1, 2, 3].map(() => keysFor(randomField(), field()));
  assert.equal(repoSecret(seller.vk, lender.pvk, REPO), repoSecret(lender.vk, seller.pvk, REPO));
  assert.notEqual(repoSecret(other.vk, seller.pvk, REPO), repoSecret(lender.vk, seller.pvk, REPO));
});

test('a note opens only for its recipient, and a changed amount is caught', () => {
  const [from, to] = [1, 2].map(() => keysFor(randomField(), field()));
  const note = makeNote(from.vk, to.pvk, 990_000_000n, randomField());
  assert.deepEqual(openNote(to.vk, note), note.opening);
  assert.throws(() => openNote(from.vk, note));
  const lie = { ...note, v_tilde: toBytes((fromBytes(note.v_tilde) + 1n) % R) };
  assert.throws(() => openNote(to.vk, lie));
});

test('blindings add up modulo the group order', () => {
  const a = { v: 5n, r: Q - 1n };
  const b = { v: 7n, r: 3n };
  assert(opens(fold(a, b), encodePoint(commit(a.v, a.r).add(commit(b.v, b.r)))));
  assert(opens(EMPTY, new Uint8Array(64)));
});

test('the commitment agreed in advance is the one the payment carries, whatever the balance', () => {
  const [from, to, auditor] = [1, 2, 3].map(() => keysFor(randomField(), field()));
  const sigma = randomField();
  const agreed = makeNote(from.vk, to.pvk, 300n, sigma);
  const auditors = { from: auditor.y, to: auditor.y };
  for (const v of [300n, 5_000n]) {
    const paid = transferValues(from, { v, r: randomField() }, to.pvk, 300n, auditors, sigma);
    assert.deepEqual(paid.payload.c_transfer, agreed.commitment);
  }
  const short = transferValues(from, { v: 5_000n, r: 1n }, to.pvk, 299n, auditors, sigma);
  assert.notDeepEqual(short.payload.c_transfer, agreed.commitment);
  assert.throws(() => transferValues(from, { v: 299n, r: 1n }, to.pvk, 300n, auditors, sigma));
});

test('an auditor reads the amount from either side', () => {
  const [from, to, a, b] = [1, 2, 3, 4].map(() => keysFor(randomField(), field()));
  const { payload } = transferValues(from, { v: 900n, r: 5n }, to.pvk, 321n, { from: a.y, to: b.y }, randomField());
  assert.equal(auditTransfer(a.sk, 'from', payload), 321n);
  assert.equal(auditTransfer(b.sk, 'to', payload), 321n);
  assert.notEqual(auditTransfer(b.sk, 'from', payload), 321n);
});

test('circuits in this build are the ones whose keys are pinned', async () => {
  for (const name of ['register', 'transfer', 'withdraw'] as const) {
    const pinned = readFileSync(new URL(`../../contracts/proof_keys/keys/${name}.vk.bin`, import.meta.url));
    const built = await verificationKey(name);
    assert(pinned.equals(built), name);
  }
});

test('proofs have the size the verifier takes, and a false witness makes none', async () => {
  const [from, to, auditor] = [1, 2, 3].map(() => keysFor(randomField(), field()));
  const spend = { v: 1_000n, r: Q - 2n };
  const t = transferValues(from, spend, to.pvk, 400n, { from: auditor.y, to: auditor.y }, randomField());
  const common = { from, spend, toPvk: encodePoint(to.pvk), rE: t.rE, tokenField: field(),
    auditors: { from: encodePoint(auditor.y), to: encodePoint(auditor.y) }, payload: t.payload };
  const started = Date.now();
  assert.equal((await proveTransfer({ ...common, amount: 400n })).length, 14_592);
  console.log(`transfer proof in ${Date.now() - started} ms`);
  await assert.rejects(proveTransfer({ ...common, amount: 401n }));
  assert.equal((await proveRegister(from, field(), 7n)).length, 14_592);
  const w = withdrawValues(from, spend, 100n, auditor.y, randomField());
  assert.equal((await proveWithdraw({ from, spend, amount: 100n, rE: w.rE, tokenField: field(), auditor: encodePoint(auditor.y), payload: w.payload })).length, 14_592);
});
