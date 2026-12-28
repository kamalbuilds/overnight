import { PASSPHRASE } from '../config.ts';
import type { Signer } from './chain.ts';
import { UserError, explain } from './errors.ts';

let started: Promise<typeof import('@creit.tech/stellar-wallets-kit/sdk').StellarWalletsKit> | null = null;

async function walletKit() {
  if (started) return started;
  started = (async () => {
    const [{ StellarWalletsKit }, { defaultModules }, { Networks }] = await Promise.all([
      import('@creit.tech/stellar-wallets-kit/sdk'),
      import('@creit.tech/stellar-wallets-kit/modules/utils'),
      import('@creit.tech/stellar-wallets-kit/types'),
    ]);
    StellarWalletsKit.init({ modules: defaultModules(), network: Networks.TESTNET });
    return StellarWalletsKit;
  })();
  return started;
}

export async function connectWallet(): Promise<Signer> {
  try {
    const k = await walletKit();
    const { address } = await k.authModal();
    return {
      address,
      name: 'Your wallet',
      sign: async (txXdr) => {
        const net = await k.getNetwork().catch(() => null);
        if (net && net.networkPassphrase !== PASSPHRASE)
          throw new UserError('Your wallet is not on testnet. Switch networks and try again.');
        const { signedTxXdr } = await k.signTransaction(txXdr, {
          networkPassphrase: PASSPHRASE,
          address,
        });
        return signedTxXdr;
      },
    };
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError(explain(err));
  }
}

export async function disconnectWallet() {
  await (await walletKit()).disconnect();
}
