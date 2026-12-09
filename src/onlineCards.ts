/**
 * Stripe's online (card-not-present) test cards, for testing Payment Links and Checkout.
 * They work on any sandbox checkout page: any future expiry, any CVC, any other values.
 *
 * Source: https://docs.stripe.com/testing (read 2026-10-14)
 */

export interface OnlineCard {
  number: string;
  label: string;
  /** What the checkout page should show or do. */
  result: string;
  kind: 'success' | 'auth' | 'decline' | 'fraud' | 'after';
}

export interface OnlineCardGroup {
  title: string;
  cards: OnlineCard[];
}

export const ONLINE_CARD_RULES = [
  'Expiry: any future date, for example 12/34.',
  'CVC: any 3 digits (4 digits for American Express).',
  'Name, postcode and other fields: any value.',
  'Sandbox only. These numbers are refused on live checkout pages.',
];

export const ONLINE_CARD_GROUPS: OnlineCardGroup[] = [
  {
    title: 'Approved',
    cards: [
      { number: '4242424242424242', label: 'Visa', result: 'Payment succeeds', kind: 'success' },
      { number: '4000002080000001', label: 'Visa (Denmark)', result: 'Payment succeeds', kind: 'success' },
      { number: '4000056655665556', label: 'Visa debit', result: 'Payment succeeds', kind: 'success' },
      { number: '5555555555554444', label: 'Mastercard', result: 'Payment succeeds', kind: 'success' },
      { number: '2223003122003222', label: 'Mastercard (2-series)', result: 'Payment succeeds', kind: 'success' },
      { number: '378282246310005', label: 'American Express', result: 'Payment succeeds (4-digit CVC)', kind: 'success' },
    ],
  },
  {
    title: '3D Secure',
    cards: [
      { number: '4000002760003184', label: 'Always authenticate', result: 'Asks for 3D Secure every time; succeeds after you approve it', kind: 'auth' },
      { number: '4000002500003155', label: 'Authenticate unless set up', result: 'Asks for 3D Secure; succeeds after you approve it', kind: 'auth' },
      { number: '4000000032200000', label: 'Frictionless', result: 'Authenticates without a prompt; succeeds', kind: 'auth' },
      { number: '4000008400001629', label: '3D Secure, then declined', result: 'Asks for 3D Secure, then declines (card_declined)', kind: 'decline' },
      { number: '4000008260003178', label: '3D Secure, insufficient funds', result: 'Asks for 3D Secure, then declines (insufficient_funds)', kind: 'decline' },
    ],
  },
  {
    title: 'Declined',
    cards: [
      { number: '4000000000000002', label: 'Generic decline', result: 'Declined: card_declined (generic_decline)', kind: 'decline' },
      { number: '4000000000009995', label: 'Insufficient funds', result: 'Declined: insufficient_funds', kind: 'decline' },
      { number: '4000000000009987', label: 'Lost card', result: 'Declined: lost_card', kind: 'decline' },
      { number: '4000000000009979', label: 'Stolen card', result: 'Declined: stolen_card', kind: 'decline' },
      { number: '4000000000000069', label: 'Expired card', result: 'Declined: expired_card', kind: 'decline' },
      { number: '4000000000000127', label: 'Incorrect CVC', result: 'Declined: incorrect_cvc', kind: 'decline' },
      { number: '4000000000000119', label: 'Processing error', result: 'Declined: processing_error', kind: 'decline' },
      { number: '4000000000006975', label: 'Velocity limit', result: 'Declined: card_velocity_exceeded', kind: 'decline' },
      { number: '4242424242424241', label: 'Incorrect number', result: 'Rejected on the form: incorrect_number', kind: 'decline' },
    ],
  },
  {
    title: 'Fraud checks (Radar)',
    cards: [
      { number: '4100000000000019', label: 'Always blocked', result: 'Blocked by Radar (highest risk)', kind: 'fraud' },
      { number: '4000000000004954', label: 'Highest risk', result: 'May be blocked, depending on Radar settings', kind: 'fraud' },
      { number: '4000000000009235', label: 'Elevated risk', result: 'May be queued for review', kind: 'fraud' },
      { number: '4000000000000101', label: 'CVC check fails', result: 'CVC check fails when a CVC is entered', kind: 'fraud' },
      { number: '4000000000000036', label: 'Postcode check fails', result: 'Postcode check fails when a postcode is entered', kind: 'fraud' },
    ],
  },
  {
    title: 'After payment: refunds and disputes',
    cards: [
      { number: '4000000000007726', label: 'Refund stays pending', result: 'Payment succeeds; a refund stays pending', kind: 'after' },
      { number: '4000000000005126', label: 'Refund fails', result: 'Payment succeeds; a refund first succeeds, then fails', kind: 'after' },
      { number: '4000000000000259', label: 'Dispute: fraudulent', result: 'Payment succeeds, then is disputed as fraudulent', kind: 'after' },
      { number: '4000000000002685', label: 'Dispute: not received', result: 'Payment succeeds, then is disputed as product not received', kind: 'after' },
      { number: '4000000000001976', label: 'Dispute: inquiry', result: 'Payment succeeds, then gets a dispute inquiry', kind: 'after' },
      { number: '4000000000005423', label: 'Early fraud warning', result: 'Payment succeeds, then gets an early fraud warning', kind: 'after' },
    ],
  },
];

/** Luhn checksum; Stripe's "incorrect number" card is the one deliberate failure. */
export function luhnValid(number: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = number.length - 1; i >= 0; i--) {
    let d = number.charCodeAt(i) - 48;
    if (d < 0 || d > 9) return false;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return number.length >= 12 && sum % 10 === 0;
}
