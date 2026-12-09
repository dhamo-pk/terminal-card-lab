import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import type Stripe from 'stripe';
import { accountDefaults } from '../src/stripe.ts';

const fake = (retrieve: () => Promise<unknown>) => ({ accounts: { retrieve } }) as unknown as Pick<Stripe, 'accounts'>;

afterEach(() => { delete process.env.TCL_COUNTRY; delete process.env.TCL_CURRENCY; });

test('TCL_COUNTRY skips the account call entirely', async () => {
  process.env.TCL_COUNTRY = 'dk';
  const d = await accountDefaults(fake(async () => { throw new Error('must not be called'); }));
  assert.deepEqual(d, { country: 'DK', currency: 'dkk' });
});

test('uses the account country when allowed', async () => {
  const d = await accountDefaults(fake(async () => ({ country: 'SE' })));
  assert.deepEqual(d, { country: 'SE', currency: 'sek' });
});

test('a key without Account read gets a fix-it message', async () => {
  const denied = Object.assign(new Error('Permission denied'), { type: 'StripePermissionError' });
  await assert.rejects(accountDefaults(fake(async () => { throw denied; })), /Add TCL_COUNTRY=DK/);
});

test('other errors pass through unchanged', async () => {
  await assert.rejects(accountDefaults(fake(async () => { throw new Error('network down'); })), /network down/);
});
