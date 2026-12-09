/**
 * Stripe client plus the few account-level defaults the runner needs.
 * The key is read from STRIPE_API_KEY and never logged.
 */
import Stripe from 'stripe';

export function makeStripe(): Stripe {
  const key = process.env.STRIPE_API_KEY;
  if (!key) throw new Error('STRIPE_API_KEY is not set. Copy .env.example to .env and add a sandbox restricted key.');
  return stripeFromKey(key);
}

/** Build a client from a key; refuses anything that is not a test-mode key. */
export function stripeFromKey(key: string, extra: Partial<Stripe.StripeConfig> = {}): Stripe {
  if (!key.includes('_test_')) throw new Error('STRIPE_API_KEY is not a test-mode key. This tool only runs against sandboxes.');
  return new Stripe(key, { apiVersion: '2026-08-26.dahlia' as Stripe.LatestApiVersion, maxNetworkRetries: 2, ...extra });
}

const CURRENCY_BY_COUNTRY: Record<string, string> = {
  DK: 'dkk', SE: 'sek', NO: 'nok', GB: 'gbp', US: 'usd', CA: 'cad', AU: 'aud', NZ: 'nzd',
  CH: 'chf', CZ: 'czk', PL: 'pln', SG: 'sgd', JP: 'jpy',
};

export interface Defaults {
  country: string;
  currency: string;
}

/** Country and currency: env wins, then the account's country, then eur. */
export async function accountDefaults(stripe: Pick<Stripe, 'accounts'>): Promise<Defaults> {
  let country = process.env.TCL_COUNTRY?.toUpperCase();
  if (!country) {
    try {
      const account = await stripe.accounts.retrieve(null);
      country = (account.country ?? 'US').toUpperCase();
    } catch (err) {
      const type = (err as { type?: string }).type;
      if (type === 'StripePermissionError') {
        throw new Error('The key cannot read the account country (no Account read permission). Add TCL_COUNTRY=DK (or your country) to .env, or grant Account read on the key.');
      }
      throw err;
    }
  }
  const currency = process.env.TCL_CURRENCY?.toLowerCase() ?? CURRENCY_BY_COUNTRY[country] ?? 'eur';
  return { country, currency };
}

export const ZERO_DECIMAL = new Set(['jpy', 'krw', 'clp', 'vnd', 'isk', 'huf', 'twd', 'ugx']);

export function formatAmount(minor: number, currency: string): string {
  if (ZERO_DECIMAL.has(currency)) return `${minor} ${currency.toUpperCase()}`;
  return `${(minor / 100).toFixed(2)} ${currency.toUpperCase()}`;
}
