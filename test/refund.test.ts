import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Stripe from 'stripe';
import { waitForRefund } from '../src/refund.ts';

function world(statuses: string[]) {
  let clock = 0;
  let calls = 0;
  const refunds = {
    retrieve: async () => ({ id: 're_x', status: statuses[Math.min(calls++, statuses.length - 1)] }) as Stripe.Refund,
  };
  return { refunds, sleep: async (ms: number) => { clock += ms; }, now: () => clock, calls: () => calls };
}

test('keeps polling past an early "succeeded" when a failure is expected', async () => {
  const w = world(['succeeded', 'succeeded', 'failed']);
  const r = await waitForRefund(w.refunds, 're_x', { expect: 'failed', timeoutMs: 180_000, sleep: w.sleep, now: w.now });
  assert.equal(r.status, 'failed');
  assert.equal(w.calls(), 3);
});

test('returns at once on "succeeded" when success is expected', async () => {
  const w = world(['succeeded']);
  const r = await waitForRefund(w.refunds, 're_x', { expect: 'succeeded', timeoutMs: 180_000, sleep: w.sleep, now: w.now });
  assert.equal(r.status, 'succeeded');
  assert.equal(w.calls(), 1);
});

test('gives up at the deadline and returns the last status', async () => {
  const w = world(['succeeded']);
  const r = await waitForRefund(w.refunds, 're_x', { expect: 'failed', timeoutMs: 30_000, intervalMs: 10_000, sleep: w.sleep, now: w.now });
  assert.equal(r.status, 'succeeded');
  assert.equal(w.calls(), 4);
});

test('a pending refund that fails is caught', async () => {
  const w = world(['pending', 'failed']);
  const r = await waitForRefund(w.refunds, 're_x', { expect: 'failed', timeoutMs: 180_000, sleep: w.sleep, now: w.now });
  assert.equal(r.status, 'failed');
});
