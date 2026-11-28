import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { requireDb } from '../../../lib/db';
import { toBotEnv } from '../../../lib/env';
import { errorResponse, jsonResponse } from '../../../lib/http';

export const prerender = false;

export const GET: APIRoute = async () => {
  const botEnv = toBotEnv(env);
  try {
    const db = requireDb(botEnv);
    const row = await db.prepare(`SELECT 1 AS ok`).first<{ ok: number }>();
    const healthy = row?.ok === 1;
    return jsonResponse({
      ok: healthy,
      db: healthy ? 'ok' : 'unexpected',
      workspace: 'deployd',
      environment: botEnv.ENVIRONMENT ?? 'unknown',
    });
  } catch (error) {
    console.error('[API_ERROR]', 'GET /api/bot/health', error);
    return errorResponse('INTERNAL_ERROR', 'Control-plane database check failed', 500);
  }
};
