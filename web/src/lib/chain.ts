import {
  Account,
  Address,
  Asset,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  inspectAuthEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from '@stellar/stellar-sdk';
import { FRIENDBOT, HORIZON_TESTNET, PASSPHRASE, RPC_URL } from '../config.ts';
import { UserError, explain } from './errors.ts';

export const server = new rpc.Server(RPC_URL);

export type Signer = {
  address: string;
  name: string;
  sign: (txXdr: string) => Promise<string>;
  /** Signs one authorization entry, for a call that another account submits. */
  signAuth?: (entry: xdr.SorobanAuthorizationEntry, validUntil: number) => Promise<xdr.SorobanAuthorizationEntry>;
};

export function keypairSigner(secret: string, name: string): Signer {
  const kp = Keypair.fromSecret(secret);
  return {
    address: kp.publicKey(),
    name,
    sign: async (x) => {
      const tx = TransactionBuilder.fromXDR(x, PASSPHRASE);
      tx.sign(kp);
      return tx.toXDR();
    },
    signAuth: (entry, validUntil) => authorizeEntry(entry, kp, validUntil, PASSPHRASE),
  };
}

export const addr = (a: string) => new Address(a).toScVal();
export const i128 = (v: bigint) => nativeToScVal(v, { type: 'i128' });
export const u64 = (v: bigint | number) => nativeToScVal(BigInt(v), { type: 'u64' });
export const u32 = (v: number) => nativeToScVal(v, { type: 'u32' });

export function withTimeout<T>(p: Promise<T>, ms = 20_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('Request timed out')), ms);
    p.then(resolve, reject).finally(() => clearTimeout(t));
  });
}

async function loadJson(url: string, ms = 20_000): Promise<{ status: number; body: any }> {
  const res = await fetch(url, { signal: AbortSignal.timeout(ms) });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** Read-only contract call through simulation. */
export async function view<T>(
  contract: string,
  fn: string,
  args: xdr.ScVal[] = [],
  net = { server, passphrase: PASSPHRASE as string },
): Promise<T> {
  const source = new Account(Keypair.random().publicKey(), '0');
  const tx = new TransactionBuilder(source, { fee: '100', networkPassphrase: net.passphrase })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(30)
    .build();
  const sim = await withTimeout(net.server.simulateTransaction(tx));
  if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
  if (!sim.result) throw new Error(`${fn} returned nothing`);
  return scValToNative(sim.result.retval) as T;
}

export type Sent = { hash: string; value: unknown };
export type Progress = (stage: 'preparing' | 'signing' | 'pending', hash?: string) => void;

const FEE = '1000000';

/** Builds, signs, submits and waits for a final state. Resolves only on SUCCESS. */
export async function pushSigned(
  signer: Signer,
  op: xdr.Operation,
  soroban: boolean,
  progress?: Progress,
): Promise<Sent> {
  let hash: string | undefined;
  try {
    progress?.('preparing');
    const account = await withTimeout(server.getAccount(signer.address));
    let tx = new TransactionBuilder(account, { fee: FEE, networkPassphrase: PASSPHRASE })
      .addOperation(op)
      .setTimeout(120)
      .build();
    if (soroban) {
      const sim = await withTimeout(server.simulateTransaction(tx), 30_000);
      if (rpc.Api.isSimulationError(sim)) throw new Error(sim.error);
      if (rpc.Api.isSimulationRestore(sim))
        throw new UserError('A contract entry has been archived and needs a restore before this call.');
      tx = rpc.assembleTransaction(tx, sim).build();
    }
    progress?.('signing');
    const signed = TransactionBuilder.fromXDR(await signer.sign(tx.toXDR()), PASSPHRASE);
    hash = Array.from(signed.hash(), (b) => b.toString(16).padStart(2, '0')).join('');
    const sent = await withTimeout(server.sendTransaction(signed), 30_000);
    if (sent.status === 'ERROR') {
      const reason = sent.errorResult?.result.type ?? 'unknown';
      throw Object.assign(new UserError(`The network refused the transaction (${reason}). Nothing moved.`), { refused: true });
    }
    if (sent.status === 'TRY_AGAIN_LATER') throw new UserError('The network is busy. Nothing was sent. Try again.');
    progress?.('pending', hash);
    return { hash, value: await pollLedger(hash) };
  } catch (err) {
    if (err instanceof UserError) {
      err.hash ??= hash;
      throw err;
    }
    throw new UserError(explain(err), hash);
  }
}

/** Polls until the transaction is final. A pending transaction is never reported as success. */
async function pollLedger(hash: string): Promise<unknown> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    let res: rpc.Api.GetTransactionResponse;
    try {
      res = await withTimeout(server.getTransaction(hash), 10_000);
    } catch {
      continue;
    }
    if (res.status === rpc.Api.GetTransactionStatus.SUCCESS)
      return res.returnValue ? scValToNative(res.returnValue) : null;
    if (res.status === rpc.Api.GetTransactionStatus.FAILED) {
      const code = res.resultXdr?.result.type ?? 'failed';
      throw Object.assign(new UserError(`The transaction failed on the ledger (${code}). Nothing moved.`, hash), {
        refused: true,
      });
    }
  }
  throw new UserError(
    'No final result after 90 seconds. It may still succeed: check the transaction link before retrying.',
    hash,
  );
}

export function invoke(
  signer: Signer,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  progress?: Progress,
  auth?: xdr.SorobanAuthorizationEntry[],
) {
  // a supplied auth tree replaces whatever simulation would have recorded
  const op = Operation.invokeContractFunction({ contract, function: fn, args, auth });
  return pushSigned(signer, op, true, progress);
}

type Call = { contract: string; fn: string; args: xdr.ScVal[]; calls?: Call[] };

function authCall(c: Call): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({
        contractAddress: new Address(c.contract).toScAddress(),
        functionName: c.fn,
        args: c.args,
      }),
    ),
    subInvocations: (c.calls ?? []).map(authCall),
  });
}

/** One call that two accounts authorize: `signer` submits it, `other` signs its own entry for about ten minutes. */
export async function invokeTogether(
  signer: Signer,
  other: Signer,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  progress?: Progress,
) {
  if (!other.signAuth) throw new UserError('This wallet cannot sign for a call that another account submits.');
  const tx = new TransactionBuilder(new Account(signer.address, '0'), { fee: FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(contract).call(fn, ...args))
    .setTimeout(120)
    .build();
  const sim = await withTimeout(server.simulateTransaction(tx), 30_000);
  if (rpc.Api.isSimulationError(sim)) throw new UserError(explain(new Error(sim.error)));
  const { sequence } = await withTimeout(server.getLatestLedger());
  const auth = await Promise.all(
    (sim.result?.auth ?? []).map((entry) =>
      inspectAuthEntry(entry).address === other.address ? other.signAuth!(entry, sequence + 120) : entry,
    ),
  );
  return invoke(signer, contract, fn, args, progress, auth);
}

/** Auth tree signed by the transaction source, written out rather than recorded. */
export const sourceAuth = (root: Call) =>
  new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: authCall(root),
  });

export function trust(signer: Signer, code: string, issuer: string, progress?: Progress) {
  return pushSigned(signer, Operation.changeTrust({ asset: new Asset(code, issuer) }), false, progress);
}

/** XLM needed on the testnet DEX to receive `amount` of an asset, with the route. */
export async function quoteBuy(code: string, issuer: string, amount: string) {
  const q = new URLSearchParams({
    source_assets: 'native',
    destination_asset_type: 'credit_alphanum4',
    destination_asset_code: code,
    destination_asset_issuer: issuer,
    destination_amount: amount,
  });
  const { status, body } = await loadJson(`${HORIZON_TESTNET}/paths/strict-receive?${q}`);
  const best = body?._embedded?.records?.[0];
  if (status !== 200 || !best) throw new UserError('The testnet DEX has no offers for that amount of USDC right now.');
  return {
    xlm: Number(best.source_amount),
    path: (best.path as { asset_type: string; asset_code: string; asset_issuer: string }[]).map((p) =>
      p.asset_type === 'native' ? Asset.native() : new Asset(p.asset_code, p.asset_issuer),
    ),
  };
}

export async function buyWithXlm(signer: Signer, code: string, issuer: string, amount: string, progress?: Progress) {
  const q = await quoteBuy(code, issuer, amount);
  const op = Operation.pathPaymentStrictReceive({
    sendAsset: Asset.native(),
    sendMax: (q.xlm * 1.05).toFixed(7),
    destination: signer.address,
    destAsset: new Asset(code, issuer),
    destAmount: amount,
    path: q.path,
  });
  return pushSigned(signer, op, false, progress);
}

// asked over RPC: a Horizon 404 for a new account would show up as a console error
export async function accountExists(address: string): Promise<boolean> {
  try {
    await withTimeout(server.getAccount(address));
    return true;
  } catch (err) {
    if (/account not found/i.test(err instanceof Error ? err.message : String(err))) return false;
    throw new UserError('Testnet RPC did not answer. Try again.');
  }
}

export async function friendbot(address: string): Promise<string | null> {
  if (await accountExists(address)) return null;
  const { status, body } = await loadJson(`${FRIENDBOT}?addr=${address}`, 45_000);
  if (status === 200 && body?.hash) {
    await pollLedger(body.hash);
    return body.hash;
  }
  if (await accountExists(address)) return null;
  throw new UserError('Friendbot (the testnet faucet) refused to fund the account. Wait a minute and try again.');
}

export type ContractEvent = { contract: string; topics: unknown[]; data: unknown };
/** The contract events of one final transaction. */
export async function eventsOf(hash: string): Promise<ContractEvent[]> {
  const tx = await withTimeout(server.getTransaction(hash));
  if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new UserError('The network has no record of this transaction.', hash);
  return tx.events.contractEventsXdr.flat().flatMap((e) =>
    e.contractId
      ? [{
          contract: Address.fromScAddress(xdr.ScAddress.scAddressTypeContract(e.contractId)).toString(),
          topics: e.body.v0.topics.map((t) => scValToNative(t)),
          data: scValToNative(e.body.v0.data),
        }]
      : [],
  );
}

/** SAC balance, or null when the account has no trustline for the asset. */
export async function balance(token: string, holder: string): Promise<bigint | null> {
  try {
    return await view<bigint>(token, 'balance', [addr(holder)]);
  } catch (err) {
    if (/trustline entry is missing|account entry is missing|Error\(Contract, #(13|6)\)/.test(String(err))) return null;
    throw err;
  }
}
