import { test } from 'node:test';
import assert from 'node:assert/strict';
import { presentCard, cancelWaiting, refundPayment, readerState, recentResults, listReaders, ConsoleError, PRESENT_BUTTONS } from '../src/console.ts';
import { findScenario } from '../src/scenarios.ts';
import { fakeStripe, waitingOn, SIM, PHYS } from './fakes.ts';

const rejectsCode = (p: Promise<unknown>, code: string) =>
  assert.rejects(p, (e: unknown) => e instanceof ConsoleError && e.code === code);

test('every outcome button is a card scenario', () => {
  for (const b of PRESENT_BUTTONS) assert.equal(findScenario(b.scenario).driver, 'card', b.scenario);
});

test('the page offers every approved card, and the refund-will-fail card', () => {
  const names = PRESENT_BUTTONS.map((b) => b.scenario);
  for (const n of ['approved', 'approved_visa_debit', 'approved_mastercard', 'approved_amex', 'refund_fail']) assert.ok(names.includes(n), n);
});

test('presentCard presents the scenario card on a waiting simulated reader', async () => {
  const { stripe, writes } = fakeStripe({ readers: [waitingOn(SIM, 'simulated_wisepos_e', 'pi_web')], pis: [{ id: 'pi_web', amount: 299900 }] });
  const out = await presentCard(stripe, SIM, 'expired');
  assert.equal(out.paymentIntent, 'pi_web');
  assert.deepEqual(writes, [{ op: 'presentPaymentMethod', args: [SIM, { type: 'card_present', card_present: { number: '4000000000000069' } }] }]);
});

test('presentCard refuses, without writing, when it should', async () => {
  const { stripe, writes } = fakeStripe({
    readers: [waitingOn(PHYS, 'stripe_s710', 'pi_web'), { id: SIM, device_type: 'simulated_wisepos_e' }],
    pis: [{ id: 'pi_web', amount: 299900 }],
  });
  await rejectsCode(presentCard(stripe, PHYS, 'approved'), 'physical_reader');
  await rejectsCode(presentCard(stripe, SIM, 'approved'), 'no_payment_waiting');
  await rejectsCode(presentCard(stripe, SIM, 'not_a_scenario'), 'unknown_scenario');
  await rejectsCode(presentCard(stripe, SIM, 'phys_generic_decline'), 'unknown_scenario');
  await rejectsCode(presentCard(stripe, 'tmr_../../x', 'approved'), 'bad_reader');
  assert.deepEqual(writes, []);
});

test('cancelWaiting clears a waiting payment and refuses an idle reader', async () => {
  const { stripe, writes } = fakeStripe({ readers: [waitingOn(PHYS, 'stripe_s710', 'pi_web'), { id: SIM, device_type: 'simulated_wisepos_e' }], pis: [{ id: 'pi_web', amount: 1 }] });
  assert.deepEqual(await cancelWaiting(stripe, PHYS), { paymentIntent: 'pi_web' });
  await rejectsCode(cancelWaiting(stripe, SIM), 'nothing_to_cancel');
  assert.deepEqual(writes.map((w) => w.op), ['cancelAction']);
});

test('readerState on a physical reader predicts the outcome from the amount ending', async () => {
  const { stripe } = fakeStripe({ readers: [waitingOn(PHYS, 'stripe_s710', 'pi_web')], pis: [{ id: 'pi_web', amount: 299905, description: 'till' }] });
  const s = await readerState(stripe, PHYS);
  assert.equal(s.waiting, true);
  assert.equal(s.reader.simulated, false);
  assert.equal(s.payment?.amountText, '2999.05 DKK');
  assert.deepEqual(s.prediction, { ending: '05', outcome: 'declined: generic' });
});

test('readerState on a simulated reader has no prediction, and an idle reader has no payment', async () => {
  const { stripe } = fakeStripe({ readers: [waitingOn(SIM, 'simulated_wisepos_e', 'pi_web'), { id: PHYS, device_type: 'stripe_s710' }], pis: [{ id: 'pi_web', amount: 299900 }] });
  assert.equal((await readerState(stripe, SIM)).prediction, null);
  const idle = await readerState(stripe, PHYS);
  assert.equal(idle.waiting, false);
  assert.equal(idle.payment, null);
});

test('readerState shows the last result after the reader finished', async () => {
  const done = { id: SIM, device_type: 'simulated_wisepos_e', action: { type: 'process_payment_intent', status: 'failed', failure_code: 'card_declined', process_payment_intent: { payment_intent: 'pi_web' } } };
  const { stripe } = fakeStripe({ readers: [done], pis: [{ id: 'pi_web', amount: 299900, last_payment_error: { code: 'card_declined', decline_code: 'generic_decline' } }] });
  const s = await readerState(stripe, SIM);
  assert.equal(s.waiting, false);
  assert.equal(s.action?.failureCode, 'card_declined');
  assert.equal(s.payment?.declineCode, 'generic_decline');
});

test('recentResults keeps in-person payments only and maps outcomes', async () => {
  const { stripe } = fakeStripe({
    events: [
      { type: 'payment_intent.payment_failed', created: 1_760_000_100, pi: { id: 'pi_a', amount: 299905, last_payment_error: { code: 'card_declined', decline_code: 'generic_decline' } } },
      { type: 'payment_intent.succeeded', created: 1_760_000_050, pi: { id: 'pi_online', amount: 500, payment_method_types: ['card'] } },
      { type: 'payment_intent.succeeded', created: 1_760_000_000, pi: { id: 'pi_b', amount: 299900 } },
      { type: 'payment_intent.canceled', created: 1_759_999_000, pi: { id: 'pi_c', amount: 100 } },
    ],
  });
  const r = await recentResults(stripe);
  assert.deepEqual(r.map((x) => [x.paymentIntent, x.outcome]), [['pi_a', 'declined'], ['pi_b', 'approved'], ['pi_c', 'canceled']]);
  assert.equal(r[0].declineCode, 'generic_decline');
});

test('listReaders puts simulated readers first and flags busy ones', async () => {
  const { stripe } = fakeStripe({ readers: [waitingOn(PHYS, 'stripe_s710', 'pi_x'), { id: SIM, device_type: 'simulated_wisepos_e' }] });
  const list = await listReaders(stripe);
  assert.deepEqual(list.map((r) => [r.id, r.simulated, r.busy]), [[SIM, true, false], [PHYS, false, true]]);
});

const paid = (extra: object = {}) => ({ id: 'pi_paid01', amount: 299900, status: 'succeeded', ...extra });

test('refundPayment refunds an approved card-reader payment once, with an idempotency key', async () => {
  const { stripe, writes } = fakeStripe({ pis: [paid()] });
  const out = await refundPayment(stripe, 'pi_paid01');
  assert.equal(out.paymentIntent, 'pi_paid01');
  assert.equal(out.amountText, '2999.00 DKK');
  assert.deepEqual(writes, [{ op: 'refunds.create', args: [{ payment_intent: 'pi_paid01', metadata: { tcl_source: 'console' } }, { idempotencyKey: 'tcl-refund-pi_paid01-0' }] }]);
});

test('refundPayment can try again after a failed refund, with a new idempotency key', async () => {
  const { stripe, writes } = fakeStripe({ pis: [paid()], refunds: [{ id: 're_old', payment_intent: 'pi_paid01', amount: 299900, status: 'failed' }] });
  await refundPayment(stripe, 'pi_paid01');
  assert.deepEqual((writes[0].args[1] as { idempotencyKey: string }).idempotencyKey, 'tcl-refund-pi_paid01-1');
});

test('refundPayment refuses, without writing, when it should', async () => {
  const { stripe, writes } = fakeStripe({
    pis: [
      paid(),
      { id: 'pi_online1', amount: 500, status: 'succeeded', payment_method_types: ['card'] },
      { id: 'pi_decline', amount: 500, status: 'requires_payment_method' },
      { id: 'pi_authed1', amount: 500, status: 'requires_capture' },
      { id: 'pi_pending', amount: 500, status: 'succeeded' },
    ],
    refunds: [
      { id: 're_1', payment_intent: 'pi_paid01', amount: 299900, status: 'succeeded' },
      { id: 're_2', payment_intent: 'pi_pending', amount: 500, status: 'pending' },
    ],
  });
  await rejectsCode(refundPayment(stripe, 'not_a_pi'), 'bad_payment');
  await rejectsCode(refundPayment(stripe, 'pi_../../x'), 'bad_payment');
  await rejectsCode(refundPayment(stripe, 'pi_online1'), 'not_in_person');
  await rejectsCode(refundPayment(stripe, 'pi_decline'), 'not_approved');
  await rejectsCode(refundPayment(stripe, 'pi_authed1'), 'not_captured');
  await rejectsCode(refundPayment(stripe, 'pi_pending'), 'refund_pending');
  await rejectsCode(refundPayment(stripe, 'pi_paid01'), 'already_refunded');
  assert.deepEqual(writes, []);
});

test('recentResults shows authorized payments and the latest status of each in-person refund', async () => {
  const { stripe } = fakeStripe({
    events: [
      { type: 'refund.updated', created: 1_760_000_400, refund: { id: 're_b', payment_intent: 'pi_b', amount: 299900, status: 'failed', failure_reason: 'expired_or_canceled_card' } },
      { type: 'refund.created', created: 1_760_000_300, refund: { id: 're_online', payment_intent: 'pi_online', amount: 500, status: 'succeeded' } },
      { type: 'refund.created', created: 1_760_000_250, refund: { id: 're_b', payment_intent: 'pi_b', amount: 299900, status: 'succeeded' } },
      { type: 'refund.created', created: 1_760_000_200, refund: { id: 're_c', payment_intent: 'pi_c', amount: 100, status: 'pending' } },
      { type: 'payment_intent.amount_capturable_updated', created: 1_760_000_150, pi: { id: 'pi_d', amount: 700, status: 'requires_capture' } },
      { type: 'payment_intent.succeeded', created: 1_760_000_050, pi: { id: 'pi_online', amount: 500, payment_method_types: ['card'] } },
      { type: 'payment_intent.succeeded', created: 1_760_000_000, pi: { id: 'pi_b', amount: 299900 } },
      { type: 'payment_intent.succeeded', created: 1_759_999_000, pi: { id: 'pi_c', amount: 100 } },
    ],
  });
  const r = await recentResults(stripe);
  assert.deepEqual(r.map((x) => [x.paymentIntent, x.outcome]), [
    ['pi_b', 'refund_failed'], ['pi_c', 'refund_pending'], ['pi_d', 'authorized'], ['pi_b', 'approved'], ['pi_c', 'approved'],
  ]);
  assert.equal(r[0].refundId, 're_b');
  assert.equal(r[0].code, 'expired_or_canceled_card');
  assert.equal(r[0].amountText, '2999.00 DKK');
});
