/**
 * Zero-trust auth for the aeuviXbot control plane.
 *
 * Production order of enforcement:
 *   1. Cloudflare Access JWT (`Cf-Access-Jwt-Assertion`) when CF_ACCESS_AUD is set.
 *   2. `BOT_ADMIN_TOKEN` via `x-bot-token`, `Authorization: Bearer`, or the
 *      HttpOnly `axbot_session` cookie minted from `/?token=...`.
 *   3. Dev mode only when ENVIRONMENT is not `production`.
 *
 * There is no unauthenticated production path.
 */

import { isProduction } from './env';
import type { BotEnv } from './env';

export const SESSION_COOKIE = 'axbot_session';
export const NO_STORE = 'no-store, max-age=0';

const SESSION_MESSAGE = 'aeuvixbot:session:v1';
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;
const JWKS_TTL_MS = 5 * 60 * 1000;

export type AuthMode = 'access' | 'token' | 'dev';

export type AuthResult =
  | { ok: true; mode: AuthMode }
  | { ok: false; reason: string };

interface AccessJwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

interface AccessJwtPayload {
  aud?: string | string[];
  exp?: number;
  nbf?: number;
  iss?: string;
}

interface JwksCacheEntry {
  expiresAt: number;
  keys: AccessJwk[];
}

const jwksCache = new Map<string, JwksCacheEntry>();

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function timingSafeEqual(left: string, right: string): boolean {
  const leftBytes = new TextEncoder().encode(left);
  const rightBytes = new TextEncoder().encode(right);
  let difference = leftBytes.length ^ rightBytes.length;
  const length = Math.max(leftBytes.length, rightBytes.length);
  for (let index = 0; index < length; index += 1) {
    difference |= (leftBytes[index] ?? 0) ^ (rightBytes[index] ?? 0);
  }
  return difference === 0;
}

async function hmacToken(token: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(token),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(SESSION_MESSAGE),
  );
  return bytesToBase64Url(new Uint8Array(signature));
}

export async function sessionCookieValue(token: string): Promise<string> {
  return hmacToken(token);
}

export function buildSessionCookie(token: string, secure: boolean): string {
  return [
    `${SESSION_COOKIE}=${token}`,
    'Path=/',
    'HttpOnly',
    secure ? 'Secure' : '',
    'SameSite=Strict',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ]
    .filter((part) => part.length > 0)
    .join('; ');
}

export function readCookie(header: string | null, name: string): string | null {
  if (header === null) return null;
  for (const part of header.split(';')) {
    const trimmed = part.trim();
    const separator = trimmed.indexOf('=');
    if (separator === -1) continue;
    if (trimmed.slice(0, separator) === name) {
      return trimmed.slice(separator + 1);
    }
  }
  return null;
}

function normalizeTeamDomain(value: string | undefined): string | null {
  const raw = value?.trim();
  if (raw === undefined || raw.length === 0) return null;
  const withScheme =
    raw.startsWith('http://') || raw.startsWith('https://') ? raw : `https://${raw}`;
  return withScheme.replace(/\/+$/, '');
}

function isAccessJwk(value: unknown): value is AccessJwk {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.kid === 'string' &&
    typeof record.kty === 'string' &&
    typeof record.n === 'string' &&
    typeof record.e === 'string'
  );
}

async function loadJwks(teamDomain: string): Promise<AccessJwk[]> {
  const now = Date.now();
  const cached = jwksCache.get(teamDomain);
  if (cached !== undefined && cached.expiresAt > now) return cached.keys;

  const response = await fetch(`${teamDomain}/cdn-cgi/access/certs`, {
    headers: { accept: 'application/json' },
  });
  if (!response.ok) {
    throw new Error(`Cloudflare Access JWKS request failed: ${response.status}`);
  }
  const body: unknown = await response.json();
  const rawKeys =
    typeof body === 'object' && body !== null
      ? (body as Record<string, unknown>)['keys']
      : undefined;
  const keys = Array.isArray(rawKeys) ? rawKeys.filter(isAccessJwk) : [];
  jwksCache.set(teamDomain, { expiresAt: now + JWKS_TTL_MS, keys });
  return keys;
}

async function verifyAccessJwt(
  jwt: string,
  audience: string,
  teamDomain: string | null,
): Promise<boolean> {
  const segments = jwt.split('.');
  if (segments.length !== 3) return false;
  const [headerSegment, payloadSegment, signatureSegment] = segments;
  if (
    headerSegment === undefined ||
    payloadSegment === undefined ||
    signatureSegment === undefined ||
    headerSegment.length === 0 ||
    payloadSegment.length === 0 ||
    signatureSegment.length === 0
  ) {
    return false;
  }
  if (teamDomain === null) return false;

  const header: unknown = JSON.parse(new TextDecoder().decode(base64UrlToBytes(headerSegment)));
  if (typeof header !== 'object' || header === null) return false;
  const headerRecord = header as Record<string, unknown>;
  if (headerRecord['alg'] !== 'RS256') return false;
  const kid = headerRecord['kid'];
  if (typeof kid !== 'string') return false;

  const keys = await loadJwks(teamDomain);
  const jwk = keys.find((candidate) => candidate.kid === kid);
  if (jwk === undefined) return false;

  const key = await crypto.subtle.importKey(
    'jwk',
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: 'RS256', ext: true },
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    key,
    base64UrlToBytes(signatureSegment),
    new TextEncoder().encode(`${headerSegment}.${payloadSegment}`),
  );
  if (!valid) return false;

  const payload: unknown = JSON.parse(new TextDecoder().decode(base64UrlToBytes(payloadSegment)));
  if (typeof payload !== 'object' || payload === null) return false;
  const claims = payload as AccessJwtPayload;

  const nowSeconds = Math.floor(Date.now() / 1000);
  if (typeof claims.exp !== 'number' || claims.exp <= nowSeconds) return false;
  if (typeof claims.nbf === 'number' && claims.nbf > nowSeconds + 60) return false;

  const audiences = Array.isArray(claims.aud)
    ? claims.aud
    : typeof claims.aud === 'string'
      ? [claims.aud]
      : [];
  if (!audiences.includes(audience)) return false;

  if (claims.iss !== teamDomain) return false;

  return true;
}

export async function authenticate(request: Request, env: BotEnv): Promise<AuthResult> {
  const production = isProduction(env);
  const audience = env.CF_ACCESS_AUD?.trim();
  const teamDomain = normalizeTeamDomain(env.CF_ACCESS_TEAM_DOMAIN);

  if (production && audience !== undefined && audience.length > 0) {
    const jwt = request.headers.get('Cf-Access-Jwt-Assertion');
    if (jwt === null || jwt.length === 0) {
      return { ok: false, reason: 'missing_access_jwt' };
    }
    try {
      const valid = await verifyAccessJwt(jwt, audience, teamDomain);
      return valid ? { ok: true, mode: 'access' } : { ok: false, reason: 'invalid_access_jwt' };
    } catch (error) {
      console.error('[AUTH_ERROR]', 'access_jwt_verification_failed', error);
      return { ok: false, reason: 'access_verification_unavailable' };
    }
  }

  const token = env.BOT_ADMIN_TOKEN?.trim();
  if (token !== undefined && token.length > 0) {
    const headerToken = request.headers.get('x-bot-token');
    if (headerToken !== null && timingSafeEqual(headerToken, token)) {
      return { ok: true, mode: 'token' };
    }

    const authorization = request.headers.get('authorization');
    if (authorization !== null && authorization.toLowerCase().startsWith('bearer ')) {
      const bearer = authorization.slice(7).trim();
      if (timingSafeEqual(bearer, token)) return { ok: true, mode: 'token' };
    }

    const cookie = readCookie(request.headers.get('cookie'), SESSION_COOKIE);
    if (cookie !== null) {
      const expected = await sessionCookieValue(token);
      if (timingSafeEqual(cookie, expected)) return { ok: true, mode: 'token' };
    }

    return { ok: false, reason: 'missing_bot_token' };
  }

  if (!production) return { ok: true, mode: 'dev' };

  return { ok: false, reason: 'auth_not_configured' };
}

/**
 * `/?token=<BOT_ADMIN_TOKEN>` mints the HttpOnly session cookie and redirects
 * to the clean URL. This is the only query-token path and it never stores the
 * raw token in the cookie.
 */
export async function bootstrapSession(url: URL, env: BotEnv): Promise<Response | null> {
  const supplied = url.searchParams.get('token');
  if (supplied === null) return null;

  const token = env.BOT_ADMIN_TOKEN?.trim();
  if (token === undefined || token.length === 0) return null;
  if (!timingSafeEqual(supplied, token)) return null;

  const cookieValue = await sessionCookieValue(token);
  const secure = url.protocol === 'https:';
  const clean = new URL(url.href);
  clean.searchParams.delete('token');
  const location = `${clean.pathname}${clean.search}`;

  return new Response(null, {
    status: 302,
    headers: {
      Location: location,
      'Set-Cookie': buildSessionCookie(cookieValue, secure),
      'Cache-Control': NO_STORE,
    },
  });
}
