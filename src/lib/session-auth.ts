/**
 * Stateless operator session authentication.
 *
 * The session cookie is `<exp>.<hex HMAC-SHA256>` signed with BOT_PASSWORD.
 * No server-side session store and no external auth dependencies are used.
 */

import { readCookie, timingSafeEqual } from './auth';

export const SESSION_COOKIE = 'aeuvix_session';
export const SESSION_MAX_AGE_SECONDS = 604_800;

function toHex(bytes: Uint8Array<ArrayBuffer>): string {
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

async function hmacHex(secret: string, message: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return toHex(new Uint8Array(signature));
}

export async function signSessionCookie(
  secret: string,
  ttlSeconds = SESSION_MAX_AGE_SECONDS,
): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const signature = await hmacHex(secret, String(exp));
  return [
    `${SESSION_COOKIE}=${exp}.${signature}`,
    'Path=/',
    'HttpOnly',
    'Secure',
    'SameSite=Strict',
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`,
  ].join('; ');
}

export async function verifySessionCookie(
  cookieHeader: string | null,
  secret: string,
): Promise<boolean> {
  const token = readCookie(cookieHeader, SESSION_COOKIE);
  if (token === null) return false;

  const separator = token.indexOf('.');
  if (separator === -1) return false;
  const expRaw = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const exp = Number(expRaw);
  if (!Number.isInteger(exp) || exp <= Math.floor(Date.now() / 1000)) return false;
  if (signature.length === 0) return false;

  const expected = await hmacHex(secret, expRaw);
  return timingSafeEqual(signature, expected);
}

export function clearSessionCookie(): string {
  return `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
}
