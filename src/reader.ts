/**
 * Terminal location and reader helpers.
 */
import type Stripe from 'stripe';

export const LAB_LABEL = 'tcl-simulated';
export const LAB_LOCATION = 'tcl-lab';

export function isSimulated(reader: Stripe.Terminal.Reader): boolean {
  return reader.device_type.startsWith('simulated_');
}

/** Find or create the lab location. Address is only a placeholder Stripe requires. */
export async function ensureLocation(stripe: Stripe, country: string): Promise<Stripe.Terminal.Location> {
  const existing = await stripe.terminal.locations.list({ limit: 100 });
  const found = existing.data.find((l) => l.display_name === LAB_LOCATION);
  if (found) return found;
  return stripe.terminal.locations.create({
    display_name: LAB_LOCATION,
    address: { line1: '1 Test Street', city: 'Testville', postal_code: '1000', country },
  });
}

/** Find or create a simulated WisePOS E reader in the lab location. */
export async function ensureSimulatedReader(stripe: Stripe, location: string): Promise<Stripe.Terminal.Reader> {
  const readers = await stripe.terminal.readers.list({ location, limit: 100 });
  const found = readers.data.find((r) => r.label === LAB_LABEL && isSimulated(r));
  if (found) return found;
  return stripe.terminal.readers.create({ registration_code: 'simulated-wpe', label: LAB_LABEL, location });
}

export async function resolveReader(stripe: Stripe, id?: string): Promise<Stripe.Terminal.Reader> {
  const readerId = id ?? process.env.TCL_READER;
  if (!readerId) throw new Error('No reader. Pass --reader tmr_... or set TCL_READER. Run "tcl setup" to create a simulated one.');
  return liveReader(await stripe.terminal.readers.retrieve(readerId));
}

/** retrieve() is typed Reader | DeletedReader; a deleted reader is a usage error. */
export function liveReader(r: Stripe.Terminal.Reader | Stripe.Terminal.DeletedReader): Stripe.Terminal.Reader {
  if ('deleted' in r && r.deleted) throw new Error(`Reader ${r.id} has been deleted.`);
  return r as Stripe.Terminal.Reader;
}

export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The subset of a reader the poller needs, so tests can fake it. */
export interface ReaderPoller {
  retrieve(id: string): Promise<Stripe.Terminal.Reader | Stripe.Terminal.DeletedReader>;
}

/**
 * Poll the reader until its current action finishes.
 * Returns the reader with action.status in {succeeded, failed}, or throws on timeout.
 */
export async function waitForAction(
  readers: ReaderPoller,
  readerId: string,
  opts: { timeoutMs: number; intervalMs?: number; sleep?: Sleep; now?: () => number; onTick?: (r: Stripe.Terminal.Reader) => void },
): Promise<Stripe.Terminal.Reader> {
  const interval = opts.intervalMs ?? 1000;
  const sleep = opts.sleep ?? realSleep;
  const now = opts.now ?? Date.now;
  const deadline = now() + opts.timeoutMs;
  for (;;) {
    const reader = liveReader(await readers.retrieve(readerId));
    const status = reader.action?.status;
    opts.onTick?.(reader);
    if (status === 'succeeded' || status === 'failed') return reader;
    if (now() >= deadline) throw new Error(`Timed out after ${opts.timeoutMs / 1000}s waiting for reader ${readerId} (action status: ${status ?? 'none'})`);
    await sleep(interval);
  }
}
