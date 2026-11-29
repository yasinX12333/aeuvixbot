import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { requireDb } from '../../../../../lib/db';
import { toBotEnv } from '../../../../../lib/env';
import { dispatchGithubWorkflow } from '../../../../../lib/github-dispatch';
import { errorResponse, jsonResponse } from '../../../../../lib/http';
import { isoNow } from '../../../../../lib/time';

export const prerender = false;

const WORKSPACE_ID = 'deployd';

interface DispatchableJob {
  id: number;
  job_type: string;
  target_repo: string | null;
  prompt_or_payload: string;
  status: string;
}

export const POST: APIRoute = async ({ params }) => {
  const botEnv = toBotEnv(env);
  const rawId = params['id'];
  const jobId = rawId === undefined ? Number.NaN : Number(rawId);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    return errorResponse('BAD_REQUEST', 'Job id must be a positive integer', 400);
  }

  try {
    const db = requireDb(botEnv);
    const job = await db
      .prepare(
        `SELECT id, job_type, target_repo, prompt_or_payload, status
         FROM BotJob
         WHERE id = ? AND workspace_id = ?`,
      )
      .bind(jobId, WORKSPACE_ID)
      .first<DispatchableJob>();

    if (job === null) {
      return errorResponse('NOT_FOUND', 'BotJob not found', 404);
    }
    if (job.status !== 'queued' && job.status !== 'failed') {
      return errorResponse('CONFLICT', `Job is ${job.status}; only queued or failed jobs can dispatch`, 409);
    }

    const dispatch = await dispatchGithubWorkflow(botEnv, {
      jobId,
      jobType: job.job_type,
      targetRepo: job.target_repo ?? 'deployd',
      prompt: job.prompt_or_payload,
    });
    if (!dispatch.ok) {
      return errorResponse('DISPATCH_FAILED', dispatch.error ?? 'dispatch_failed', 502);
    }

    const now = isoNow();
    const result = await db
      .prepare(
        `UPDATE BotJob
         SET status = 'running', dispatched_at = ?, updated_at = ?
         WHERE id = ? AND workspace_id = ? AND status IN ('queued', 'failed')`,
      )
      .bind(now, now, jobId, WORKSPACE_ID)
      .run();

    if ((result.meta.changes ?? 0) === 0) {
      return errorResponse('CONFLICT', 'Job status changed before dispatch', 409);
    }

    return jsonResponse({ ok: true, jobId, status: 'running', dispatchedAt: now });
  } catch (error) {
    console.error('[API_ERROR]', 'POST /api/bot/jobs/:id/dispatch', error);
    return errorResponse('INTERNAL_ERROR', 'Failed to dispatch job', 500);
  }
};
