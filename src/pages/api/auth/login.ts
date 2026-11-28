import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { timingSafeEqual } from '../../../lib/auth';
import { jsonResponse, readJsonObject } from '../../../lib/http';
import { signSessionCookie } from '../../../lib/session-auth';

export const prerender = false;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readPassword(request: Request): Promise<string | null> {
  const contentType = request.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const body = await readJsonObject(request);
    const value = body?.['password'];
    return typeof value === 'string' && value.length > 0 ? value : null;
  }
  if (
    contentType.includes('application/x-www-form-urlencoded') ||
    contentType.includes('multipart/form-data')
  ) {
    try {
      const form = await request.formData();
      const value = form.get('password');
      return typeof value === 'string' && value.length > 0 ? value : null;
    } catch {
      return null;
    }
  }
  return null;
}

export const POST: APIRoute = async ({ request }) => {
  const supplied = await readPassword(request);
  const configured = env.BOT_PASSWORD;

  if (
    supplied === null ||
    typeof configured !== 'string' ||
    configured.length === 0 ||
    !timingSafeEqual(supplied, configured)
  ) {
    await delay(300);
    return jsonResponse({ ok: false, error: 'Invalid password' }, 401);
  }

  return jsonResponse(
    { ok: true },
    200,
    { 'Set-Cookie': await signSessionCookie(configured) },
  );
};
