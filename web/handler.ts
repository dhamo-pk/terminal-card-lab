/**
 * HTTP layer of the tester console. Platform-neutral (standard Request/Response), so the same
 * handler runs on Cloudflare Workers (web/worker.ts), in local dev (web/dev.ts) and in tests.
 */
import type Stripe from 'stripe';
import { SCENARIOS } from '../src/scenarios.ts';
import { PRESENT_BUTTONS, ConsoleError, listReaders, readerState, presentCard, cancelWaiting, refundPayment, recentResults, type ResultView } from '../src/console.ts';
import { ONLINE_CARD_GROUPS, ONLINE_CARD_RULES } from '../src/onlineCards.ts';
import { accessToken, verifyAccessJwt, AccessError, type AccessConfig } from '../src/access.ts';

export interface Env {
  STRIPE_API_KEY?: string;
  ACCESS_TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  /** Local development only: skips login, and only on localhost. */
  DEV_NO_AUTH?: string;
  ASSETS?: { fetch(req: Request): Promise<Response> };
}

export interface Deps {
  stripe(env: Env): Stripe;
  verify?: (token: string, cfg: AccessConfig) => Promise<{ email: string }>;
  now?: () => number;
  log?: (msg: string) => void;
}

const POSTS_PER_MINUTE = 20;
const RESULTS_TTL_MS = 5_000;

const SECURITY_HEADERS: Record<string, string> = {
  // Non-production tool: never indexed, never tracked.
  'X-Robots-Tag': 'noindex, nofollow, noarchive',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

function withHeaders(res: Response, extra: Record<string, string> = {}): Response {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries({ ...SECURITY_HEADERS, ...extra })) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

function json(body: unknown, status = 200): Response {
  return withHeaders(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json; charset=utf-8' } }), { 'Cache-Control': 'no-store' });
}

function fail(status: number, code: string, message: string): Response {
  return json({ error: { code, message } }, status);
}

function isLocal(url: URL): boolean {
  return url.hostname === 'localhost' || url.hostname === '127.0.0.1';
}

export function createHandler(deps: Deps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((m: string) => console.log(m));
  const verify = deps.verify ?? ((t: string, cfg: AccessConfig) => verifyAccessJwt(t, cfg));
  const posts = new Map<string, number[]>();
  let resultsCache: { at: number; data: ResultView[] } | null = null;

  async function whoIs(req: Request, url: URL, env: Env): Promise<{ email: string } | Response> {
    if (env.DEV_NO_AUTH === '1' && isLocal(url)) return { email: 'dev@localhost' };
    if (!env.ACCESS_TEAM_DOMAIN || !env.ACCESS_AUD) {
      return fail(503, 'login_not_configured', 'Login is not configured (ACCESS_TEAM_DOMAIN, ACCESS_AUD). The page stays closed until it is.');
    }
    const token = accessToken(req);
    if (!token) return fail(401, 'not_signed_in', 'Not signed in. Open the tester link to sign in.');
    try {
      return await verify(token, { teamDomain: env.ACCESS_TEAM_DOMAIN, aud: env.ACCESS_AUD });
    } catch (err) {
      const msg = err instanceof AccessError ? err.message : 'Login check failed.';
      return fail(401, 'not_signed_in', msg);
    }
  }

  function rateLimited(email: string): boolean {
    const t = now();
    const recent = (posts.get(email) ?? []).filter((x) => t - x < 60_000);
    recent.push(t);
    posts.set(email, recent);
    return recent.length > POSTS_PER_MINUTE;
  }

  async function readScenario(req: Request): Promise<string> {
    const text = await req.text();
    if (text.length > 1000) throw new ConsoleError('bad_request', 'Request too large.');
    try {
      const body = JSON.parse(text) as { scenario?: unknown };
      if (typeof body.scenario === 'string') return body.scenario;
    } catch {
      // fall through
    }
    throw new ConsoleError('bad_request', 'Send JSON like {"scenario":"approved"}.');
  }

  async function api(req: Request, url: URL, env: Env, email: string): Promise<Response> {
    const path = url.pathname;
    const method = req.method;

    if (method === 'POST') {
      // Cross-site forms cannot set custom headers, so this blocks request forgery.
      if (req.headers.get('x-tcl-request') !== '1') return fail(400, 'bad_request', 'Missing request header.');
      const origin = req.headers.get('origin');
      if (origin && origin !== url.origin) return fail(400, 'bad_request', 'Cross-site request refused.');
      if (rateLimited(email)) return fail(429, 'slow_down', `More than ${POSTS_PER_MINUTE} actions a minute. Wait a moment.`);
    }

    if (method === 'GET' && path === '/api/meta') {
      return json({
        email,
        buttons: PRESENT_BUTTONS,
        endings: SCENARIOS.filter((s) => s.driver === 'amount').map((s) => ({ ending: s.amountEnding, outcome: s.description.replace('Physical test card, ', '') })),
        online: { rules: ONLINE_CARD_RULES, groups: ONLINE_CARD_GROUPS },
      });
    }

    const key = env.STRIPE_API_KEY ?? '';
    if (!key.includes('_test_')) return fail(503, 'no_sandbox_key', 'The server has no sandbox Stripe key.');
    const stripe = deps.stripe(env);

    if (method === 'GET' && path === '/api/readers') return json({ readers: await listReaders(stripe) });

    if (method === 'GET' && path === '/api/results') {
      if (!resultsCache || now() - resultsCache.at > RESULTS_TTL_MS) resultsCache = { at: now(), data: await recentResults(stripe) };
      return json({ results: resultsCache.data });
    }

    const m = path.match(/^\/api\/readers\/([^/]+)\/(state|present|cancel)$/);
    if (m) {
      const [, readerId, verb] = m;
      if (method === 'GET' && verb === 'state') return json(await readerState(stripe, readerId));
      if (method === 'POST' && verb === 'present') {
        const scenario = await readScenario(req);
        const out = await presentCard(stripe, readerId, scenario);
        log(`present ${scenario} on ${readerId} for ${out.paymentIntent} by ${email}`);
        resultsCache = null;
        return json({ ok: true, paymentIntent: out.paymentIntent, scenario: out.scenario.name });
      }
      if (method === 'POST' && verb === 'cancel') {
        const out = await cancelWaiting(stripe, readerId);
        log(`cancel ${out.paymentIntent} on ${readerId} by ${email}`);
        resultsCache = null;
        return json({ ok: true, paymentIntent: out.paymentIntent });
      }
    }
    const r = path.match(/^\/api\/payments\/([^/]+)\/refund$/);
    if (r && method === 'POST') {
      const out = await refundPayment(stripe, r[1]);
      log(`refund ${out.paymentIntent} (${out.refund}, ${out.status}) by ${email}`);
      resultsCache = null;
      return json({ ok: true, ...out });
    }
    return fail(404, 'not_found', 'No such endpoint.');
  }

  return async function handle(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.pathname === '/robots.txt') {
      return withHeaders(new Response('User-agent: *\nDisallow: /\n', { headers: { 'content-type': 'text/plain; charset=utf-8' } }));
    }

    const who = await whoIs(req, url, env);
    if (who instanceof Response) return who;

    if (url.pathname.startsWith('/api/')) {
      try {
        return await api(req, url, env, who.email);
      } catch (err) {
        if (err instanceof ConsoleError) return fail(400, err.code, err.message);
        const e = err as { type?: string; message?: string; code?: string };
        if (e.type?.startsWith('Stripe')) {
          log(`stripe error ${e.type} ${e.code ?? ''}: ${e.message}`);
          return fail(502, 'stripe_error', `Stripe said: ${e.message ?? 'unknown error'}`);
        }
        log(`unexpected error: ${e.message ?? String(err)}`);
        return fail(500, 'server_error', 'Something went wrong on the server.');
      }
    }

    if (!env.ASSETS) return fail(500, 'no_assets', 'Static files are not configured.');
    return withHeaders(await env.ASSETS.fetch(req), { 'Cache-Control': 'no-cache' });
  };
}
