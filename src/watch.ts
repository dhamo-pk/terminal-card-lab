/**
 * Follow payments that another app (a website checkout, a POS) sends to a reader,
 * without creating or replacing anything. Optionally choose the card on a simulated reader.
 */
import type Stripe from 'stripe';
import { findScenario } from './scenarios.ts';
import { evaluate, type Verdict } from './evaluate.ts';
import { isSimulated, liveReader, waitForAction, realSleep, type Sleep } from './reader.ts';
import { inFlightPayment, predictPhysical, endingsTable } from './inflight.ts';
import { formatAmount } from './stripe.ts';

export interface Outcome {
  paymentIntent: string;
  amount: number;
  currency: string;
  status: string;
  code: string | null;
  declineCode: string | null;
  /** Physical reader: the outcome the amount ending predicts, and whether Stripe agreed. */
  predicted: string | null;
  verdict: Verdict | null;
}

interface Opts { sleep?: Sleep; now?: () => number; log?: (line: string) => void; timeoutMs?: number }

async function outcomeOf(stripe: Stripe, piId: string): Promise<Pick<Outcome, 'status' | 'code' | 'declineCode'>> {
  const pi = await stripe.paymentIntents.retrieve(piId);
  return { status: pi.status, code: pi.last_payment_error?.code ?? null, declineCode: pi.last_payment_error?.decline_code ?? null };
}

/** Wait until the reader starts a payment, report it, wait for it to finish, report the result. */
export async function watchOnce(stripe: Stripe, readerId: string, opts: Opts = {}): Promise<Outcome> {
  const log = opts.log ?? (() => {});
  const sleep = opts.sleep ?? realSleep;
  let reader = liveReader(await stripe.terminal.readers.retrieve(readerId));
  let current = await inFlightPayment(stripe, reader);
  while (!current) {
    await sleep(1000);
    reader = liveReader(await stripe.terminal.readers.retrieve(readerId));
    current = await inFlightPayment(stripe, reader);
  }

  const pi = await stripe.paymentIntents.retrieve(current.paymentIntent);
  log(`payment ${pi.id}  ${formatAmount(pi.amount, pi.currency)}  from ${current.ours ? 'this tool' : 'another app'}`);

  const simulated = isSimulated(reader);
  const predicted = simulated ? null : predictPhysical(pi.amount, pi.currency);
  if (simulated) {
    log(`  simulated reader: choose the card in another terminal, for example`);
    log(`    pnpm tcl present approved --reader ${readerId}`);
    log(`    pnpm tcl present declined --reader ${readerId}     (also: expired, insufficient_funds, lost_card, ...)`);
  } else if (predicted) {
    log(`  physical test card: amount ends in .${predicted.amountEnding}, expect "${predicted.description.replace('Physical test card, ', '')}". Tap the card now.`);
  } else {
    log(`  physical test card: amount ending .${String(pi.amount % 100).padStart(2, '0')} has no documented outcome. To steer the result, the checkout amount must end in:\n${endingsTable()}`);
  }

  await waitForAction(stripe.terminal.readers, readerId, { timeoutMs: opts.timeoutMs ?? 600_000, sleep, now: opts.now });
  const result = await outcomeOf(stripe, pi.id);
  const verdict = predicted ? evaluate(predicted.expected, result) : null;
  log(`  result: ${result.status}${result.code ? ` code=${result.code}` : ''}${result.declineCode ? ` decline=${result.declineCode}` : ''}` +
    (verdict ? `   ${verdict.pass ? 'PASS (matches the amount ending)' : `FAIL: ${verdict.diffs.join('; ')}`}` : ''));
  return { paymentIntent: pi.id, amount: pi.amount, currency: pi.currency, ...result, predicted: predicted?.name ?? null, verdict };
}

/**
 * Simulated reader only: present the chosen scenario's card to whatever payment is
 * already waiting on the reader (for example one a website sent), then report.
 */
export async function presentOnWaiting(stripe: Stripe, readerId: string, scenarioName: string, opts: Opts = {}): Promise<Outcome> {
  const log = opts.log ?? (() => {});
  const scenario = findScenario(scenarioName);
  const reader = liveReader(await stripe.terminal.readers.retrieve(readerId));
  if (!isSimulated(reader)) {
    throw new Error(`Reader ${readerId} is physical. Stripe can only choose the card on a simulated reader. On a physical reader the outcome comes from the amount ending:\n${endingsTable()}`);
  }
  if (scenario.driver !== 'card') {
    throw new Error(`"${scenario.name}" works by amount, and the waiting payment's amount is already set. Pick a card scenario: tcl scenarios`);
  }
  const current = await inFlightPayment(stripe, reader);
  if (!current) throw new Error(`Reader ${readerId} has no payment waiting. Start the checkout first, then run present.`);

  const pi = await stripe.paymentIntents.retrieve(current.paymentIntent);
  log(`payment ${pi.id}  ${formatAmount(pi.amount, pi.currency)}: presenting ${scenario.name} (card ${scenario.card})`);
  await stripe.testHelpers.terminal.readers.presentPaymentMethod(readerId, { type: 'card_present', card_present: { number: scenario.card! } });
  await waitForAction(stripe.terminal.readers, readerId, { timeoutMs: opts.timeoutMs ?? 30_000, sleep: opts.sleep, now: opts.now });
  const result = await outcomeOf(stripe, pi.id);
  // Refund expectations do not apply here: the other app owns the payment.
  const { refundStatus: _skip, ...expected } = scenario.expected;
  const verdict = evaluate(expected, result);
  log(`  result: ${result.status}${result.code ? ` code=${result.code}` : ''}${result.declineCode ? ` decline=${result.declineCode}` : ''}   ${verdict.pass ? 'PASS' : `FAIL: ${verdict.diffs.join('; ')}`}`);
  return { paymentIntent: pi.id, amount: pi.amount, currency: pi.currency, ...result, predicted: scenario.name, verdict };
}
