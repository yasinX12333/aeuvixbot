import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { requireDb } from '../../../lib/db';
import { toBotEnv } from '../../../lib/env';
import { escalateApproval } from '../../../lib/escalate';
import {
  booleanField,
  errorResponse,
  jsonResponse,
  readJsonObject,
  stringField,
} from '../../../lib/http';
import { isoNow } from '../../../lib/time';
import type { ApprovalCategory, ApprovalPriority, ApprovalSource, JobType } from '../../../lib/types';

export const prerender = false;

const JOB_TYPES: readonly JobType[] = [
  'opencode_task',
  'ingest_news',
  'sponsor_pitch',
  'youtube_sync',
];

const TARGET_REPOS: ReadonlySet<string> = new Set(['deployd', 'aeuvixbot']);

interface JobMeta {
  source: ApprovalSource;
  category: ApprovalCategory;
  label: string;
}

const JOB_META: Readonly<Record<JobType, JobMeta>> = {
  opencode_task: { source: 'opencode', category: 'code_pr', label: 'OpenCode task' },
  ingest_news: { source: 'scheduler', category: 'general', label: 'News ingest' },
  sponsor_pitch: { source: 'email', category: 'sponsor_reply', label: 'Sponsor pitch' },
  youtube_sync: { source: 'youtube', category: 'youtube_update', label: 'YouTube sync' },
};

function isJobType(value: string): value is JobType {
  return (JOB_TYPES as readonly string[]).includes(value);
}

export const POST: APIRoute = async ({ request }) => {
  const botEnv = toBotEnv(env);
  const body = await readJsonObject(request);
  if (body === null) {
    return errorResponse('BAD_REQUEST', 'Expected an application/json object', 400);
  }

  const jobTypeRaw = body['jobType'];
  if (typeof jobTypeRaw !== 'string' || !isJobType(jobTypeRaw)) {
    return errorResponse(
      'BAD_REQUEST',
      'jobType must be opencode_task, ingest_news, sponsor_pitch, or youtube_sync',
      400,
    );
  }

  const prompt = stringField(body, 'prompt', 4000);
  if (prompt === null) {
    return errorResponse('BAD_REQUEST', 'prompt is required (1–4000 characters)', 400);
  }

  const requiresApproval = booleanField(body, 'requiresApproval', true);
  const priorityRaw = body['priority'];
  const priority: ApprovalPriority = priorityRaw === 'urgent' ? 'urgent' : 'normal';

  let targetRepo: string | null = null;
  if (jobTypeRaw === 'opencode_task') {
    const repo = body['targetRepo'];
    if (typeof repo !== 'string' || !TARGET_REPOS.has(repo)) {
      return errorResponse('BAD_REQUEST', 'targetRepo must be deployd or aeuvixbot', 400);
    }
    targetRepo = repo;
  }

  const meta = JOB_META[jobTypeRaw];
  const workspaceId = 'deployd';
  const now = isoNow();
  const db = requireDb(botEnv);

  try {
    if (!requiresApproval) {
      const result = await db
        .prepare(
          `INSERT INTO BotJob
             (workspace_id, job_type, target_repo, prompt_or_payload, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'queued', ?, ?)`,
        )
        .bind(workspaceId, jobTypeRaw, targetRepo, prompt, now, now)
        .run();
      const jobId = Number(result.meta.last_row_id ?? 0);
      return jsonResponse(
        { ok: true, jobId, status: 'queued', approvalId: null },
        201,
      );
    }

    const title = targetRepo === null ? `${meta.label} request` : `${meta.label} · ${targetRepo}`;
    const summary = prompt.length > 240 ? `${prompt.slice(0, 237)}…` : prompt;
    const payload = JSON.stringify({ jobType: jobTypeRaw, targetRepo, prompt });

    const results = await db.batch([
      db
        .prepare(
          `INSERT INTO ApprovalItem
             (workspace_id, source, category, title, summary, payload_json, status, priority)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)`,
        )
        .bind(workspaceId, meta.source, meta.category, title, summary, payload, priority),
      db
        .prepare(
          `INSERT INTO BotJob
             (workspace_id, job_type, target_repo, prompt_or_payload, status, approval_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, 'awaiting_approval', last_insert_rowid(), ?, ?)`,
        )
        .bind(workspaceId, jobTypeRaw, targetRepo, prompt, now, now),
    ]);

    const approvalId = Number(results[0]?.meta.last_row_id ?? 0);
    const jobId = Number(results[1]?.meta.last_row_id ?? 0);

    let escalated = false;
    if (priority === 'urgent') {
      const escalation = await escalateApproval(db, botEnv, approvalId, workspaceId, null);
      escalated = escalation.telegram.sent;
    }

    return jsonResponse(
      {
        ok: true,
        jobId,
        status: 'awaiting_approval',
        approvalId,
        priority,
        escalated,
      },
      201,
    );
  } catch (error) {
    console.error('[API_ERROR]', 'POST /api/bot/jobs', error);
    return errorResponse('INTERNAL_ERROR', 'Failed to queue job', 500);
  }
};
