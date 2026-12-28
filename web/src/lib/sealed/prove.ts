// Builds the proofs. The proof is made on this machine: keys and amounts do not leave it.
import { UltraHonkBackend } from '@aztec/bb.js';
import { Noir, type CompiledCircuit, type InputMap } from '@noir-lang/noir_js';
import registerCircuit from './circuits/register.json' with { type: 'json' };
import transferCircuit from './circuits/transfer.json' with { type: 'json' };
import withdrawCircuit from './circuits/withdraw.json' with { type: 'json' };
import {
  type Keys,
  type Opening,
  type TransferPayload,
  type WithdrawPayload,
  commit,
  encodePoint,
  fromBytes,
} from './crypto.ts';

const CIRCUITS = { register: registerCircuit, transfer: transferCircuit, withdraw: withdrawCircuit };
type Name = keyof typeof CIRCUITS;

const hex = (v: bigint) => '0x' + v.toString(16);
const xy = (name: string, p: Uint8Array) => ({
  [name + '_x']: hex(fromBytes(p.subarray(0, 32))),
  [name + '_y']: hex(fromBytes(p.subarray(32))),
});
const limbs = (r: bigint) => ({ r_lo: hex(r & ((1n << 128n) - 1n)), r_hi: hex(r >> 128n) });
const fields = (o: Record<string, Uint8Array>) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, hex(fromBytes(v))]));

// Keccak transcript, not the zk flavour: the only one the on-chain verifier accepts.
const FLAVOUR = { keccak: true };

async function withBackend<T>(name: Name, use: (b: UltraHonkBackend) => Promise<T>): Promise<T> {
  const threads = Math.min(globalThis.navigator?.hardwareConcurrency ?? 4, 8);
  const backend = new UltraHonkBackend(CIRCUITS[name].bytecode, { threads });
  try {
    return await use(backend);
  } finally {
    await backend.destroy();
  }
}

async function prove(name: Name, inputs: InputMap): Promise<Uint8Array> {
  const { witness } = await new Noir(CIRCUITS[name] as unknown as CompiledCircuit).execute(inputs);
  return withBackend(name, async (b) => (await b.generateProof(witness, FLAVOUR)).proof);
}

/** The verification key this build's circuit implies, to compare with the one on chain. */
export const verificationKey = (name: Name) => withBackend(name, (b) => b.getVerificationKey(FLAVOUR));

export const proveRegister = (keys: Keys, tokenField: bigint, accountField: bigint) =>
  prove('register', {
    sk: hex(keys.sk),
    ...xy('y', encodePoint(keys.y)),
    ...xy('pvk', encodePoint(keys.pvk)),
    addr_f: hex(tokenField),
    _acct_f: hex(accountField),
  });

export function proveTransfer(a: {
  from: Keys;
  spend: Opening;
  toPvk: Uint8Array;
  amount: bigint;
  rE: bigint;
  tokenField: bigint;
  auditors: { from: Uint8Array; to: Uint8Array };
  payload: TransferPayload;
}): Promise<Uint8Array> {
  const { c_spend_new, c_transfer, r_e_point, ...rest } = a.payload;
  return prove('transfer', {
    sk: hex(a.from.sk),
    v: hex(a.spend.v),
    ...limbs(a.spend.r),
    v_transfer: hex(a.amount),
    r_e: hex(a.rE),
    ...xy('c_spend', encodePoint(commit(a.spend.v, a.spend.r))),
    ...xy('y', encodePoint(a.from.y)),
    ...xy('pvk_b', a.toPvk),
    addr_f: hex(a.tokenField),
    ...xy('k_aud_r', a.auditors.to),
    ...xy('k_aud_s', a.auditors.from),
    ...xy('c_spend_new', c_spend_new),
    ...xy('c_transfer', c_transfer),
    ...xy('r_e', r_e_point),
    ...fields(rest),
  });
}

export function proveWithdraw(a: {
  from: Keys;
  spend: Opening;
  amount: bigint;
  rE: bigint;
  tokenField: bigint;
  auditor: Uint8Array;
  payload: WithdrawPayload;
}): Promise<Uint8Array> {
  const { c_spend_new, r_e_point, ...rest } = a.payload;
  return prove('withdraw', {
    sk: hex(a.from.sk),
    v: hex(a.spend.v),
    ...limbs(a.spend.r),
    r_e: hex(a.rE),
    ...xy('c_spend', encodePoint(commit(a.spend.v, a.spend.r))),
    ...xy('y', encodePoint(a.from.y)),
    addr_f: hex(a.tokenField),
    ...xy('k_aud_s', a.auditor),
    a: hex(a.amount),
    ...xy('c_spend_new', c_spend_new),
    ...xy('r_e', r_e_point),
    ...fields(rest),
  });
}
