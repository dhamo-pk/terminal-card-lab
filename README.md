# terminal-card-lab

Test a Stripe Terminal card reader against approved, declined, expired and other card
outcomes. Works with a simulated reader (no hardware) and with a physical reader plus
Stripe's physical test card. Sandbox only: live keys are refused.

## One-time setup

```sh
pnpm install
cp .env.example .env            # then paste a sandbox restricted key (rk_test_...) after STRIPE_API_KEY=
pnpm lab-setup                  # creates location "tcl-lab" + a simulated reader, prints its id
pnpm readers                    # lists every reader with its id
echo 'TCL_READER=tmr_...' >> .env   # the reader you test with most, so you can drop --reader
```

The key needs the Stripe permission template "In-person payments with Terminal", plus
Refunds write and Charges read. Without Account read, keep `TCL_COUNTRY=DK` (or your
country) in `.env`. Currency follows the country; override with `TCL_CURRENCY`.

## Commands

Every command uses `TCL_READER` from `.env`. Add `--reader tmr_...` to use another reader.

### Approve or decline a payment another app sent (website, POS)

Start the checkout in the app first, so the payment is waiting on a **simulated** reader.
Then pick the outcome:

| Command | Outcome |
|---|---|
| `pnpm approve` | Approved (Visa) |
| `pnpm decline` | Declined, `card_declined` |
| `pnpm expired` | Declined, `expired_card` |
| `pnpm insufficient-funds` | Declined, `insufficient_funds` |
| `pnpm lost-card` | Declined, `lost_card` |
| `pnpm stolen-card` | Declined, `stolen_card` |
| `pnpm processing-error` | Declined, `processing_error` |
| `pnpm offline-pin` | Approved after offline PIN |
| `pnpm online-pin` | Approved after online PIN |
| `pnpm refund-fail` | Approved, but a later refund fails (about 100 s after refunding) |

Refund an approved card-reader payment: `pnpm refund pi_...` (waits for the result).

Any other card scenario: `pnpm tcl present <scenario>` (list: `pnpm scenarios`).
The tool creates nothing here: it only presents a test card to the waiting payment.

### Follow payments on a reader

| Command | What it does |
|---|---|
| `pnpm readers` | All readers; `BUSY` marks one with a payment waiting |
| `pnpm watch` | Prints each payment the app sends and its result. On a physical reader it also says which outcome the amount will give. Creates nothing. Ctrl+C to stop |
| `pnpm watch --once` | Same, stops after one payment |

### Run the built-in test suites (the tool creates its own payments)

| Command | What it runs |
|---|---|
| `pnpm suite:simulated` | 13 card scenarios on a simulated reader, about 3 minutes (the refund-failure check waits about 2) |
| `pnpm suite:physical` | 8 amount scenarios; tap the physical test card for each, 2 need PIN `1234` |
| `pnpm suite:physical-auto` | The 6 amount scenarios that need no PIN |
| `pnpm tcl run --scenario expired,declined` | Only the named scenarios |

Suites refuse to start while another app's payment is waiting on the reader, because
replacing it makes that app cancel its payment. `--take-over` overrides this on purpose.
Each run writes `reports/<timestamp>.json` and exits 0 only when everything passed.

## Physical reader: the amount decides

A physical reader has no approve or decline switch. With Stripe's physical test card
(order it in the Dashboard under Terminal, Shop), the last two digits of the amount decide:

| Amount ends in | Result |
|---|---|
| .00 | Approved |
| .01 | Declined: call issuer |
| .02 | Offline PIN prompt, enter `1234` |
| .03 | PIN prompt, any 4 digits |
| .05 | Declined: generic |
| .55 | Declined: incorrect PIN |
| .65 | Declined: withdrawal count limit |
| .75 | Declined: PIN tries exceeded |

So a 2999.00 checkout is always approved, and 2999.05 is declined. A real bank card does
not work in a sandbox. Without the test card, point the app at a simulated reader and use
the approve and decline commands above.

Reference: https://docs.stripe.com/terminal/references/testing

## Troubleshooting

| Message | Fix |
|---|---|
| `has no payment waiting` | The app sent its payment to another reader. Run `pnpm readers` and look for `BUSY` |
| `is busy with payment ... which another app sent` | A checkout is waiting. Use `pnpm approve` or `pnpm watch`, or cancel it on the reader |
| `timeout when sending this command to the reader` (shown by the app) | The physical reader did not answer. Wake it, close any menu, retry; restart it if it repeats |
| `cannot read the account country` | Add `TCL_COUNTRY=DK` to `.env` |

## Tester console (web page)

A phone-friendly page for testers: pick a reader, see the payment the website sent, and tap
Approve, Decline, Expired and the rest. Approved payments get a **Refund** button (full refund,
with a confirm step); refund results show under Recent results. A second tab lists Stripe's online test cards for
Payment Links and other online checkouts. Runs on Cloudflare Workers behind Cloudflare Access
(email one-time codes). The Stripe key stays on the server.

Local preview, login skipped on localhost only:

```sh
pnpm web:dev          # http://localhost:8787, uses STRIPE_API_KEY from .env
```

### Deploy (one time, about 15 minutes)

1. Sign in to Cloudflare from this folder (opens a browser):
   ```sh
   pnpm exec wrangler login
   ```
2. Deploy. The page stays closed (503) until steps 3 and 4 are done:
   ```sh
   pnpm web:deploy
   ```
   It prints the address, `https://card-test-console.<your-subdomain>.workers.dev`.
3. Create a **separate** Stripe restricted key for the page, in the same sandbox:
   Terminal Readers **Write**, PaymentIntents **Read**, Events **Read**, Refunds **Write**,
   nothing else. Without Refunds Write the Refund button shows Stripe's permission error.
   Store it as a Worker secret (it prompts for the value; nothing is saved in the repo):
   ```sh
   pnpm exec wrangler secret put STRIPE_API_KEY
   ```
4. Turn on the login. Cloudflare dashboard, Workers & Pages, `card-test-console`, Settings,
   Domains & Routes, `workers.dev`: switch on **Cloudflare Access**, then **Manage**: add a
   policy "Allow" with the testers' emails. Copy the application's **AUD tag**, and your team
   domain from Zero Trust, Settings (`<team>.cloudflareaccess.com`). Put both in
   `wrangler.toml` under `[vars]` and deploy again:
   ```sh
   pnpm web:deploy
   ```
5. Check it is closed to strangers and hidden from search engines:
   ```sh
   curl -sI https://card-test-console.<your-subdomain>.workers.dev/ | grep -iE "^HTTP|location|x-robots"
   ```
   Expect a redirect to `cloudflareaccess.com` (not a 200), and on the page itself
   `x-robots-tag: noindex`.

The server also checks the Access login token itself, so the page stays closed even if Access
is switched off by mistake. It only presents cards on simulated readers, only offers the listed
outcomes, refuses live keys, and allows 20 actions a minute per tester.

### After testing

Delete the page key in Stripe, then remove the Worker and the Access application:

```sh
pnpm exec wrangler delete
```

Live logs while testers use it: `pnpm web:logs`.

## Development

```sh
pnpm test        # unit tests, no network, well under a second
pnpm typecheck
```

`src/scenarios.ts` holds the cards, amounts and expected outcomes. `src/evaluate.ts`
compares expected and actual. `src/run.ts` runs one scenario. `src/watch.ts` handles
payments other apps send. `src/cli.ts` is the command line. `src/console.ts` and `web/` are the tester console.
