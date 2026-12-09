import { test } from 'node:test';
import assert from 'node:assert/strict';
import type Stripe from 'stripe';
import { createHandler, type Env } from '../web/handler.ts';
import { AccessError } from '../src/access.ts';
import { fakeStripe, waitingOn, SIM } from './fakes.ts';

const HOST = 'https://console.example.workers.dev';
const KEY = 'rk_test_dummy';
const assets = { fetch: async () => new Response('<html>page</html>', { headers: { 'content-type': 'text/html' } }) };
const env = (extra: Partial<Env> = {}): Env => ({ STRIPE_API_KEY: KEY, ACCESS_TEAM_DOMAIN: 'team.cloudflareaccess.com', ACCESS_AUD: 'aud', ASSETS: assets, ...extra });

function setup(stripe?: Stripe, clock = { t: 0 }) {
  const fake = stripe ? { stripe, writes: [] } : fakeStripe({ readers: [waitingOn(SIM, 'simulated_wisepos_e', 'pi_web')], pis: [{ id: 'pi_web', amount: 299900 }] });
  const handle = createHandler({
    stripe: () => fake.stripe,
    verify: async (token) => { if (token !== 'good') throw new AccessError('bad token'); return { email: 'tester@example.com' }; },
    now: () => clock.t,
    log: () => {},
  });
  return { handle, fake };
}

const signedIn = { 'cf-access-jwt-assertion': 'good' };
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new Request(`${HOST}${path}`, { method: 'POST', headers: { ...signedIn, 'x-tcl-request': '1', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
const get = (path: string, headers: Record<string, string> = signedIn) => new Request(`${HOST}${path}`, { headers });

test('robots.txt disallows everything, without login', async () => {
  const { handle } = setup();
  const res = await handle(get('/robots.txt', {}), env());
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Disallow: \//);
  assert.match(res.headers.get('x-robots-tag') ?? '', /noindex/);
});

test('the page stays closed without login config, without a token, or with a bad token', async () => {
  const { handle } = setup();
  assert.equal((await handle(get('/', signedIn), env({ ACCESS_AUD: '' }))).status, 503);
  assert.equal((await handle(get('/api/readers', {}), env())).status, 401);
  assert.equal((await handle(get('/', { 'cf-access-jwt-assertion': 'forged' }), env())).status, 401);
});

test('DEV_NO_AUTH only works on localhost', async () => {
  const { handle } = setup();
  assert.equal((await handle(new Request('http://localhost:8787/api/meta'), env({ DEV_NO_AUTH: '1' }))).status, 200);
  assert.equal((await handle(get('/api/meta', {}), env({ DEV_NO_AUTH: '1' }))).status, 401);
});

test('signed-in page and API responses carry noindex and security headers', async () => {
  const { handle } = setup();
  for (const path of ['/', '/api/meta']) {
    const res = await handle(get(path), env());
    assert.equal(res.status, 200, path);
    assert.match(res.headers.get('x-robots-tag') ?? '', /noindex/, path);
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/, path);
  }
});

test('meta lists the buttons, amount endings and online cards', async () => {
  const { handle } = setup();
  const body = await (await handle(get('/api/meta'), env())).json() as { email: string; buttons: unknown[]; endings: unknown[]; online: { groups: unknown[] } };
  assert.equal(body.email, 'tester@example.com');
  assert.equal(body.buttons.length, 13);
  assert.equal(body.endings.length, 8);
  assert.ok(body.online.groups.length >= 4);
});

test('present works and records exactly one write', async () => {
  const { handle, fake } = setup();
  const res = await handle(post(`/api/readers/${SIM}/present`, { scenario: 'declined' }), env());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, paymentIntent: 'pi_web', scenario: 'declined' });
  assert.equal(fake.writes.length, 1);
});

test('POSTs need the custom header and a same-origin Origin', async () => {
  const { handle, fake } = setup();
  const noHeader = new Request(`${HOST}/api/readers/${SIM}/present`, { method: 'POST', headers: signedIn, body: '{"scenario":"approved"}' });
  assert.equal((await handle(noHeader, env())).status, 400);
  assert.equal((await handle(post(`/api/readers/${SIM}/present`, { scenario: 'approved' }, { origin: 'https://evil.example' }), env())).status, 400);
  assert.equal(fake.writes.length, 0);
});

test('bad bodies and refused actions come back as 400 with a code', async () => {
  const { handle } = setup();
  const bad = await handle(post(`/api/readers/${SIM}/present`, { nope: 1 }), env());
  assert.equal(bad.status, 400);
  const unknown = await handle(post(`/api/readers/${SIM}/present`, { scenario: 'phys_generic_decline' }), env());
  assert.equal(((await unknown.json()) as { error: { code: string } }).error.code, 'unknown_scenario');
});

test('more than 20 actions a minute per tester are slowed down', async () => {
  const clock = { t: 0 };
  const { handle } = setup(undefined, clock);
  let last = 0;
  for (let i = 0; i < 21; i++) last = (await handle(post(`/api/readers/${SIM}/cancel`, {}), env())).status;
  assert.equal(last, 429);
  clock.t = 61_000;
  assert.notEqual((await handle(post(`/api/readers/${SIM}/cancel`, {}), env())).status, 429);
});

test('a live key or no key is refused before any Stripe call', async () => {
  const { handle } = setup();
  assert.equal((await handle(get('/api/readers'), env({ STRIPE_API_KEY: 'rk_live_x' }))).status, 503);
  assert.equal((await handle(get('/api/readers'), env({ STRIPE_API_KEY: undefined }))).status, 503);
});

test('Stripe errors become 502 with the message', async () => {
  const { stripe } = fakeStripe({ throwOn: 'readers.list' });
  const { handle } = setup(stripe);
  const res = await handle(get('/api/readers'), env());
  assert.equal(res.status, 502);
  assert.match(((await res.json()) as { error: { message: string } }).error.message, /Stripe exploded/);
});

test('unknown API paths are 404 JSON', async () => {
  const { handle } = setup();
  assert.equal((await handle(get('/api/nope'), env())).status, 404);
});

test('refund endpoint refunds for a signed-in tester and needs the request header', async () => {
  const fake = fakeStripe({ pis: [{ id: 'pi_paid01', amount: 299900, status: 'succeeded' }] });
  const { handle } = setup(fake.stripe);
  assert.equal((await handle(post('/api/payments/pi_paid01/refund', {}, { 'x-tcl-request': '' }), env())).status, 400);
  assert.equal((await handle(post('/api/payments/pi_paid01/refund', {}, { 'cf-access-jwt-assertion': 'bad' }), env())).status, 401);
  assert.equal(fake.writes.length, 0);
  const res = await handle(post('/api/payments/pi_paid01/refund', {}), env());
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, paymentIntent: 'pi_paid01', refund: 're_new', status: 'succeeded', amountText: '2999.00 DKK' });
  assert.deepEqual(fake.writes.map((w) => w.op), ['refunds.create']);
});

test('refund endpoint passes refusals through as 400 with a code', async () => {
  const fake = fakeStripe({ pis: [{ id: 'pi_decline', amount: 500, status: 'requires_payment_method' }] });
  const { handle } = setup(fake.stripe);
  const res = await handle(post('/api/payments/pi_decline/refund', {}), env());
  assert.equal(res.status, 400);
  assert.equal(((await res.json()) as { error: { code: string } }).error.code, 'not_approved');
  assert.equal((await handle(get('/api/payments/pi_decline/refund'), env())).status, 404);
});
