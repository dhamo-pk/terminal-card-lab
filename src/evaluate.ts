/**
 * Pure comparison of what Stripe returned against what the scenario expects.
 * Kept free of I/O so it is unit-testable without a Stripe account.
 */
import type { Expected } from './scenarios.ts';

export interface Actual {
  status: string;
  code?: string | null;
  declineCode?: string | null;
  cvm?: string | null;
  refundStatus?: string | null;
  readerFailureCode?: string | null;
  readerFailureMessage?: string | null;
}

export interface Verdict {
  pass: boolean;
  /** Human-readable mismatches, empty when pass. */
  diffs: string[];
}

export function evaluate(expected: Expected, actual: Actual): Verdict {
  const diffs: string[] = [];
  if (actual.status !== expected.status) {
    diffs.push(`status: expected ${expected.status}, got ${actual.status}`);
  }
  if (expected.code && actual.code !== expected.code) {
    diffs.push(`error code: expected ${expected.code}, got ${actual.code ?? 'none'}`);
  }
  if (expected.declineCode && actual.declineCode !== expected.declineCode) {
    diffs.push(`decline_code: expected ${expected.declineCode}, got ${actual.declineCode ?? 'none'}`);
  }
  if (expected.cvm && actual.cvm !== expected.cvm) {
    diffs.push(`cardholder verification: expected ${expected.cvm}, got ${actual.cvm ?? 'none'}`);
  }
  if (expected.refundStatus && actual.refundStatus !== expected.refundStatus) {
    diffs.push(`refund: expected ${expected.refundStatus}, got ${actual.refundStatus ?? 'none'}`);
  }
  return { pass: diffs.length === 0, diffs };
}
