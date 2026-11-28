import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { timingSafeEqual } from '../../../lib/auth';
import { requireDb } from '../../../lib/db';
import { toBotEnv } from '../../../lib/env';
import { errorResponse, jsonResponse, readJsonObject } from '../../../lib/http';

export const prerender = false;

const WORKSPACE_ID = 'deployd';
const VALID_STATUS: ReadonlySet<string> = new Set(['succeeded', 'failed']);

function verifySecret(envValue: string | undefined, header: string | null): boolean {
  const secret = envValue?.trim();
  if (secret === undefined || secret.length === 0) return false;
  if (header === null || header.length === 0) return false;
  return timingSafeEqual(header, secret);
}

export const POST: APIRoute = async ({ request }) => {
  const botEnv = toBotEnv(env);

  if (!verifySecret(botEnv.GITHUB_WEBHOOK_SECRET, request.headers.get('X-Aeuvix-Webhook-Secret'))) {
    return errorResponse('UNAUTHORIZED', 'invalid_webhook_secret', 401);
  }

  const body = await readJsonObject(request);
  if (body === null) {
    return errorResponse('BAD_REQUEST', 'Expected an application/json object', 400);
  }

  const rawJobId = body['job_id'];
  const jobId = typeof rawJobId === 'number' ? rawJobId : Number(rawJobId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return errorResponse('BAD_REQUEST', 'job_id must be a positive integer', 400);
  }

  const status = body['status'];
  if (typeof status !== 'string' || !VALID_STATUS.has(status)) {
    return errorResponse('BAD_REQUEST', 'status must be succeeded or failed', 400);
  }

  const resultUrl = body['result_url'];
  const resultSummary = body['result_summary'];

  try {
    const result = await requireDb(botEnv)
      .prepare(
        `UPDATE BotJob
         SET status = ?, result_url = ?, result_summary = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')
         WHERE id = ? AND workspace_id = ?`,
      )
      .bind(
        status,
        typeof resultUrl === 'string' ? resultUrl.slice(0, 1000) : null,
        typeof resultSummary === 'string' ? resultSummary.slice(0, 2000) : null,
        jobId,
        WORKSPACE_ID,
      )
      .run();

    if ((result.meta.changes ?? 0) === 0) {
      return errorResponse('NOT_FOUND', 'BotJob not found', 404);
    }

    return jsonResponse({ ok: true, jobId, status });
  } catch (error) {
    console.error('[API_ERROR]', 'POST /api/webhooks/github', error);
    return errorResponse('INTERNAL_ERROR', 'Failed to record GitHub job result', 500);
  }
};
