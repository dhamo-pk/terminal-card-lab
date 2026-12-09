/** A small in-memory Stripe stand-in for console and handler tests. Records every write. */
import type Stripe from 'stripe';

export interface FakeReader {
  id: string;
  label?: string;
  device_type: string;
  status?: string;
  action?: { type: string; status: string; failure_code?: string | null; failure_message?: string | null; process_payment_intent?: { payment_intent: string } } | null;
}

export interface FakePi {
  id: string;
  amount: number;
  amount_received?: number;
  currency?: string;
  status?: string;
  created?: number;
  description?: string | null;
  metadata?: Record<string, string>;
  payment_method_types?: string[];
  last_payment_error?: { code?: string; decline_code?: string } | null;
}

export interface FakeRefund {
  id: string;
  payment_intent: string;
  amount: number;
  currency?: string;
  status: string;
  failure_reason?: string | null;
}

/** A Stripe event; `pi` for payment events, `refund` for refund events. */
export interface FakeEvent {
  type: string;
  created: number;
  pi?: FakePi;
  refund?: FakeRefund;
}

export function fakeStripe(opts: { readers?: FakeReader[]; pis?: FakePi[]; refunds?: FakeRefund[]; events?: FakeEvent[]; throwOn?: string } = {}) {
  const writes: { op: string; args: unknown[] }[] = [];
  const readers = new Map((opts.readers ?? []).map((r) => [r.id, r]));
  const pis = new Map((opts.pis ?? []).map((p) => [p.id, p]));
  const maybeThrow = (op: string) => {
    if (opts.throwOn === op) throw Object.assign(new Error('Stripe exploded'), { type: 'StripeAPIError', code: 'boom' });
  };
  const readerOut = (r: FakeReader) => ({ object: 'terminal.reader', label: r.id, status: 'online', action: null, ...r });
  const piOut = (p: FakePi) => ({ currency: 'dkk', status: 'requires_payment_method', created: 1_760_000_000, description: null, metadata: {}, payment_method_types: ['card_present'], last_payment_error: null, amount_received: p.status === 'succeeded' ? p.amount : 0, ...p });
  const refundOut = (r: FakeRefund) => ({ object: 'refund', currency: 'dkk', failure_reason: null, ...r });

  const stripe = {
    terminal: {
      readers: {
        list: async () => { maybeThrow('readers.list'); return { data: [...readers.values()].map(readerOut) }; },
        retrieve: async (id: string) => {
          maybeThrow('readers.retrieve');
          const r = readers.get(id);
          if (!r) throw Object.assign(new Error(`No such reader: '${id}'`), { type: 'StripeInvalidRequestError', code: 'resource_missing' });
          return readerOut(r);
        },
        cancelAction: async (id: string) => { writes.push({ op: 'cancelAction', args: [id] }); return readerOut(readers.get(id)!); },
        processPaymentIntent: async (...args: unknown[]) => { writes.push({ op: 'processPaymentIntent', args }); return {}; },
      },
    },
    paymentIntents: {
      retrieve: async (id: string) => piOut(pis.get(id) ?? { id, amount: 0 }),
      create: async (...args: unknown[]) => { writes.push({ op: 'paymentIntents.create', args }); return { id: 'pi_new' }; },
    },
    testHelpers: {
      terminal: {
        readers: {
          presentPaymentMethod: async (...args: unknown[]) => { writes.push({ op: 'presentPaymentMethod', args }); return {}; },
        },
      },
    },
    refunds: {
      list: async (params: { payment_intent: string }) => ({ data: (opts.refunds ?? []).filter((r) => r.payment_intent === params.payment_intent).map(refundOut) }),
      create: async (...args: unknown[]) => { writes.push({ op: 'refunds.create', args }); return refundOut({ id: 're_new', payment_intent: (args[0] as { payment_intent: string }).payment_intent, amount: 0, status: 'succeeded' }); },
      retrieve: async (id: string) => refundOut((opts.refunds ?? []).find((r) => r.id === id) ?? { id, payment_intent: 'pi_x', amount: 0, status: 'succeeded' }),
    },
    events: {
      list: async () => ({ data: (opts.events ?? []).map((e) => ({ type: e.type, created: e.created, data: { object: e.refund ? refundOut(e.refund) : piOut(e.pi!) } })) }),
    },
  } as unknown as Stripe;
  return { stripe, writes };
}

export const SIM = 'tmr_simulated01';
export const PHYS = 'tmr_physical001';

export function waitingOn(readerId: string, device: string, piId: string): FakeReader {
  return { id: readerId, device_type: device, action: { type: 'process_payment_intent', status: 'in_progress', process_payment_intent: { payment_intent: piId } } };
}
