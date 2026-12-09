#!/usr/bin/env node
/**
 * tcl: terminal-card-lab command line.
 *
 *   tcl scenarios                       list scenarios and sets
 *   tcl setup                           create the lab location and a simulated reader
 *   tcl readers                         list readers in the account
 *   tcl run --set simulated             run a set (all | simulated | physical | physical_auto | declines)
 *   tcl run --scenario expired,declined run named scenarios
 *   tcl run ... --reader tmr_xxx        pick the reader (or TCL_READER)
 *   tcl refund pi_xxx                   refund an approved card-reader payment
 */
import { parseArgs } from 'node:util';
import { mkdirSync, writeFileSync } from 'node:fs';
import { SCENARIOS, SETS, resolveSelection } from './scenarios.ts';
import { makeStripe, accountDefaults, formatAmount } from './stripe.ts';
import { ensureLocation, ensureSimulatedReader, resolveReader, isSimulated } from './reader.ts';
import { runScenario, type RunResult } from './run.ts';
import { ReaderBusyError } from './inflight.ts';
import { watchOnce, presentOnWaiting } from './watch.ts';
import { refundPayment } from './console.ts';
import { waitForRefund } from './refund.ts';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    reader: { type: 'string' },
    scenario: { type: 'string' },
    set: { type: 'string' },
    amount: { type: 'string', default: '1000' },
    'no-report': { type: 'boolean', default: false },
    'take-over': { type: 'boolean', default: false },
    once: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

// --help always wins, so it can never run a command by accident.
const command = values.help ? 'help' : (positionals[0] ?? 'help');

function usage(): void {
  console.log(`terminal-card-lab

  tcl scenarios                          list scenarios and sets
  tcl setup                              create lab location + simulated reader (sandbox)
  tcl readers                            list readers
  tcl run --set <set> [--reader tmr_x]   run a set: ${Object.keys(SETS).join(' | ')}
  tcl run --scenario a,b [--reader ...]  run named scenarios
      --amount <minor units>             base amount (default 1000 = 10.00)
      --no-report                        skip writing reports/<timestamp>.json
      --take-over                        replace a payment another app already sent (off by default)

  Testing another app's checkout (the tool creates nothing):
  tcl watch --reader tmr_x [--once]      follow payments the app sends; on a physical reader,
                                         says which outcome the amount ending will give
  tcl present <scenario> --reader tmr_x  simulated reader: approve/decline the waiting payment
  tcl refund <pi_...>                    refund an approved card-reader payment, wait for the result

Environment: STRIPE_API_KEY (sandbox restricted key), TCL_READER, TCL_CURRENCY, TCL_COUNTRY, TCL_PHYSICAL_TIMEOUT.`);
}

async function main(): Promise<number> {
  switch (command) {
    case 'help':
      usage();
      return 0;

    case 'scenarios': {
      console.log('Scenarios\n');
      for (const s of SCENARIOS) {
        const via = s.driver === 'card' ? `card ${s.card}` : `amount ending ${s.amountEnding}`;
        console.log(`  ${s.name.padEnd(28)} ${s.driver.padEnd(7)} ${via.padEnd(24)} ${s.description}`);
      }
      console.log('\nSets\n');
      for (const [name, members] of Object.entries(SETS)) console.log(`  ${name.padEnd(16)} ${members.length} scenarios`);
      return 0;
    }

    case 'setup': {
      const stripe = makeStripe();
      const { country, currency } = await accountDefaults(stripe);
      const location = await ensureLocation(stripe, country);
      const reader = await ensureSimulatedReader(stripe, location.id);
      console.log(`location  ${location.id}  (${location.display_name}, ${country})`);
      console.log(`reader    ${reader.id}  (${reader.device_type}, ${reader.status})`);
      console.log(`currency  ${currency}`);
      console.log(`\nNext, run these two commands:\n  export TCL_READER=${reader.id}\n  pnpm tcl run --set simulated`);
      return 0;
    }

    case 'readers': {
      const stripe = makeStripe();
      const readers = await stripe.terminal.readers.list({ limit: 100 });
      if (readers.data.length === 0) console.log('No readers. Run "tcl setup" for a simulated one, or register a physical reader in the Dashboard.');
      for (const r of readers.data) {
        const a = r.action;
        const pi = a?.type === 'process_payment_intent' ? a.process_payment_intent?.payment_intent : null;
        const busy = a?.status === 'in_progress' ? `  BUSY: payment ${typeof pi === 'string' ? pi : pi?.id ?? ''} waiting` : '';
        console.log(`  ${r.id}  ${(r.status ?? "unknown").padEnd(8)} ${r.device_type.padEnd(22)} ${r.label}${isSimulated(r) ? '  [simulated]' : ''}${busy}`);
      }
      return 0;
    }

    case 'run': {
      const selection = values.scenario ?? values.set;
      if (!selection) {
        console.error('Pick scenarios: --set <name> or --scenario a,b');
        return 2;
      }
      const scenarios = resolveSelection(selection);
      const stripe = makeStripe();
      const { currency } = await accountDefaults(stripe);
      const reader = await resolveReader(stripe, values.reader);
      const baseAmount = Number(values.amount);
      const physicalTimeoutMs = Number(process.env.TCL_PHYSICAL_TIMEOUT ?? '120') * 1000;

      console.log(`Reader ${reader.id} (${reader.device_type}, ${reader.status}${isSimulated(reader) ? ', simulated' : ', physical'})`);
      console.log(`Currency ${currency}, base amount ${formatAmount(baseAmount, currency)}, ${scenarios.length} scenario(s)\n`);
      if (reader.status !== 'online') console.log('Warning: reader is not online. Physical readers must be powered on and connected.\n');

      const results: RunResult[] = [];
      for (const scenario of scenarios) {
        try {
          results.push(await runScenario(stripe, scenario, { reader, currency, baseAmount, physicalTimeoutMs, log: console.log, takeOver: values['take-over'] }));
        } catch (err) {
          if (err instanceof ReaderBusyError) {
            console.error(err.message);
            return 1;
          }
          const message = err instanceof Error ? err.message : String(err);
          console.log(`  ERROR ${message}`);
          results.push({
            scenario: scenario.name, reader: reader.id, paymentIntent: '', amount: 0, currency,
            actual: { status: 'error', readerFailureMessage: message },
            verdict: { pass: false, diffs: [message] }, durationMs: 0,
          });
        }
        console.log('');
      }

      const passed = results.filter((r) => r.verdict.pass).length;
      console.log(`Summary: ${passed}/${results.length} passed`);
      for (const r of results) console.log(`  ${r.verdict.pass ? 'PASS' : 'FAIL'}  ${r.scenario.padEnd(28)} ${r.paymentIntent}`);

      if (!values['no-report']) {
        mkdirSync('reports', { recursive: true });
        const file = `reports/${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
        writeFileSync(file, JSON.stringify({ reader: reader.id, currency, results }, null, 2));
        console.log(`\nReport: ${file}`);
      }
      return passed === results.length ? 0 : 1;
    }

    case 'watch': {
      const stripe = makeStripe();
      const reader = await resolveReader(stripe, values.reader);
      console.log(`Watching ${reader.id} (${reader.device_type}, ${isSimulated(reader) ? 'simulated' : 'physical'}). Start a checkout in the other app. Ctrl+C to stop.\n`);
      do {
        await watchOnce(stripe, reader.id, { log: console.log });
        console.log('');
      } while (!values.once);
      return 0;
    }

    case 'present': {
      const name = positionals[1];
      if (!name) {
        console.error('Usage: tcl present <scenario> --reader tmr_x   (card scenarios: tcl scenarios)');
        return 2;
      }
      const stripe = makeStripe();
      const reader = await resolveReader(stripe, values.reader);
      const out = await presentOnWaiting(stripe, reader.id, name, { log: console.log });
      return out.verdict?.pass ? 0 : 1;
    }

    case 'refund': {
      const id = positionals[1];
      if (!id) {
        console.error('Usage: tcl refund <pi_...>   (the payment id from the website, the console or tcl watch)');
        return 2;
      }
      const stripe = makeStripe();
      const out = await refundPayment(stripe, id);
      console.log(`Refund ${out.refund} for ${out.amountText}: ${out.status}`);
      const final = await waitForRefund(stripe.refunds, out.refund, { expect: 'succeeded', timeoutMs: 180_000 });
      console.log(`Final: ${final.status}${final.failure_reason ? ` (${final.failure_reason})` : ''}`);
      if (final.status === 'succeeded') {
        console.log('Card-reader refunds can still turn to failed after about 100 s (the refund-fail card does). The console\'s Recent results shows the final status.');
      }
      return final.status === 'succeeded' ? 0 : 1;
    }

    default:
      console.error(`Unknown command "${command}"\n`);
      usage();
      return 2;
  }
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  },
);
