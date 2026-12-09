import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { verifyAccessJwt, accessToken, resetAccessCache, AccessError } from '../src/access.ts';

const CFG = { teamDomain: 'team.cloudflareaccess.com', aud: 'aud-123' };
const NOW = 1_800_000_000_000;

const b64url = (b: Uint8Array | string) =>
  Buffer.from(typeof b === 'string' ? b : b).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function keypair(kid: string) {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify']);
  const jwk = { ...(await crypto.subtle.exportKey('jwk', pair.publicKey)), kid };
  return { pair, jwk };
}

// One key generation per run: RSA keygen is the slow part.
const main = await keypair('k1');
const other = await keypair('k2');

async function sign(payload: Record<string, unknown>, key = main.pair.privateKey, kid = 'k1') {
  const h = b64url(JSON.stringify({ alg: 'RS256', kid }));
  const p = b64url(JSON.stringify(payload));
  const sig = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(`${h}.${p}`)));
  return `${h}.${p}.${b64url(sig)}`;
}

const good = { aud: ['aud-123'], iss: 'https://team.cloudflareaccess.com', exp: NOW / 1000 + 600, email: 'tester@example.com' };
let certCalls = 0;
const certs = (keys: object[]) => async (url: string) => {
  certCalls++;
  assert.equal(url, 'https://team.cloudflareaccess.com/cdn-cgi/access/certs');
  return new Response(JSON.stringify({ keys }));
};
const opts = (keys: object[] = [main.jwk]) => ({ fetchFn: certs(keys), now: () => NOW });

beforeEach(() => { resetAccessCache(); certCalls = 0; });

test('a valid token returns the email, and keys are cached', async () => {
  const o = opts();
  assert.deepEqual(await verifyAccessJwt(await sign(good), CFG, o), { email: 'tester@example.com' });
  await verifyAccessJwt(await sign(good), CFG, o);
  assert.equal(certCalls, 1);
});

test('wrong audience, wrong issuer and expired tokens are refused', async () => {
  await assert.rejects(verifyAccessJwt(await sign({ ...good, aud: ['other'] }), CFG, opts()), /another application/);
  await assert.rejects(verifyAccessJwt(await sign({ ...good, iss: 'https://evil.cloudflareaccess.com' }), CFG, opts()), /another team/);
  await assert.rejects(verifyAccessJwt(await sign({ ...good, exp: NOW / 1000 - 1 }), CFG, opts()), /expired/);
});

test('a token signed by another key is refused', async () => {
  await assert.rejects(verifyAccessJwt(await sign(good, other.pair.privateKey, 'k1'), CFG, opts()), /signature is invalid/);
});

test('an unknown kid triggers one key refresh, then works', async () => {
  let round = 0;
  const fetchFn = async () => { certCalls++; round++; return new Response(JSON.stringify({ keys: round === 1 ? [main.jwk] : [main.jwk, other.jwk] })); };
  await verifyAccessJwt(await sign(good), CFG, { fetchFn, now: () => NOW });
  assert.deepEqual(await verifyAccessJwt(await sign(good, other.pair.privateKey, 'k2'), CFG, { fetchFn, now: () => NOW }), { email: 'tester@example.com' });
  assert.equal(certCalls, 2);
});

test('malformed tokens and other algorithms are refused', async () => {
  await assert.rejects(verifyAccessJwt('abc', CFG, opts()), AccessError);
  const none = `${b64url(JSON.stringify({ alg: 'none' }))}.${b64url(JSON.stringify(good))}.`;
  await assert.rejects(verifyAccessJwt(none, CFG, opts()), /algorithm/);
});

test('accessToken reads the header first, then the cookie', () => {
  assert.equal(accessToken(new Request('https://x', { headers: { 'cf-access-jwt-assertion': 'H' } })), 'H');
  assert.equal(accessToken(new Request('https://x', { headers: { cookie: 'a=1; CF_Authorization=C; b=2' } })), 'C');
  assert.equal(accessToken(new Request('https://x')), null);
});
