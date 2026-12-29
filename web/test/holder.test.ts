import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readHolder, type Read } from '../src/lib/holder.ts';

const ids = { ustbl: 'USTBL', safo: 'SAFO', manager: 'MANAGER' };
const G = 'GAACGJNVDO7TQRIL4RNWEXEKRBWF352PAXHH5WKMQYWRSMPO6ZTFFJYB';
/** Answers as the mainnet contracts did for this address on 29 Dec 2026. */
const chain = (over: Record<string, unknown> = {}): Read => async (contract, fn) => {
  const key = `${contract}.${fn}`;
  const answers: Record<string, unknown> = {
    'USTBL.balance': 67_695_336_407n, 'SAFO.balance': 0n, 'USTBL.decimals': 5, 'SAFO.decimals': 5, 'MANAGER.has_role': 36598, ...over,
  };
  if (answers[key] instanceof Error) throw answers[key];
  return answers[key];
};

test('a holder reads with its token decimals, and role 0 counts as listed', async () => {
  assert.deepEqual(await readHolder(G, chain(), ids), { ustbl: '676,953.36407', safo: '0.00', listed: true });
  assert.equal((await readHolder(G, chain({ 'MANAGER.has_role': 0 }), ids)).listed, true);
  assert.equal((await readHolder(G, chain({ 'MANAGER.has_role': null }), ids)).listed, false);
});

test('a read that fails or says nothing is an error, never a zero or a no', async () => {
  for (const key of ['USTBL.balance', 'SAFO.balance', 'MANAGER.has_role'])
    await assert.rejects(readHolder(G, chain({ [key]: new Error('Request timed out') }), ids), /timed out/);
  await assert.rejects(readHolder(G, chain({ 'USTBL.balance': undefined }), ids), /no balance/);
  await assert.rejects(readHolder(G, chain({ 'MANAGER.has_role': undefined }), ids), /no allowlist answer/);
});

test('only a whole G or C address is sent anywhere', async () => {
  let reads = 0;
  const counted: Read = async () => ++reads;
  for (const bad of ['', 'G', G.slice(0, -1), `${G.slice(0, -1)}A`, 'SBXXX'])
    await assert.rejects(readHolder(bad, counted, ids), /starts with G or C/);
  assert.equal(reads, 0);
});
