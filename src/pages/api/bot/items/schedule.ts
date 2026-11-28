import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import {
  getCategoryBySlug,
  getItemById,
  getSourceById,
  getWorkspace,
  requireDb,
} from '../../../../lib/db';
import { toBotEnv } from '../../../../lib/env';
import { escalateApproval } from '../../../../lib/escalate';
import {
  dateKeyField,
  errorResponse,
  integerField,
  isRecord,
  jsonResponse,
  readJsonObject,
  stringField,
} from '../../../../lib/http';
import { isoNow, parseDateKey, weekdayShort, zonedHourToUtc } from '../../../../lib/time';
import type { ApprovalPriority, CategorySlug, ItemKind } from '../../../../lib/types';

export const prerender = false;

const CATEGORY_SLUGS: readonly CategorySlug[] = ['web-dev', 'mobile-dev', 'ai-ml', 'devops'];
const ITEM_KINDS: readonly ItemKind[] = ['article', 'release', 'paper', 'tool', 'shifttab'];

interface ScheduleSummary {
  headline: string;
  body: string;
}

function isCategorySlug(value: string): value is CategorySlug {
  return (CATEGORY_SLUGS as readonly string[]).includes(value);
}

function isItemKind(value: string): value is ItemKind {
  return (ITEM_KINDS as readonly string[]).includes(value);
}

function parseSummaries(value: unknown): ScheduleSummary[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 5) return null;
  const summaries: ScheduleSummary[] = [];
  for (const entry of value) {
    if (!isRecord(entry)) return null;
    const headline = typeof entry['headline'] === 'string' ? entry['headline'].trim() : '';
    const body = typeof entry['body'] === 'string' ? entry['body'].trim() : '';
    if (
      headline.length === 0 ||
      headline.length > 160 ||
      body.length === 0 ||
      body.length > 900
    ) {
      return null;
    }
    summaries.push({ headline, body });
  }
  return summaries;
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const POST: APIRoute = async ({ request }) => {
  const botEnv = toBotEnv(env);
  const body = await readJsonObject(request);
  if (body === null) {
    return errorResponse('BAD_REQUEST', 'Expected an application/json object', 400);
  }

  const date = dateKeyField(body, 'date');
  if (date === null || parseDateKey(date) === null) {
    return errorResponse('BAD_REQUEST', 'date must be a valid YYYY-MM-DD date', 400);
  }

  const db = requireDb(botEnv);
  const workspaceId = 'deployd';
  const priorityRaw = body['priority'];
  const priority: ApprovalPriority = priorityRaw === 'urgent' ? 'urgent' : 'normal';

  try {
    const workspace = await getWorkspace(db, workspaceId);
    if (workspace === null) {
      return errorResponse('NOT_FOUND', 'Workspace not found', 404);
    }

    const slotAt = zonedHourToUtc(
      date,
      workspace.target_publish_hour,
      workspace.target_publish_tz,
    );
    const weekday = weekdayShort(date, workspace.target_publish_tz);

    const itemIdRaw = body['itemId'];
    if (itemIdRaw !== undefined && itemIdRaw !== null) {
      const itemId = integerField(body, 'itemId', 1, 2147483647);
      if (itemId === null) {
        return errorResponse('BAD_REQUEST', 'itemId must be a positive integer', 400);
      }
      const item = await getItemById(db, itemId);
      if (item === null) {
        return errorResponse('NOT_FOUND', `Item ${itemId} not found`, 404);
      }

      const payload = JSON.stringify({
        action: 'reschedule',
        itemId,
        date,
        publishedAt: slotAt,
        title: item.title,
      });
      const title = `Move: ${item.title}`;
      const summary = `Move item #${itemId} to ${weekday}, ${date} at ${workspace.target_publish_hour}:00 AM ${workspace.target_publish_tz}.`;

      const result = await db
        .prepare(
          `INSERT INTO ApprovalItem
             (workspace_id, source, category, title, summary, payload_json, status, priority, created_at)
           VALUES (?, 'scheduler', 'publish_edition', ?, ?, ?, 'pending', ?, ?)`,
        )
        .bind(workspaceId, title, summary, payload, priority, isoNow())
        .run();

      const approvalId = Number(result.meta.last_row_id ?? 0);
      let escalated = false;
      if (priority === 'urgent') {
        const escalation = await escalateApproval(db, botEnv, approvalId, workspaceId, null);
        escalated = escalation.telegram.sent;
      }

      return jsonResponse(
        {
          ok: true,
          approvalId,
          date,
          slotAt,
          mode: 'reschedule',
          priority,
          escalated,
        },
        201,
      );
    }

    const title = stringField(body, 'title', 200);
    if (title === null) {
      return errorResponse('BAD_REQUEST', 'title is required (1–200 characters)', 400);
    }

    const originalUrl = stringField(body, 'originalUrl', 500);
    if (originalUrl === null || !isHttpUrl(originalUrl)) {
      return errorResponse('BAD_REQUEST', 'originalUrl must be an http(s) URL', 400);
    }

    const categoryRaw = stringField(body, 'category', 32);
    if (categoryRaw === null || !isCategorySlug(categoryRaw)) {
      return errorResponse(
        'BAD_REQUEST',
        'category must be web-dev, mobile-dev, ai-ml, or devops',
        400,
      );
    }

    const sourceId = integerField(body, 'sourceId', 1, 2147483647);
    if (sourceId === null) {
      return errorResponse('BAD_REQUEST', 'sourceId must be a positive integer', 400);
    }
    const source = await getSourceById(db, sourceId);
    if (source === null) {
      return errorResponse('NOT_FOUND', `Source ${sourceId} not found`, 404);
    }
    const category = await getCategoryBySlug(db, categoryRaw);
    if (category === null) {
      return errorResponse('NOT_FOUND', `Category ${categoryRaw} not found`, 404);
    }

    const kindRaw = body['kind'];
    const kind =
      typeof kindRaw === 'string' && isItemKind(kindRaw) ? kindRaw : ('article' as ItemKind);

    const summaries = parseSummaries(body['summaries']);
    if (summaries === null) {
      return errorResponse(
        'BAD_REQUEST',
        'summaries must be at most 5 bullets with headline (≤160) and body (≤900)',
        400,
      );
    }

    const payload = JSON.stringify({
      action: 'create',
      date,
      publishedAt: slotAt,
      title,
      originalUrl,
      category: categoryRaw,
      sourceId,
      kind,
      summaries,
    });
    const approvalTitle = `Publish: ${title}`;
    const approvalSummary = `Staged for ${weekday}, ${date} at ${workspace.target_publish_hour}:00 AM ${workspace.target_publish_tz}.`;

    const result = await db
      .prepare(
        `INSERT INTO ApprovalItem
           (workspace_id, source, category, title, summary, payload_json, status, priority, created_at)
         VALUES (?, 'scheduler', 'publish_edition', ?, ?, ?, 'pending', ?, ?)`,
      )
      .bind(workspaceId, approvalTitle, approvalSummary, payload, priority, isoNow())
      .run();

    const approvalId = Number(result.meta.last_row_id ?? 0);
    let escalated = false;
    if (priority === 'urgent') {
      const escalation = await escalateApproval(db, botEnv, approvalId, workspaceId, null);
      escalated = escalation.telegram.sent;
    }

    return jsonResponse(
      {
        ok: true,
        approvalId,
        date,
        slotAt,
        mode: 'create',
        priority,
        escalated,
      },
      201,
    );
  } catch (error) {
    console.error('[API_ERROR]', 'POST /api/bot/items/schedule', error);
    return errorResponse('INTERNAL_ERROR', 'Failed to stage item into the runway', 500);
  }
};
