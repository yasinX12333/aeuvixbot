import type { APIRoute } from 'astro';
import { jsonResponse } from '../../../lib/http';
import { clearSessionCookie } from '../../../lib/session-auth';

export const prerender = false;

export const POST: APIRoute = async () => {
  return jsonResponse({ ok: true }, 200, { 'Set-Cookie': clearSessionCookie() });
};
