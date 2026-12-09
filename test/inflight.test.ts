import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Stripe from 'stripe';
import { inFlightPayment, predictPhysical, ReaderBusyError } from '../src/inflight.ts';
import { runScenario } from '../src/run.ts';
import { presentOnWaiting } from '../src/watch.ts';
import { findScenario } from '../src/scenarios.ts';

const reader = (opts: { pi?: string; status?: string; device?: string } = {}) =>
  ({
    id: 'tmr_x',
    label: 'Front desk',
    device_type: opts.device ?? 'stripe_s710',
    action: opts.pi ? { type: 'process_payment_intent', status: opts.status ?? 'in_progress', process_payment_intent: { payment_intent: opts.pi } } : null,
  }) as unknown as Stripe.Terminal.Reader;

/** Minimal fake: payments by id; records every write so tests can assert none happened. */
function fakeStripe(r: Stripe.Terminal.Reader, pis: Record<string, { amount: number; metadata: Record<string, string> }>) {
  const writes: string[] = [];
  const stripe = {
    terminal: { readers: {
      retrieve: async () => r,
      processPaymentIntent: async () => { writes.push('processPaymentIntent'); return r; },
    } },
    paymentIntents: {
      retrieve: async (id: string) => ({ id, currency: 'dkk', status: 'requires_payment_method', ...pis[id] }),
      create: async () => { writes.push('paymentIntents.create'); return { id: 'pi_new' }; },
    },
    testHelpers: { terminal: { readers: { presentPaymentMethod: async () => { writes.push('present'); return r; } } } },
  } as unknown as Stripe;
  return { stripe, writes };
}

test('predictPhysical reads the last two digits of the amount', () => {
  assert.equal(predictPhysical(299900, 'dkk')?.name, 'phys_approved');
  assert.equal(predictPhysical(299905, 'dkk')?.name, 'phys_generic_decline');
  assert.equal(predictPhysical(299901, 'dkk')?.name, 'phys_call_issuer');
  assert.equal(predictPhysical(105, 'jpy')?.name, 'phys_generic_decline');
  assert.equal(predictPhysical(299999, 'dkk'), null);
});

test('inFlightPayment tells our payments from another app\'s', async () => {
  const { stripe } = fakeStripe(reader(), { pi_web: { amount: 299900, metadata: {} }, pi_ours: { amount: 1000, metadata: { tcl_scenario: 'approved' } } });
  assert.deepEqual(await inFlightPayment(stripe, reader({ pi: 'pi_web' })), { paymentIntent: 'pi_web', ours: false });
  assert.deepEqual(await inFlightPayment(stripe, reader({ pi: 'pi_ours' })), { paymentIntent: 'pi_ours', ours: true });
  assert.equal(await inFlightPayment(stripe, reader({ pi: 'pi_web', status: 'succeeded' })), null);
  assert.equal(await inFlightPayment(stripe, reader()), null);
});

test('run refuses to replace a payment another app sent, and writes nothing', async () => {
  const r = reader({ pi: 'pi_web' });
  const { stripe, writes } = fakeStripe(r, { pi_web: { amount: 299900, metadata: {} } });
  await assert.rejects(
    runScenario(stripe, findScenario('phys_approved'), { reader: r, currency: 'dkk' }),
    (err: Error) => err instanceof ReaderBusyError && /busy with payment pi_web/.test(err.message),
  );
  assert.deepEqual(writes, []);
});

test('present refuses a physical reader, and writes nothing', async () => {
  const r = reader({ pi: 'pi_web' });
  const { stripe, writes } = fakeStripe(r, { pi_web: { amount: 299900, metadata: {} } });
  await assert.rejects(presentOnWaiting(stripe, 'tmr_x', 'declined'), /is physical/);
  assert.deepEqual(writes, []);
});

test('present refuses amount scenarios and an idle reader', async () => {
  const sim = reader({ pi: 'pi_web', device: 'simulated_wisepos_e' });
  const { stripe } = fakeStripe(sim, { pi_web: { amount: 299900, metadata: {} } });
  await assert.rejects(presentOnWaiting(stripe, 'tmr_x', 'phys_generic_decline'), /works by amount/);
  const idle = fakeStripe(reader({ device: 'simulated_wisepos_e' }), {});
  await assert.rejects(presentOnWaiting(idle.stripe, 'tmr_x', 'declined'), /no payment waiting/);
});
