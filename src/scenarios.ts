/**
 * Scenario catalogue.
 *
 * Two kinds of driver, matching how Stripe lets you force outcomes in a sandbox:
 *
 * - `card`   Pick a test card number. Only a SIMULATED reader can do this, because
 *            the tool presents the card through the test_helpers API.
 * - `amount` Pick an amount whose last two digits encode the outcome. Works with the
 *            PHYSICAL Stripe test card on a real reader, and also on a simulated reader.
 *
 * Source: https://docs.stripe.com/terminal/references/testing
 */

export type Driver = 'card' | 'amount';

export interface Expected {
  /** PaymentIntent status after the reader finishes. */
  status: 'succeeded' | 'requires_payment_method';
  /** last_payment_error.code, e.g. card_declined, expired_card. */
  code?: string;
  /** last_payment_error.decline_code, e.g. insufficient_funds. */
  declineCode?: string;
  /** charge.payment_method_details.card_present.receipt.cardholder_verification_method */
  cvm?: string;
  /** A refund is attempted after success and this is its final status. */
  refundStatus?: 'succeeded' | 'failed';
}

export interface Scenario {
  name: string;
  driver: Driver;
  /** Test card number (driver card). */
  card?: string;
  /** Last two digits of the amount (driver amount). */
  amountEnding?: string;
  description: string;
  expected: Expected;
  /** Needs a person at the reader (PIN entry). */
  interactive?: boolean;
}

const declined = (declineCode?: string): Expected => ({
  status: 'requires_payment_method',
  code: 'card_declined',
  ...(declineCode ? { declineCode } : {}),
});

export const SCENARIOS: Scenario[] = [
  // ---- card-driven: simulated reader only --------------------------------
  { name: 'approved', driver: 'card', card: '4242424242424242', description: 'Visa, approved', expected: { status: 'succeeded' } },
  { name: 'approved_visa_debit', driver: 'card', card: '4000056655665556', description: 'Visa debit, approved', expected: { status: 'succeeded' } },
  { name: 'approved_mastercard', driver: 'card', card: '5555555555554444', description: 'Mastercard, approved', expected: { status: 'succeeded' } },
  { name: 'approved_amex', driver: 'card', card: '378282246310005', description: 'American Express, approved', expected: { status: 'succeeded' } },
  { name: 'offline_pin', driver: 'card', card: '4001007020000002', description: 'Approved after offline PIN', expected: { status: 'succeeded', cvm: 'offline_pin' } },
  { name: 'online_pin', driver: 'card', card: '4001000360000005', description: 'Approved after online PIN', expected: { status: 'succeeded', cvm: 'online_pin' } },
  { name: 'declined', driver: 'card', card: '4000000000000002', description: 'Generic decline', expected: declined() },
  { name: 'insufficient_funds', driver: 'card', card: '4000000000009995', description: 'Declined: insufficient funds', expected: declined('insufficient_funds') },
  { name: 'lost_card', driver: 'card', card: '4000000000009987', description: 'Declined: lost card', expected: declined('lost_card') },
  { name: 'stolen_card', driver: 'card', card: '4000000000009979', description: 'Declined: stolen card', expected: declined('stolen_card') },
  { name: 'expired', driver: 'card', card: '4000000000000069', description: 'Declined: expired card', expected: { status: 'requires_payment_method', code: 'expired_card' } },
  { name: 'processing_error', driver: 'card', card: '4000000000000119', description: 'Declined: processing error', expected: { status: 'requires_payment_method', code: 'processing_error' } },
  { name: 'refund_fail', driver: 'card', card: '4000000000005126', description: 'Approved, but the later refund fails', expected: { status: 'succeeded', refundStatus: 'failed' } },

  // ---- amount-driven: physical test card on a real reader (or simulated) ---
  { name: 'phys_approved', driver: 'amount', amountEnding: '00', description: 'Physical test card, approved', expected: { status: 'succeeded' } },
  { name: 'phys_call_issuer', driver: 'amount', amountEnding: '01', description: 'Physical test card, declined: call issuer', expected: declined('call_issuer') },
  { name: 'phys_offline_pin_required', driver: 'amount', amountEnding: '02', description: 'Physical test card, offline PIN prompt (enter 1234)', expected: { status: 'succeeded' }, interactive: true },
  { name: 'phys_pin_required', driver: 'amount', amountEnding: '03', description: 'Physical test card, PIN prompt (any 4 digits)', expected: { status: 'succeeded' }, interactive: true },
  { name: 'phys_generic_decline', driver: 'amount', amountEnding: '05', description: 'Physical test card, declined: generic', expected: declined('generic_decline') },
  { name: 'phys_incorrect_pin', driver: 'amount', amountEnding: '55', description: 'Physical test card, declined: incorrect PIN', expected: declined('incorrect_pin') },
  { name: 'phys_withdrawal_limit', driver: 'amount', amountEnding: '65', description: 'Physical test card, declined: withdrawal count limit', expected: declined('withdrawal_count_limit_exceeded') },
  { name: 'phys_pin_try_exceeded', driver: 'amount', amountEnding: '75', description: 'Physical test card, declined: PIN tries exceeded', expected: declined('pin_try_exceeded') },
];

export const SETS: Record<string, string[]> = {
  all: SCENARIOS.map((s) => s.name),
  simulated: SCENARIOS.filter((s) => s.driver === 'card').map((s) => s.name),
  physical: SCENARIOS.filter((s) => s.driver === 'amount').map((s) => s.name),
  /** Physical scenarios that need nobody at the reader beyond tapping. */
  physical_auto: SCENARIOS.filter((s) => s.driver === 'amount' && !s.interactive).map((s) => s.name),
  declines: SCENARIOS.filter((s) => s.expected.status === 'requires_payment_method').map((s) => s.name),
};

export function findScenario(name: string): Scenario {
  const s = SCENARIOS.find((x) => x.name === name);
  if (!s) throw new Error(`Unknown scenario "${name}". Run: tcl scenarios`);
  return s;
}

/** Resolve "a,b,c", a set name, or a mix, into scenarios. Order preserved, duplicates dropped. */
export function resolveSelection(selection: string): Scenario[] {
  const names = new Set<string>();
  for (const token of selection.split(',').map((t) => t.trim()).filter(Boolean)) {
    const set = SETS[token];
    if (set) set.forEach((n) => names.add(n));
    else names.add(findScenario(token).name);
  }
  return [...names].map(findScenario);
}

/**
 * Amount in minor units for a scenario. `base` is the minor-unit amount whose last two
 * digits get replaced for amount-driven scenarios (e.g. 1000 -> 1005 for ending "05").
 * For zero-decimal currencies Stripe reads the rightmost two digits the same way.
 */
export function amountFor(scenario: Scenario, base = 1000): number {
  if (scenario.driver !== 'amount') return base;
  const ending = scenario.amountEnding ?? '00';
  return Math.floor(base / 100) * 100 + Number(ending);
}
