import { defineMiddleware } from 'astro:middleware';
import { env } from 'cloudflare:workers';
import { authenticate, bootstrapSession, NO_STORE } from './lib/auth';
import { toBotEnv } from './lib/env';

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

const UNAUTHORIZED_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex, nofollow" />
    <title>aeuviXbot — authentication required</title>
    <style>
      :root { color-scheme: dark; }
      body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: #07080b; color: #f8fafc; font-family: ui-sans-serif, system-ui, sans-serif; }
      main { max-width: 30rem; padding: 2rem; border-radius: 24px; border: 1px solid rgba(255,255,255,.12); background: rgba(13,16,23,.94); box-shadow: 0 30px 80px -30px #000; }
      p { color: #9aa5b8; line-height: 1.6; }
      code { color: #c4b5fd; }
    </style>
  </head>
  <body>
    <main>
      <h1>Authentication required</h1>
      <p>This control plane accepts a Cloudflare Access session, a <code>x-bot-token</code> header, or a <code>?token=</code> bootstrap link.</p>
    </main>
  </body>
</html>`;

function applySecurityHeaders(headers: Headers): void {
  for (const [name, value] of SECURITY_HEADERS) {
    headers.set(name, value);
  }
}

export const onRequest = defineMiddleware(async (context, next) => {
  const botEnv = toBotEnv(env);
  const isTelegramWebhook =
    context.request.method === 'POST' && context.url.pathname === '/api/webhooks/telegram';
  const isGithubWebhook =
    context.request.method === 'POST' && context.url.pathname === '/api/webhooks/github';

  if (!isTelegramWebhook && !isGithubWebhook) {
    const bootstrap = await bootstrapSession(context.url, botEnv);
    if (bootstrap !== null) {
      applySecurityHeaders(bootstrap.headers);
      return bootstrap;
    }

    const auth = await authenticate(context.request, botEnv);
    if (!auth.ok) {
      console.warn('[AUTH_DENIED]', context.url.pathname, auth.reason);
      const headers = new Headers();
      applySecurityHeaders(headers);
      headers.set('Cache-Control', NO_STORE);

      if (context.url.pathname.startsWith('/api/')) {
        headers.set('Content-Type', 'application/json; charset=utf-8');
        return new Response(
          JSON.stringify({
            error: {
              code: 'UNAUTHORIZED',
              message: 'Control-plane authentication required',
            },
          }),
          { status: 401, headers },
        );
      }

      headers.set('Content-Type', 'text/html; charset=utf-8');
      return new Response(UNAUTHORIZED_HTML, { status: 401, headers });
    }
  }

  const response = await next();
  applySecurityHeaders(response.headers);

  const pathname = context.url.pathname;
  if (
    pathname === '/' ||
    pathname.startsWith('/api/bot/') ||
    pathname.startsWith('/api/webhooks/') ||
    response.status >= 400
  ) {
    response.headers.set('Cache-Control', NO_STORE);
  }

  return response;
});
