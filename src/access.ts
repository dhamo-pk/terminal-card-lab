/**
 * Verify the Cloudflare Access token on every request.
 *
 * Access sits in front of the Worker and adds a signed JWT (header Cf-Access-Jwt-Assertion,
 * cookie CF_Authorization). Checking it here means the page stays closed even if someone
 * reaches the Worker another way, for example on its workers.dev address.
 * Docs: https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/
 */

export interface AccessConfig {
  /** For example "yourteam.cloudflareaccess.com". */
  teamDomain: string;
  /** The Access application's AUD tag. */
  aud: string;
}

import type { webcrypto } from 'node:crypto';

export class AccessError extends Error {}

type FetchFn = (url: string) => Promise<Response>;

type Jwk = webcrypto.JsonWebKey & { kid?: string };

let certCache: { domain: string; keys: Jwk[]; until: number } | null = null;

/** Test hook: forget cached signing keys. */
export function resetAccessCache(): void {
  certCache = null;
}

function b64urlToBytes(s: string): Uint8Array<ArrayBuffer> {
  const b64 = s.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(s.length / 4) * 4, '=');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function decodeJson(part: string): Record<string, unknown> {
  try {
    return JSON.parse(new TextDecoder().decode(b64urlToBytes(part)));
  } catch {
    throw new AccessError('Malformed login token.');
  }
}

async function signingKeys(cfg: AccessConfig, fetchFn: FetchFn, now: number, refresh: boolean): Promise<Jwk[]> {
  if (!refresh && certCache && certCache.domain === cfg.teamDomain && certCache.until > now) return certCache.keys;
  const res = await fetchFn(`https://${cfg.teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new AccessError(`Could not load Access signing keys (${res.status}).`);
  const body = (await res.json()) as { keys?: Jwk[] };
  const keys = body.keys ?? [];
  certCache = { domain: cfg.teamDomain, keys, until: now + 60 * 60 * 1000 };
  return keys;
}

/** Find the token on a request: Access sets both a header and a cookie. */
export function accessToken(req: Request): string | null {
  const header = req.headers.get('cf-access-jwt-assertion');
  if (header) return header;
  const cookie = req.headers.get('cookie') ?? '';
  const m = cookie.match(/(?:^|;\s*)CF_Authorization=([^;]+)/);
  return m ? m[1] : null;
}

/** Returns the signed-in tester's email, or throws AccessError. */
export async function verifyAccessJwt(
  token: string,
  cfg: AccessConfig,
  opts: { fetchFn?: FetchFn; now?: () => number } = {},
): Promise<{ email: string }> {
  const fetchFn = opts.fetchFn ?? ((u: string) => fetch(u));
  const now = (opts.now ?? Date.now)();
  const parts = token.split('.');
  if (parts.length !== 3) throw new AccessError('Malformed login token.');
  const [h, p, sig] = parts;
  const header = decodeJson(h);
  const payload = decodeJson(p);
  if (header.alg !== 'RS256') throw new AccessError('Unexpected token algorithm.');

  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(cfg.aud)) throw new AccessError('Token is for another application.');
  if (payload.iss !== `https://${cfg.teamDomain}`) throw new AccessError('Token is from another team.');
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= now) throw new AccessError('Login expired. Reload the page to sign in again.');
  if (typeof payload.nbf === 'number' && payload.nbf * 1000 > now + 60_000) throw new AccessError('Token not valid yet.');

  // Unknown kid: Access may have rotated its keys, so refresh once.
  let keys = await signingKeys(cfg, fetchFn, now, false);
  let jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) {
    keys = await signingKeys(cfg, fetchFn, now, true);
    jwk = keys.find((k) => k.kid === header.kid);
  }
  if (!jwk) throw new AccessError('Unknown token signing key.');

  const key = await crypto.subtle.importKey('jwk', jwk as webcrypto.JsonWebKey, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(sig), new TextEncoder().encode(`${h}.${p}`));
  if (!ok) throw new AccessError('Token signature is invalid.');

  const email = typeof payload.email === 'string' ? payload.email : '';
  if (!email) throw new AccessError('Token has no email.');
  return { email };
}
