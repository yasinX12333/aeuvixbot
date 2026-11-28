import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { requireDb } from '../../../../../lib/db';
import { toBotEnv } from '../../../../../lib/env';
import { escalateApproval } from '../../../../../lib/escalate';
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
  let voiceUrl: string | null = null;
  if (body !== null) {
    const raw = body['voiceUrl'];
    if (raw !== undefined && raw !== null) {
      if (typeof raw !== 'string' || raw.length > 1000) {
        return errorResponse('BAD_REQUEST', 'voiceUrl must be an https URL', 400);
      }
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        try {
          const parsed = new URL(trimmed);
          if (parsed.protocol !== 'https:') {
            return errorResponse('BAD_REQUEST', 'voiceUrl must use https', 400);
          }
          voiceUrl = parsed.href;
        } catch {
          return errorResponse('BAD_REQUEST', 'voiceUrl must be a valid URL', 400);
        }
      }
    }
  }

  try {
    const result = await escalateApproval(requireDb(botEnv), botEnv, id, 'deployd', voiceUrl);

    if (result.approval === null) {
      return errorResponse('NOT_FOUND', 'Approval not found', 404);
    }
    if (!result.ok) {
      return errorResponse('CONFLICT', 'Approval is not pending', 409);
    }

    return jsonResponse({
      ok: true,
      approvalId: id,
      priority: 'urgent',
      telegram: result.telegram,
      voice: result.voice,
    });
  } catch (error) {
    console.error('[API_ERROR]', 'POST /api/bot/approvals/:id/escalate', error);
    return errorResponse('INTERNAL_ERROR', 'Failed to escalate approval', 500);
  }
};
