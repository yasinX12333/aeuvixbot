import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { requireDb } from '../../../../../lib/db';
import { decideApproval } from '../../../../../lib/decide';
import type { Decision } from '../../../../../lib/decide';
import { toBotEnv } from '../../../../../lib/env';
import { errorResponse, jsonResponse, readJsonObject } from '../../../../../lib/http';

export const prerender = false;

export const POST: APIRoute = async ({ params, request }) => {
  const botEnv = toBotEnv(env);
  const idRaw = params['id'];
  const id = idRaw === undefined ? Number.NaN : Number(idRaw);
  if (!Number.isInteger(id) || id <= 0) {
    return errorResponse('BAD_REQUEST', 'Approval id must be a positive integer', 400);
  }

  const body = await readJsonObject(request);
  if (body === null) {
    return errorResponse('BAD_REQUEST', 'Expected an application/json object', 400);
  }

  const decisionRaw = body['decision'];
  if (decisionRaw !== 'approve' && decisionRaw !== 'reject') {
    return errorResponse('BAD_REQUEST', 'decision must be approve or reject', 400);
  }
  const decision: Decision = decisionRaw;

  try {
    const outcome = await decideApproval(requireDb(botEnv), {
      approvalId: id,
      decision,
      workspaceId: 'deployd',
    });

    if (!outcome.ok) {
      return errorResponse(outcome.code, outcome.message, outcome.httpStatus);
    }

    return jsonResponse(outcome);
  } catch (error) {
    console.error('[API_ERROR]', 'POST /api/bot/approvals/:id/decide', error);
    return errorResponse('INTERNAL_ERROR', 'Failed to apply approval decision', 500);
  }
};
