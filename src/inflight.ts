/**
 * Working with a payment that ANOTHER app (for example a website checkout) already sent
 * to a reader. The tool must never replace it: processPaymentIntent on a busy reader
 * swaps the payment out, and the other app then sees its payment vanish.
 */
import type Stripe from 'stripe';
import { SCENARIOS, type Scenario } from './scenarios.ts';

export interface InFlight {
  paymentIntent: string;
  /** True when this tool created the payment (metadata tcl_scenario). */
  ours: boolean;
}

/** The payment the reader is currently waiting on, if any. */
export async function inFlightPayment(
  stripe: Pick<Stripe, 'paymentIntents'>,
  reader: Stripe.Terminal.Reader,
): Promise<InFlight | null> {
  const action = reader.action;
  if (!action || action.status !== 'in_progress' || action.type !== 'process_payment_intent') return null;
  const ref = action.process_payment_intent?.payment_intent;
  const id = typeof ref === 'string' ? ref : ref?.id;
  if (!id) return null;
  const pi = await stripe.paymentIntents.retrieve(id);
  return { paymentIntent: id, ours: Boolean(pi.metadata?.tcl_scenario) };
}

export class ReaderBusyError extends Error {}

export function busyMessage(reader: Stripe.Terminal.Reader, pi: string): string {
  return `Reader ${reader.id} is busy with payment ${pi}, which another app sent (for example a website checkout). ` +
    `Running a scenario would replace it. Use "tcl watch --reader ${reader.id}" to follow that payment instead, ` +
    `or pass --take-over to replace it on purpose.`;
}

/**
 * The outcome the physical test card will produce for an amount, from its last two digits.
 * Returns null when the ending is not one Stripe documents.
 */
export function predictPhysical(amountMinor: number, currency: string): Scenario | null {
  // Zero-decimal currencies too: Stripe reads the rightmost two digits (105 JPY = generic decline).
  void currency;
  const ending = String(amountMinor % 100).padStart(2, '0');
  return SCENARIOS.find((s) => s.driver === 'amount' && s.amountEnding === ending) ?? null;
}

/** Amount endings that produce each outcome, for telling the user how to steer a checkout. */
export function endingsTable(): string {
  return SCENARIOS.filter((s) => s.driver === 'amount')
    .map((s) => `    .${s.amountEnding}  ${s.description.replace('Physical test card, ', '')}`)
    .join('\n');
}
