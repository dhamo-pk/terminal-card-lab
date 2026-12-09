/**
 * Refunds on card_present charges can fail asynchronously: Stripe first reports
 * "succeeded", then flips to "failed" (observed: about 100 s in a sandbox).
 * So when a scenario expects a failure, keep polling until it shows up or time runs out.
 */
import type Stripe from 'stripe';
import { realSleep, type Sleep } from './reader.ts';

export interface RefundReader {
  retrieve(id: string): Promise<Stripe.Refund>;
}

export async function waitForRefund(
  refunds: RefundReader,
  refundId: string,
  opts: { expect: 'succeeded' | 'failed'; timeoutMs: number; intervalMs?: number; sleep?: Sleep; now?: () => number },
): Promise<Stripe.Refund> {
  const interval = opts.intervalMs ?? 10_000;
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.timeoutMs;
  for (;;) {
    const refund = await refunds.retrieve(refundId);
    // A failed or canceled refund is final. "succeeded" is final only when that is what we expect.
    if (refund.status === 'failed' || refund.status === 'canceled') return refund;
    if (refund.status === 'succeeded' && opts.expect === 'succeeded') return refund;
    if (now() >= deadline) return refund;
    await sleep(interval);
  }
}
