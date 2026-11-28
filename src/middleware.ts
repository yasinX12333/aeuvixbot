import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';
import { NO_STORE, timingSafeEqual } from './lib/auth';
import { toBotEnv } from './lib/env';
import { verifySessionCookie } from './lib/session-auth';

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self' https://huggingface.co https://*.hf.co https://cdn.jsdelivr.net",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['Content-Security-Policy', `${CONTENT_SECURITY_POLICY};`],
  ['Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload'],
  ['X-Content-Type-Options', 'nosniff'],
  ['Referrer-Policy', 'strict-origin-when-cross-origin'],
  ['Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()'],
];

const PUBLIC_PATHS: ReadonlySet<string> = new Set([
  '/login',
  '/api/auth/login',
  '/api/auth/logout',
]);

function applySecurityHeaders(headers: Headers): void {
  for (const [name, value] of SECURITY_HEADERS) {
    headers.set(name, value);
  }
}

function isPublicPath(pathname: string): boolean {
  if (PUBLIC_PATHS.has(pathname)) return true;
  if (pathname.startsWith('/api/webhooks/')) return true;
  if (pathname.startsWith('/_astro/') || pathname.startsWith('/favicon')) return true;
  return pathname === '/robots.txt' || pathname === '/site.webmanifest';
}

export const onRequest = defineMiddleware(async (context, next) => {
  const botEnv = toBotEnv(env);
  const pathname = context.url.pathname;

  if (!isPublicPath(pathname)) {
    const password = botEnv.BOT_PASSWORD ?? '';
    const hasSession =
      password.length > 0 &&
      (await verifySessionCookie(context.request.headers.get('cookie'), password));

    const adminToken = botEnv.BOT_ADMIN_TOKEN?.trim();
    const suppliedToken = context.request.headers.get('x-bot-token');
    const hasToken =
      adminToken !== undefined &&
      adminToken.length > 0 &&
      suppliedToken !== null &&
      timingSafeEqual(suppliedToken, adminToken);

    if (!hasSession && !hasToken) {
      console.warn('[AUTH_DENIED]', pathname, 'operator_login_required');
      const headers = new Headers();
      applySecurityHeaders(headers);
      headers.set('Cache-Control', NO_STORE);

      if (pathname.startsWith('/api/')) {
        headers.set('Content-Type', 'application/json; charset=utf-8');
        return new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'Operator login required' },
          }),
          { status: 401, headers },
        );
      }

      headers.set('Location', '/login');
      return new Response(null, { status: 302, headers });
    }
  }

  const response = await next();
  applySecurityHeaders(response.headers);

  if (
    pathname === '/' ||
    pathname.startsWith('/api/') ||
    pathname === '/login' ||
    response.status >= 400
  ) {
    response.headers.set('Cache-Control', NO_STORE);
  }

  return response;
});
