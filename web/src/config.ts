import { Networks } from '@stellar/stellar-sdk';

export const PASSPHRASE = Networks.TESTNET;
export const RPC_URL = 'https://soroban-testnet.stellar.org';
// read-only: nothing is ever signed or submitted on mainnet
export const MAINNET_RPC = 'https://mainnet.sorobanrpc.com';
export const SPIKO_API = 'https://public-api.spiko.io/v0/share-classes/';
// USTBL, EUTBL and SAFO on Stellar mainnet, copied from SPIKO_API (it sends no CORS header, so no live fetch)
export const SPIKO_TOKENS = [
  'CARUUX2FZNPH6DGJOEUFSIUQWYHNL5AVDV7PMVSHWL7OBYIBFC76F4TO',
  'CBGV2QFQBBGEQRUKUMCPO3SZOHDDYO6SCP5CH6TW7EALKVHCXTMWDDOF',
  'CDGSC6BA4TCAOVSFQCUEHDMOIIHYYVNYBT6YEARS4MX3ITAHUINVGQHX',
];
// Spiko's permission manager on mainnet, which holds the USTBL allowlist (evidence/holders.md)
export const SPIKO_MANAGER = 'CBGHLRSX5D5YMBPNK4ZGMUTJUHFIT7YGXGJURM5LFNZ7B6WNSXLGS26M';
export const REPO_URL = 'https://github.com/kamalbuilds/overnight';
export const FRIENDBOT = 'https://friendbot.stellar.org';
export const EXPLORER = 'https://stellar.expert/explorer/testnet';

export const USDC = {
  code: 'USDC',
  issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  sac: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
};

export type Deployment = {
  desk: string;
  testFund: string;
  spikoToken: string;
  spikoFaucet: string;
  /** holds the issuer's allowlist */
  spikoManager: string;
  /** the account behind the standing test offers */
  maker: string | undefined;
  /** signed-delivery tokens whose holders cannot block themselves and have no cap */
  checkedSigned: string[];
  /** transactions recorded while this deployment was exercised */
  steps: Step[];
  /** a finished repo and the offer it was sold into, as `bench/demo.sh weekend` read them */
  home: Recorded | undefined;
};

type Fields = Record<string, string | number>;
export type Recorded = {
  read_at: string;
  desk_cash: string;
  share: { code: string; decimals: number };
  repo: Fields;
  offer: Fields;
};

export type Step = { step: string; hash?: string; expect?: string };

// resolved at build time; absent until the contracts are deployed
const files = import.meta.glob<{ default: Record<string, unknown> }>('../../deployments/testnet.json', { eager: true });

function read(): Deployment | null {
  const json = Object.values(files)[0]?.default;
  if (!json) return null;
  const pick = (...keys: string[]) => {
    for (const k of keys) {
      const v = json[k] ?? (json.contracts as Record<string, unknown> | undefined)?.[k];
      const id = typeof v === 'string' ? v : (v as { id?: string } | undefined)?.id;
      if (id?.startsWith('C')) return id;
    }
    return null;
  };
  const desk = pick('desk');
  const testFund = pick('test_fund', 'testFund');
  const signed = pick('spiko_token', 'spiko', 'signed_share');
  const faucet = pick('spiko_faucet');
  const manager = pick('spiko_permission_manager');
  const maker = (json.accounts as Record<string, string> | undefined)?.maker;
  return desk && testFund && signed && faucet && manager
    ? { desk, testFund, spikoToken: signed, spikoFaucet: faucet, spikoManager: manager, maker, checkedSigned: [signed], steps: (json.steps ?? []) as Step[], home: json.home as Recorded | undefined }
    : null;
}

/** The sealed cash deployment, and one repo played on it. Written by web/e2e/sealed.mjs. */
export type SealedDeployment = {
  sealed_cash: { id: string };
  auditor_keys: { id: string };
  sealed_repo: { wasm_hash: string };
  repo?: string;
  audit?: { what: string; hash: string; usdc: string }[];
  steps: Step[];
};
const sealedFiles = import.meta.glob<{ default: SealedDeployment }>('../../deployments/sealed.json', { eager: true });
export const SEALED: SealedDeployment | null = Object.values(sealedFiles)[0]?.default ?? null;

/** The code of the treasury account, and one run of it. Written by web/e2e/treasury.mjs. */
export type TreasuryDeployment = { treasury: { wasm_hash: string; id?: string }; steps: Step[] };
const treasuryFiles = import.meta.glob<{ default: TreasuryDeployment }>('../../deployments/treasury.json', { eager: true });
export const TREASURY: TreasuryDeployment | null = Object.values(treasuryFiles)[0]?.default ?? null;

/** The desk that can roll part of a repo, and one such roll. Written by web/e2e/roll.mjs. */
export type RollDeployment = { desk: { id: string; wasm_hash: string }; steps: Step[] };
const rollFiles = import.meta.glob<{ default: RollDeployment }>('../../deployments/roll.json', { eager: true });
export const ROLL: RollDeployment | null = Object.values(rollFiles)[0]?.default ?? null;

export const DEPLOYMENT = read();
export const LOAD_ERROR =
  'Could not load contract addresses: this build found no desk, test_fund, spiko_token and spiko_faucet ids in deployments/testnet.json. Build again from a full checkout of the repository.';
