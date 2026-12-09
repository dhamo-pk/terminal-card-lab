import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Stripe from 'stripe';
import { waitForAction, isSimulated } from '../src/reader.ts';

const reader = (status: string | null, deviceType = 'simulated_wisepos_e'): Stripe.Terminal.Reader =>
  ({
    id: 'tmr_test',
    object: 'terminal.reader',
    device_type: deviceType,
    action: status ? { status, type: 'process_payment_intent' } : null,
  }) as unknown as Stripe.Terminal.Reader;

/** Fake clock and reader that advance together, so tests never wait for real time. */
function fakeWorld(statuses: (string | null)[]) {
  let clock = 0;
  let calls = 0;
  const readers = { retrieve: async () => reader(statuses[Math.min(calls++, statuses.length - 1)]) };
  const sleep = async (ms: number) => { clock += ms; };
  return { readers, sleep, now: () => clock, calls: () => calls };
}

test('isSimulated recognises simulated device types', () => {
  assert.equal(isSimulated(reader(null, 'simulated_wisepos_e')), true);
  assert.equal(isSimulated(reader(null, 'bbpos_wisepos_e')), false);
});

test('waitForAction returns as soon as the action succeeds', async () => {
  const w = fakeWorld(['in_progress', 'in_progress', 'succeeded']);
  const r = await waitForAction(w.readers, 'tmr_test', { timeoutMs: 10_000, intervalMs: 1000, sleep: w.sleep, now: w.now });
  assert.equal(r.action?.status, 'succeeded');
  assert.equal(w.calls(), 3);
});

test('waitForAction returns on failed too', async () => {
  const w = fakeWorld(['in_progress', 'failed']);
  const r = await waitForAction(w.readers, 'tmr_test', { timeoutMs: 10_000, intervalMs: 1000, sleep: w.sleep, now: w.now });
  assert.equal(r.action?.status, 'failed');
});

test('waitForAction throws after the timeout', async () => {
  const w = fakeWorld(['in_progress']);
  await assert.rejects(
    waitForAction(w.readers, 'tmr_test', { timeoutMs: 3000, intervalMs: 1000, sleep: w.sleep, now: w.now }),
    /Timed out after 3s/,
  );
  assert.equal(w.calls(), 4);
});
