import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { DbError, requireDb } from '../../../lib/db';
import { toBotEnv } from '../../../lib/env';
import { errorResponse, jsonResponse } from '../../../lib/http';
import { buildOverview } from '../../../lib/overview';
import { parseDateKey } from '../../../lib/time';

export const prerender = false;

const WORKSPACE_PATTERN = /^[a-z0-9][a-z0-9-]{0,31}$/;

export const GET: APIRoute = async ({ url }) => {
  const botEnv = toBotEnv(env);
  const workspaceId = url.searchParams.get('workspace') ?? 'deployd';

  if (!WORKSPACE_PATTERN.test(workspaceId)) {
    return errorResponse('BAD_REQUEST', 'workspace must match [a-z0-9-]{1,32}', 400);
  }

  const start = url.searchParams.get('start');
  let now = new Date();
  if (start !== null) {
    if (parseDateKey(start) === null) {
      return errorResponse('BAD_REQUEST', 'start must be a YYYY-MM-DD date', 400);
    }
    // Anchor at noon UTC so the America/New_York date key matches the request.
    now = new Date(`${start}T12:00:00Z`);
  }

  try {
    const overview = await buildOverview(requireDb(botEnv), workspaceId, now);
    return jsonResponse(overview);
  } catch (error) {
    if (error instanceof DbError && error.code === 'WORKSPACE_NOT_FOUND') {
      return errorResponse('NOT_FOUND', error.message, 404);
    }
    console.error('[API_ERROR]', 'GET /api/bot/overview', error);
    return errorResponse('INTERNAL_ERROR', 'Failed to load control-plane overview', 500);
  }
};
