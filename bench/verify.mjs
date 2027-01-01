#!/usr/bin/env node
// Read-only check of the deployment records (testnet, roll, sealed, treasury) against the
// network. No keys, no dependencies (Node 22). Exit 1 on any mismatch.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const RPC = "https://soroban-testnet.stellar.org";
const HORIZON = "https://horizon-testnet.stellar.org";
const MAINNET = "https://horizon.stellar.org";
const BENJI = "GBHNGLLIE3KWGKCHIKMHJ5HVZHYIK7WTBE4QF5PLAKL4CJGSEU7HZIW5";

const root = new URL("..", import.meta.url);
const read = (p) => readFileSync(new URL(p, root));
const record = JSON.parse(read("deployments/testnet.json"));
const roll = JSON.parse(read("deployments/roll.json"));
const sealed = JSON.parse(read("deployments/sealed.json"));
const treasury = JSON.parse(read("deployments/treasury.json"));

let failed = 0;
function check(ok, label, detail = "") {
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
}

async function getJson(url, init = {}) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) });
  if (!res.ok) throw new Error(`${res.status} from ${url}`);
  return res.json();
}

// Strkey (G... or C...) to the 32 raw bytes, with the checksum verified.
function strkey(s) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes = [];
  let bits = 0;
  let value = 0;
  for (const c of s) {
    const i = alphabet.indexOf(c);
    if (i < 0) throw new Error(`bad strkey ${s}`);
    value = ((value << 5) | i) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  const body = bytes.slice(0, -2);
  let crc = 0;
  for (const b of body) {
    crc ^= b << 8;
    for (let k = 0; k < 8; k++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
  }
  if (crc !== (bytes.at(-2) | (bytes.at(-1) << 8))) throw new Error(`bad checksum ${s}`);
  return Buffer.from(body.slice(1));
}

// The little XDR needed to name a contract data ledger entry.
const int = (n) => {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n);
  return b;
};
const scAddress = (s) =>
  s.startsWith("C")
    ? Buffer.concat([int(1), strkey(s)])
    : Buffer.concat([int(0), int(0), strkey(s)]);
const symbol = (s) =>
  Buffer.concat([int(15), int(s.length), Buffer.from(s), Buffer.alloc((4 - (s.length % 4)) % 4)]);
const contractData = (contract, key) =>
  Buffer.concat([int(6), scAddress(contract), key, int(1)]).toString("base64");
const roleKey = (manager, holder, role) =>
  contractData(
    manager,
    Buffer.concat([int(16), int(1), int(3), symbol("HasRole"), int(18), scAddress(holder), symbol(role)]),
  );
const instanceKey = (contract) => contractData(contract, int(20));
const balanceKey = (token, holder) =>
  contractData(
    token,
    Buffer.concat([int(16), int(1), int(2), symbol("Balance"), int(18), scAddress(holder)]),
  );
const repoKey = (desk, id) => {
  const n = Buffer.alloc(8);
  n.writeBigUInt64BE(BigInt(id));
  return contractData(desk, Buffer.concat([int(16), int(1), int(2), symbol("Repo"), int(5), n]));
};

async function ledgerEntry(key) {
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "getLedgerEntries",
    params: { keys: [key], xdrFormat: "json" },
  };
  const out = await getJson(RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (out.error) throw new Error(JSON.stringify(out.error));
  return out.result.entries?.[0]?.dataJson.contract_data.val ?? null;
}

const field = (val, name) => val.map.find((e) => e.key.symbol === name)?.val;

// The deployed bytes are committed in deployments/wasm/. builds.json names the host whose
// build they are, and the hash of this source's build on hosts where the compiler's output differs.
const builds = JSON.parse(read("deployments/wasm/builds.json"));
const HOST = `${process.platform}-${process.arch}`;
const sha = (b) => createHash("sha256").update(b).digest("hex");

async function code(record, roll, sealed, treasury) {
  console.log("\ncontract code (local builds: stellar contract build, bench/build-spiko.sh)");
  const built = (name) => `target/wasm32v1-none/release/${name}.wasm`;
  for (const [name, at, file] of [
    ["desk", record.desk, built("desk")],
    ["desk_roll", roll.desk, built("desk_roll")],
    ["test_fund", record.test_fund, built("test_fund")],
    ["spiko_token", record.spiko_token, "target/spiko/token.wasm"],
    ["spiko_permission_manager", record.spiko_permission_manager, "target/spiko/permission_manager.wasm"],
    ["spiko_faucet", record.spiko_faucet, built("spiko_faucet")],
    ["sealed_cash", sealed.sealed_cash, built("sealed_cash")],
    ["proof_keys", sealed.proof_keys, built("proof_keys")],
    ["auditor_keys", sealed.auditor_keys, built("auditor_keys")],
    ["treasury", treasury.treasury, built("treasury")],
    ["sealed_repo", { id: sealed.repo, ...sealed.sealed_repo }, built("sealed_repo")],
  ]) {
    const val = await ledgerEntry(instanceKey(at.id));
    const deployed = val?.contract_instance.executable.wasm;
    // Spiko's two contracts are built from their repository and are not copied into this one.
    const kept = file.startsWith("target/spiko/") ? at.wasm_hash : sha(read(`deployments/wasm/${name}.wasm`));
    check(
      deployed === kept && kept === at.wasm_hash,
      file.startsWith("target/spiko/") ? `${name} on chain is the recorded code` : `${name} on chain is deployments/wasm/${name}.wasm`,
      `deployed ${deployed}`,
    );
    const local = sha(read(file));
    const here = builds.other_hosts[HOST]?.[name];
    if (here && local !== deployed) {
      check(local === here, `${name} your build is the ${HOST} build of this source`, `local ${local}`);
      console.log(`note  ${name} is deployed from a ${builds.deployed_build} build, which ${HOST} does not reproduce byte for byte. CI on ${builds.deployed_build} compares it with the chain: ${builds.ci}`);
    } else {
      check(local === deployed, `${name} your build is the deployed code`, `deployed ${deployed} local ${local}`);
    }
  }
}

async function main() {
  if (process.argv.includes("--code")) return code(record, roll, sealed, treasury);
  console.log("transactions (Horizon testnet)");
  for (const [name, { steps }] of [["desk", record], ["partial roll", roll], ["sealed repo", sealed], ["treasury", treasury]]) {
    const hashed = steps.filter((s) => s.hash);
    check(hashed.length > 0, `the ${name} record has transactions`, `${hashed.length}`);
    for (const s of hashed) {
      const tx = await getJson(`${HORIZON}/transactions/${s.hash}`);
      const want = s.expect === "success";
      check(tx.successful === want, s.step, `${s.hash} ${tx.successful ? "succeeded" : "failed"}`);
    }
  }

  console.log("\na contract the issuer has not approved cannot take the shares");
  const refusal = JSON.parse(read("deployments/refusal.json"));
  for (const [step, want] of [["deposit_while_approved", true], ["deposit_refused", false]]) {
    const tx = await getJson(`${HORIZON}/transactions/${refusal[step]}`);
    check(tx.successful === want, step, `${refusal[step]} ${tx.successful ? "succeeded" : "failed"}`);
  }

  await code(record, roll, sealed, treasury);

  console.log("\nthe desk never holds shares");
  const { id: desk } = record.desk;
  // Positive control: the same key shape must find the desk's USDC, so that a
  // missing share entry below means "no entry" and not "wrong key".
  const cash = await ledgerEntry(balanceKey(record.cash.sac, desk));
  check(cash !== null, "desk has a USDC balance entry", cash && `amount ${field(cash, "amount").i128}`);
  const issuer = await getJson(`${HORIZON}/accounts/${record.share.issuer}`);
  const flags = issuer.flags;
  check(
    flags.auth_required && flags.auth_revocable && flags.auth_clawback_enabled,
    "share issuer is AUTH_REQUIRED + REVOCABLE + CLAWBACK",
  );
  const shares = await ledgerEntry(balanceKey(record.share.sac, desk));
  check(
    shares === null || field(shares, "amount").i128 === "0",
    "desk holds zero shares",
    shares === null ? "no balance entry" : `amount ${field(shares, "amount").i128}`,
  );
  check(
    shares === null || field(shares, "authorized").bool === false,
    "desk is not authorized on the share",
  );
  // Spiko's token keeps balances under the same key shape, as a bare number.
  const signed = await ledgerEntry(balanceKey(record.spiko_token.id, desk));
  check(
    signed === null || signed.i128 === "0",
    "desk holds zero Spiko shares",
    signed === null ? "no balance entry" : `amount ${signed.i128}`,
  );
  // Positive control: the maker holds no Spiko shares, the seller of the run does.
  const held = await ledgerEntry(balanceKey(record.spiko_token.id, record.accounts.seller));
  check(held !== null && held.i128 !== "0", "the same key finds the seller's Spiko balance", held?.i128);

  console.log("\nSpiko allowlist and faucet");
  const { id: manager } = record.spiko_permission_manager;
  const role = async (who, name) => (await ledgerEntry(roleKey(manager, who, name))) !== null;
  for (const name of ["WLISTER", "MINTER"]) {
    check(await role(record.spiko_faucet.id, name), `spiko_faucet holds ${name}`);
  }
  // Positive control first: the same key shape finds the seller of the run.
  check(await role(record.accounts.seller, "WLISTED"), "the seller of the run is allowlisted");
  check(!(await role(desk, "WLISTED")), "desk is not allowlisted on the Spiko token");

  console.log("\npart bought back, the rest rolled, in one transaction");
  const { roll: move, accounts: party } = roll;
  const { _embedded: { records: effects } } = await getJson(`${HORIZON}/transactions/${move.hash}/effects?limit=200`);
  // Horizon states USDC moves of the desk as contract effects, in whole USDC with seven decimals.
  const units = (type) =>
    effects
      .filter((e) => e.type === type && e.contract === roll.desk.id && e.asset_code === "USDC")
      .reduce((sum, e) => sum + BigInt(e.amount.replace(".", "")), 0n);
  const net = BigInt(move.owed) - BigInt(move.new_cash);
  check(
    net > 0n && units("contract_credited") - units("contract_debited") === net,
    "the desk took from the seller only the debt less the new cash",
    `${net}`,
  );
  const partOf = (await getJson(`${HORIZON}/transactions/${move.hash}`)).source_account;
  check(partOf === party.seller, "the seller sent it", partOf);
  const [first, second] = [await ledgerEntry(repoKey(roll.desk.id, move.repo)), await ledgerEntry(repoKey(roll.desk.id, move.new_repo))];
  const number = (repo, name) => BigInt(field(repo, name).i128);
  check(
    first !== null && second !== null &&
      number(first, "units") === BigInt(move.units_back) + number(second, "units") &&
      number(second, "units") === BigInt(move.units_rolled),
    "shares returned plus shares rolled equal shares sold",
    `${move.units_back} + ${move.units_rolled}`,
  );
  const rollShares = await ledgerEntry(balanceKey(record.spiko_token.id, roll.desk.id));
  check(rollShares === null || rollShares.i128 === "0", "this desk holds zero Spiko shares", rollShares === null ? "no balance entry" : `amount ${rollShares.i128}`);
  check(await role(party.lenderB, "WLISTED"), "its second lender is allowlisted");
  check(!(await role(roll.desk.id, "WLISTED")), "this desk is not allowlisted on the Spiko token");

  console.log("\nthe sealed repo never holds shares");
  const sold = await ledgerEntry(balanceKey(record.spiko_token.id, sealed.accounts.seller));
  check(sold !== null && sold.i128 !== "0", "the same key finds its seller's Spiko balance", sold?.i128);
  const kept = await ledgerEntry(balanceKey(record.spiko_token.id, sealed.repo));
  check(kept === null || kept.i128 === "0", "sealed repo holds zero Spiko shares", kept === null ? "no balance entry" : `amount ${kept.i128}`);
  check(await role(sealed.accounts.seller, "WLISTED"), "its seller is allowlisted");
  check(!(await role(sealed.repo, "WLISTED")), "sealed repo is not allowlisted on the Spiko token");

  console.log("\nthe limited key of the treasury");
  const { key } = treasury.accounts;
  check(await role(treasury.treasury.id, "WLISTED"), "the treasury account is allowlisted as a holder");
  check(!(await role(key, "WLISTED")), "its limited key is not");
  const keyShares = await ledgerEntry(balanceKey(record.spiko_token.id, key));
  check(keyShares === null || keyShares.i128 === "0", "the key holds zero shares", keyShares === null ? "no balance entry" : `amount ${keyShares.i128}`);
  const back = await ledgerEntry(balanceKey(record.spiko_token.id, treasury.treasury.id));
  check(back?.i128 === "100000000", "the treasury has its own 1,000 shares and none of the seller's", back?.i128);

  console.log("\nmainnet (live)");
  const assets = await getJson(`${MAINNET}/assets?asset_code=BENJI&asset_issuer=${BENJI}`);
  const benji = assets._embedded.records[0];
  check(
    typeof benji?.num_contracts === "number",
    "BENJI contracts holding the asset",
    `${benji?.num_contracts} (authorized accounts ${benji?.accounts?.authorized})`,
  );
}

main()
  .catch((e) => check(false, "verification could not finish", e.message))
  .finally(() => {
    console.log(failed ? `\n${failed} check(s) failed` : "\nall checks hold");
    process.exit(failed ? 1 : 0);
  });
