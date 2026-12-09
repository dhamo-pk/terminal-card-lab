/**
 * The tester console's logic, free of HTTP so it is unit-testable and shared with the CLI.
 * Every write goes through presentCard, cancelWaiting or refundPayment, which check first.
 */
import type Stripe from 'stripe';
import { findScenario, type Scenario } from './scenarios.ts';
import { isSimulated, liveReader } from './reader.ts';
import { inFlightPayment, predictPhysical } from './inflight.ts';
import { formatAmount } from './stripe.ts';

/** Outcome buttons, in display order. Also the server-side allowlist for presentCard. */
export const PRESENT_BUTTONS: { scenario: string; label: string; tone: 'ok' | 'bad' }[] = [
  { scenario: 'approved', label: 'Approve', tone: 'ok' },
  { scenario: 'approved_visa_debit', label: 'Approve, Visa debit', tone: 'ok' },
  { scenario: 'approved_mastercard', label: 'Approve, Mastercard', tone: 'ok' },
  { scenario: 'approved_amex', label: 'Approve, American Express', tone: 'ok' },
  { scenario: 'refund_fail', label: 'Approve, refund will fail', tone: 'ok' },
  { scenario: 'declined', label: 'Decline', tone: 'bad' },
  { scenario: 'expired', label: 'Expired card', tone: 'bad' },
  { scenario: 'insufficient_funds', label: 'Insufficient funds', tone: 'bad' },
  { scenario: 'lost_card', label: 'Lost card', tone: 'bad' },
  { scenario: 'stolen_card', label: 'Stolen card', tone: 'bad' },
  { scenario: 'processing_error', label: 'Processing error', tone: 'bad' },
  { scenario: 'offline_pin', label: 'Approve, offline PIN', tone: 'ok' },
  { scenario: 'online_pin', label: 'Approve, online PIN', tone: 'ok' },
];

/** A refusal the tester can act on. `code` is stable for the page; `message` is shown. */
export class ConsoleError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export interface ReaderView {
  id: string;
  label: string;
  deviceType: string;
  simulated: boolean;
  online: boolean;
  busy: boolean;
}

export interface PaymentView {
  id: string;
  amount: number;
  currency: string;
  amountText: string;
  status: string;
  code: string | null;
  declineCode: string | null;
  createdAt: string;
  description: string | null;
  fromTool: boolean;
}

export interface StateView {
  reader: ReaderView;
  /** Reader's current or last action. */
  action: { status: string; failureCode: string | null; failureMessage: string | null } | null;
  /** True while a payment waits for a card. */
  waiting: boolean;
  payment: PaymentView | null;
  /** Physical reader with a waiting payment: what the physical test card will produce. */
  prediction: { ending: string; outcome: string } | null;
}

export interface ResultView {
  at: string;
  paymentIntent: string;
  /** Set on refund rows. */
  refundId: string | null;
  amountText: string;
  outcome: 'approved' | 'authorized' | 'declined' | 'canceled' | 'refunded' | 'refund_pending' | 'refund_failed';
  code: string | null;
  declineCode: string | null;
  description: string | null;
}

function readerView(r: Stripe.Terminal.Reader): ReaderView {
  return {
    id: r.id,
    label: r.label,
    deviceType: r.device_type,
    simulated: isSimulated(r),
    online: r.status === 'online',
    busy: r.action?.status === 'in_progress',
  };
}

function paymentView(pi: Stripe.PaymentIntent): PaymentView {
  return {
    id: pi.id,
    amount: pi.amount,
    currency: pi.currency,
    amountText: formatAmount(pi.amount, pi.currency),
    status: pi.status,
    code: pi.last_payment_error?.code ?? null,
    declineCode: pi.last_payment_error?.decline_code ?? null,
    createdAt: new Date(pi.created * 1000).toISOString(),
    description: pi.description ?? null,
    fromTool: Boolean(pi.metadata?.tcl_scenario),
  };
}

const READER_ID = /^tmr_[A-Za-z0-9]{6,64}$/;
const PAYMENT_ID = /^pi_[A-Za-z0-9]{6,64}$/;

async function getReader(stripe: Stripe, readerId: string): Promise<Stripe.Terminal.Reader> {
  if (!READER_ID.test(readerId)) throw new ConsoleError('bad_reader', 'That is not a reader id.');
  return liveReader(await stripe.terminal.readers.retrieve(readerId));
}

export async function listReaders(stripe: Stripe): Promise<ReaderView[]> {
  const readers = await stripe.terminal.readers.list({ limit: 100 });
  return readers.data.map(readerView).sort((a, b) => Number(b.simulated) - Number(a.simulated) || a.label.localeCompare(b.label));
}

export async function readerState(stripe: Stripe, readerId: string): Promise<StateView> {
  const reader = await getReader(stripe, readerId);
  const action = reader.action;
  const ref = action?.type === 'process_payment_intent' ? action.process_payment_intent?.payment_intent : null;
  const piId = typeof ref === 'string' ? ref : ref?.id;
  const pi = piId ? await stripe.paymentIntents.retrieve(piId) : null;
  const waiting = action?.status === 'in_progress' && Boolean(pi);
  const simulated = isSimulated(reader);
  const predicted = waiting && !simulated && pi ? predictPhysical(pi.amount, pi.currency) : null;
  return {
    reader: readerView(reader),
    action: action ? { status: action.status, failureCode: action.failure_code ?? null, failureMessage: action.failure_message ?? null } : null,
    waiting,
    payment: pi ? paymentView(pi) : null,
    prediction: waiting && !simulated && pi
      ? {
          ending: String(pi.amount % 100).padStart(2, '0'),
          outcome: predicted ? predicted.description.replace('Physical test card, ', '') : 'No documented outcome for this amount ending',
        }
      : null,
  };
}

/**
 * Present the scenario's test card to the payment waiting on a simulated reader.
 * Returns at once; the reader finishes within a few seconds (poll readerState).
 */
export async function presentCard(stripe: Stripe, readerId: string, scenarioName: string): Promise<{ paymentIntent: string; scenario: Scenario }> {
  if (!PRESENT_BUTTONS.some((b) => b.scenario === scenarioName)) {
    throw new ConsoleError('unknown_scenario', `"${scenarioName}" is not one of the outcome buttons.`);
  }
  const scenario = findScenario(scenarioName);
  const reader = await getReader(stripe, readerId);
  if (!isSimulated(reader)) {
    throw new ConsoleError('physical_reader', 'This is a physical reader. Stripe cannot choose the card on hardware: tap the physical test card, and the amount ending decides the outcome.');
  }
  const waiting = await inFlightPayment(stripe, reader);
  if (!waiting) throw new ConsoleError('no_payment_waiting', 'No payment is waiting on this reader. Start a checkout on the website first.');
  await stripe.testHelpers.terminal.readers.presentPaymentMethod(reader.id, { type: 'card_present', card_present: { number: scenario.card! } });
  return { paymentIntent: waiting.paymentIntent, scenario };
}

/** Clear the waiting payment off a reader. The app that sent it will see it as failed. */
export async function cancelWaiting(stripe: Stripe, readerId: string): Promise<{ paymentIntent: string }> {
  const reader = await getReader(stripe, readerId);
  const waiting = await inFlightPayment(stripe, reader);
  if (!waiting) throw new ConsoleError('nothing_to_cancel', 'No payment is waiting on this reader.');
  await stripe.terminal.readers.cancelAction(reader.id);
  return { paymentIntent: waiting.paymentIntent };
}

/**
 * Refund the whole (remaining) amount of an approved card-reader payment.
 * Card-present refunds can still flip to failed later (about 100 s for the refund-fail card),
 * so the result here is Stripe's first answer; recentResults shows the final one.
 */
export async function refundPayment(stripe: Stripe, paymentIntentId: string): Promise<{ paymentIntent: string; refund: string; status: string; amountText: string }> {
  if (!PAYMENT_ID.test(paymentIntentId)) throw new ConsoleError('bad_payment', 'That is not a payment id.');
  const pi = await stripe.paymentIntents.retrieve(paymentIntentId);
  if (!pi.payment_method_types?.includes('card_present')) {
    throw new ConsoleError('not_in_person', 'Only card-reader payments can be refunded here. Refund online payments in the Stripe dashboard.');
  }
  if (pi.status === 'requires_capture') throw new ConsoleError('not_captured', 'This payment is authorized but not captured yet, so there is nothing to refund.');
  if (pi.status !== 'succeeded') throw new ConsoleError('not_approved', 'This payment was not approved, so there is nothing to refund.');
  const earlier = (await stripe.refunds.list({ payment_intent: pi.id, limit: 100 })).data;
  if (earlier.some((r) => r.status === 'pending' || r.status === 'requires_action')) {
    throw new ConsoleError('refund_pending', 'A refund for this payment is still pending. Wait for it to finish.');
  }
  const refunded = earlier.filter((r) => r.status === 'succeeded').reduce((sum, r) => sum + r.amount, 0);
  if (refunded >= pi.amount_received) throw new ConsoleError('already_refunded', 'This payment is already refunded.');
  // The key counts earlier refunds: a double tap sends one refund, a retry after a failure sends a new one.
  const refund = await stripe.refunds.create(
    { payment_intent: pi.id, metadata: { tcl_source: 'console' } },
    { idempotencyKey: `tcl-refund-${pi.id}-${earlier.length}` },
  );
  return { paymentIntent: pi.id, refund: refund.id, status: refund.status ?? 'pending', amountText: formatAmount(pi.amount_received - refunded, pi.currency) };
}

const PAYMENT_OUTCOME: Record<string, ResultView['outcome']> = {
  'payment_intent.succeeded': 'approved',
  'payment_intent.amount_capturable_updated': 'authorized',
  'payment_intent.payment_failed': 'declined',
  'payment_intent.canceled': 'canceled',
};

const REFUND_OUTCOME: Record<string, ResultView['outcome']> = {
  succeeded: 'refunded',
  pending: 'refund_pending',
  requires_action: 'refund_pending',
  failed: 'refund_failed',
  canceled: 'refund_failed',
};

/**
 * Last in-person payment and refund results in the sandbox, newest first. Read from events: no database.
 * A refund event does not say whether the payment was in person, so a refund row shows only when its
 * payment is also in this window of events.
 */
export async function recentResults(stripe: Stripe, limit = 20): Promise<ResultView[]> {
  const events = await stripe.events.list({
    limit: Math.min(limit * 3, 100),
    types: [...Object.keys(PAYMENT_OUTCOME), 'refund.created', 'refund.updated', 'refund.failed'],
  });
  const inPerson = new Set(events.data
    .filter((e) => e.type in PAYMENT_OUTCOME && (e.data.object as Stripe.PaymentIntent).payment_method_types?.includes('card_present'))
    .map((e) => (e.data.object as Stripe.PaymentIntent).id));
  const seenRefunds = new Set<string>();
  const out: ResultView[] = [];
  for (const e of events.data) {
    const at = new Date(e.created * 1000).toISOString();
    if (e.type in PAYMENT_OUTCOME) {
      const pi = e.data.object as Stripe.PaymentIntent;
      if (!inPerson.has(pi.id)) continue;
      out.push({
        at,
        paymentIntent: pi.id,
        refundId: null,
        amountText: formatAmount(pi.amount, pi.currency),
        outcome: PAYMENT_OUTCOME[e.type],
        code: pi.last_payment_error?.code ?? null,
        declineCode: pi.last_payment_error?.decline_code ?? null,
        description: pi.description ?? null,
      });
    } else {
      const refund = e.data.object as Stripe.Refund;
      const piId = typeof refund.payment_intent === 'string' ? refund.payment_intent : refund.payment_intent?.id;
      // Newest event first, so the first one seen is the refund's latest status.
      if (!piId || !inPerson.has(piId) || seenRefunds.has(refund.id)) continue;
      seenRefunds.add(refund.id);
      out.push({
        at,
        paymentIntent: piId,
        refundId: refund.id,
        amountText: formatAmount(refund.amount, refund.currency),
        outcome: REFUND_OUTCOME[refund.status ?? 'pending'] ?? 'refund_pending',
        code: refund.failure_reason ?? null,
        declineCode: null,
        description: null,
      });
    }
    if (out.length >= limit) break;
  }
  return out;
}
