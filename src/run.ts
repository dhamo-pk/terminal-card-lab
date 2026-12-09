/**
 * Runs one scenario end to end on a reader:
 *   PaymentIntent (card_present) -> hand to reader -> card presented
 *   (simulated: test helper, physical: a human taps) -> wait -> inspect -> optional refund.
 */
import type Stripe from 'stripe';
import { amountFor, type Scenario } from './scenarios.ts';
import { evaluate, type Actual, type Verdict } from './evaluate.ts';
import { isSimulated, waitForAction, realSleep, liveReader, type Sleep } from './reader.ts';
import { formatAmount } from './stripe.ts';
import { waitForRefund } from './refund.ts';
import { inFlightPayment, busyMessage, ReaderBusyError } from './inflight.ts';

export interface RunOptions {
  reader: Stripe.Terminal.Reader;
  currency: string;
  /** Base amount in minor units; amount-driven scenarios replace the last two digits. */
  baseAmount?: number;
  physicalTimeoutMs?: number;
  simulatedTimeoutMs?: number;
  /** How long to keep polling a refund that is expected to fail asynchronously. */
  refundTimeoutMs?: number;
  sleep?: Sleep;
  log?: (line: string) => void;
  /** Replace a payment another app already sent to the reader. Off by default. */
  takeOver?: boolean;
}

export interface RunResult {
  scenario: string;
  reader: string;
  paymentIntent: string;
  amount: number;
  currency: string;
  actual: Actual;
  verdict: Verdict;
  durationMs: number;
}

export async function runScenario(stripe: Stripe, scenario: Scenario, opts: RunOptions): Promise<RunResult> {
  const log = opts.log ?? (() => {});
  const sleep = opts.sleep ?? realSleep;
  const simulated = isSimulated(opts.reader);
  const started = Date.now();

  if (scenario.driver === 'card' && !simulated) {
    throw new Error(`Scenario "${scenario.name}" picks a test card number, which only a simulated reader can present. On a physical reader use the amount-driven set: tcl run --set physical`);
  }

  // 0. Never push another app's payment off the reader (re-read: it may have changed).
  const current = await inFlightPayment(stripe, liveReader(await stripe.terminal.readers.retrieve(opts.reader.id)));
  if (current && !current.ours && !opts.takeOver) throw new ReaderBusyError(busyMessage(opts.reader, current.paymentIntent));

  const amount = amountFor(scenario, opts.baseAmount ?? 1000);
  log(`${scenario.name}: ${scenario.description}`);

  // 1. PaymentIntent for in-person payment. Terminal is the one case where Stripe
  //    wants payment_method_types set explicitly.
  const pi = await stripe.paymentIntents.create({
    amount,
    currency: opts.currency,
    payment_method_types: ['card_present'],
    capture_method: 'automatic',
    description: `terminal-card-lab ${scenario.name}`,
    metadata: { tcl_scenario: scenario.name },
  });
  log(`  payment intent ${pi.id} for ${formatAmount(amount, opts.currency)}`);

  // 2. Hand it to the reader. The reader now shows the amount and waits for a card.
  await stripe.terminal.readers.processPaymentIntent(opts.reader.id, { payment_intent: pi.id });

  // 3. Present the card.
  if (simulated) {
    const params: NonNullable<Parameters<Stripe["testHelpers"]["terminal"]["readers"]["presentPaymentMethod"]>[1]> = { type: 'card_present' };
    if (scenario.card) params.card_present = { number: scenario.card };
    await stripe.testHelpers.terminal.readers.presentPaymentMethod(opts.reader.id, params);
    log(`  presented ${scenario.card ? `test card ${scenario.card}` : 'default test card'} on the simulated reader`);
  } else {
    log(`  >>> tap or insert the physical test card on "${opts.reader.label}" now (amount ${formatAmount(amount, opts.currency)}${scenario.interactive ? ', then follow the PIN prompt' : ''})`);
  }

  // 4. Wait for the reader to finish.
  const timeoutMs = simulated ? (opts.simulatedTimeoutMs ?? 30_000) : (opts.physicalTimeoutMs ?? 120_000);
  const done = await waitForAction(stripe.terminal.readers, opts.reader.id, { timeoutMs, sleep });
  const action = done.action;

  // 5. Inspect the PaymentIntent and its charge.
  const final = await stripe.paymentIntents.retrieve(pi.id, { expand: ['latest_charge'] });
  const charge = typeof final.latest_charge === 'object' ? final.latest_charge : null;
  const actual: Actual = {
    status: final.status,
    code: final.last_payment_error?.code ?? null,
    declineCode: final.last_payment_error?.decline_code ?? null,
    cvm: charge?.payment_method_details?.card_present?.receipt?.cardholder_verification_method ?? null,
    readerFailureCode: action?.failure_code ?? null,
    readerFailureMessage: action?.failure_message ?? null,
  };

  // 6. Optional refund check.
  if (scenario.expected.refundStatus && charge) {
    const refund = await stripe.refunds.create({ payment_intent: pi.id });
    log(`  refund ${refund.id} created, waiting for it to settle (can take about 2 minutes)`);
    const settled = await waitForRefund(stripe.refunds, refund.id, {
      expect: scenario.expected.refundStatus,
      timeoutMs: opts.refundTimeoutMs ?? 180_000,
      sleep,
    });
    actual.refundStatus = settled.status;
    log(`  refund ${refund.id}: ${settled.status}${settled.failure_reason ? ` (${settled.failure_reason})` : ''}`);
  }

  const verdict = evaluate(scenario.expected, actual);
  log(`  ${verdict.pass ? 'PASS' : 'FAIL'}  status=${actual.status}${actual.code ? ` code=${actual.code}` : ''}${actual.declineCode ? ` decline=${actual.declineCode}` : ''}`);
  for (const d of verdict.diffs) log(`    - ${d}`);

  return {
    scenario: scenario.name,
    reader: opts.reader.id,
    paymentIntent: pi.id,
    amount,
    currency: opts.currency,
    actual,
    verdict,
    durationMs: Date.now() - started,
  };
}
