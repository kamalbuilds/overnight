import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPayee } from '../src/lib/payee.ts';

const SELLER = 'GBYCWH2QQX4LPAAE7AXJQDXR5EZEGYFMUFNBDP4DS3KU7QB6WPJKFI2F';
const OTHER = 'GBQ6KG64YEOYUPZX6ELRCSR4FDCW7T5DRGFUFS4MQRWRAA7EKODRFNYV';
const CONTRACT = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';

test('the cash goes to another account only when it can receive it', async () => {
  const yes = async () => true;
  const no = async () => false;
  await checkPayee(OTHER, SELLER, yes);
  await assert.rejects(checkPayee(OTHER, SELLER, no), /trustline/);
  // the seller is the default and is not looked up
  await checkPayee(SELLER, SELLER, no);
  for (const bad of ['', 'G', OTHER.slice(0, -1), `${OTHER.slice(0, -1)}A`, CONTRACT])
    await assert.rejects(checkPayee(bad, SELLER, yes), /starts with G/);
  await assert.rejects(checkPayee(OTHER, SELLER, async () => Promise.reject(new Error('Request timed out'))), /timed out/);
});
