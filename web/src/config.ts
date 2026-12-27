import { Networks } from '@stellar/stellar-sdk';

export const PASSPHRASE = Networks.TESTNET;
export const RPC_URL = 'https://soroban-testnet.stellar.org';
export const HORIZON_TESTNET = 'https://horizon-testnet.stellar.org';
export const HORIZON_MAINNET = 'https://horizon.stellar.org';
export const FRIENDBOT = 'https://friendbot.stellar.org';
export const EXPLORER = 'https://stellar.expert/explorer/testnet';

export const BENJI = { code: 'BENJI', issuer: 'GBHNGLLIE3KWGKCHIKMHJ5HVZHYIK7WTBE4QF5PLAKL4CJGSEU7HZIW5' };
export const USDC = {
  code: 'USDC',
  issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
  sac: 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA',
};

export type Deployment = { desk: string; testFund: string };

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
  return desk && testFund ? { desk, testFund } : null;
}

export const DEPLOYMENT = read();
