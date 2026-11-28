/**
 * Shared approval decision engine.
 *
 * Used by the authenticated cockpit route and the Telegram webhook so both
 * surfaces execute the exact same atomic D1 transitions.
 */

import {
  getApproval,
  getCategoryBySlug,
  getItemById,
  getSourceById,
  itemSlugExists,
} from './db';
import { isoNow, parseDateKey } from './time';
import type { ApprovalStatus, CategorySlug, ItemKind } from './types';

export type Decision = 'approve' | 'reject';

export interface DecideInput {
  approvalId: number;
  decision: Decision;
  workspaceId: string;
}

export type DecideOutcome =
  | {
      ok: true;
      approvalId: number;
      decision: Decision;
      status: ApprovalStatus;
      applied: boolean;
    }
  | {
      ok: false;
      httpStatus: number;
      code: string;
      message: string;
    };

interface ScheduleSummary {
  headline: string;
  body: string;
}

interface ParsedSchedulePayload {
  action: 'create' | 'reschedule';
  date: string;
  publishedAt: string;
  itemId: number | null;
  title: string;
  originalUrl: string | null;
  category: CategorySlug | null;
  sourceId: number | null;
  kind: ItemKind;
  summaries: ScheduleSummary[];
}

const CATEGORY_SLUGS: readonly CategorySlug[] = ['web-dev', 'mobile-dev', 'ai-ml', 'devops'];
const ITEM_KINDS: readonly ItemKind[] = ['article', 'release', 'paper', 'tool', 'shifttab'];

function isCategorySlug(value: string): value is CategorySlug {
  return (CATEGORY_SLUGS as readonly string[]).includes(value);
}

function isItemKind(value: string): value is ItemKind {
  return (ITEM_KINDS as readonly string[]).includes(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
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

function parsePayload(raw: string): ParsedSchedulePayload | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(value)) return null;

  const actionRaw = value['action'];
  const action = actionRaw === 'create' || actionRaw === 'reschedule' ? actionRaw : null;
  if (action === null) return null;

  const date = value['date'];
  if (typeof date !== 'string' || parseDateKey(date) === null) return null;

  const publishedAt = value['publishedAt'];
  if (typeof publishedAt !== 'string' || Number.isNaN(Date.parse(publishedAt))) return null;

  const titleRaw = value['title'];
  const title = typeof titleRaw === 'string' ? titleRaw.trim() : '';
  if (title.length === 0 || title.length > 200) return null;

  const itemIdRaw = value['itemId'];
  const itemId =
    typeof itemIdRaw === 'number' && Number.isInteger(itemIdRaw) ? itemIdRaw : null;

  const originalUrlRaw = value['originalUrl'];
  const originalUrl = typeof originalUrlRaw === 'string' ? originalUrlRaw : null;

  const categoryRaw = value['category'];
  const category =
    typeof categoryRaw === 'string' && isCategorySlug(categoryRaw) ? categoryRaw : null;

  const sourceIdRaw = value['sourceId'];
  const sourceId =
    typeof sourceIdRaw === 'number' && Number.isInteger(sourceIdRaw) ? sourceIdRaw : null;

  const kindRaw = value['kind'];
  const kind =
    typeof kindRaw === 'string' && isItemKind(kindRaw) ? kindRaw : ('article' as ItemKind);

  const summaries = parseSummaries(value['summaries']);
  if (summaries === null) return null;

  return {
    action,
    date,
    publishedAt,
    itemId,
    title,
    originalUrl,
    category,
    sourceId,
    kind,
    summaries,
  };
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

async function uniqueSlug(db: D1Database, base: string): Promise<string> {
  const seed = base.length > 0 ? base : `edition-${Date.now()}`;
  if (!(await itemSlugExists(db, seed))) return seed;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const candidate = `${seed.slice(0, 86)}-${suffix}`;
    if (!(await itemSlugExists(db, candidate))) return candidate;
  }
  return `${seed.slice(0, 80)}-${Date.now()}`;
}

function failure(httpStatus: number, code: string, message: string): DecideOutcome {
  return { ok: false, httpStatus, code, message };
}

export async function decideApproval(
  db: D1Database,
  input: DecideInput,
): Promise<DecideOutcome> {
  const { approvalId, decision, workspaceId } = input;

  const approval = await getApproval(db, approvalId, workspaceId);
  if (approval === null) {
    return failure(404, 'NOT_FOUND', 'Approval not found');
  }
  if (approval.status !== 'pending') {
    return failure(409, 'CONFLICT', `Approval is already ${approval.status}`);
  }

  const now = isoNow();

  if (decision === 'reject') {
    const results = await db.batch([
      db
        .prepare(
          `UPDATE ApprovalItem
           SET status = 'rejected', decided_at = ?
           WHERE id = ? AND workspace_id = ? AND status = 'pending'`,
        )
        .bind(now, approvalId, workspaceId),
      db
        .prepare(
          `UPDATE BotJob
           SET status = 'failed', result_summary = 'Rejected by operator', updated_at = ?
           WHERE approval_id = ? AND workspace_id = ? AND status = 'awaiting_approval'`,
        )
        .bind(now, approvalId, workspaceId),
    ]);

    if ((results[0]?.meta.changes ?? 0) === 0) {
      return failure(409, 'CONFLICT', 'Approval was already decided');
    }

    return {
      ok: true,
      approvalId,
      decision: 'reject',
      status: 'rejected',
      applied: false,
    };
  }

  if (approval.category === 'publish_edition') {
    const payload = parsePayload(approval.payload_json);
    if (payload === null) {
      return failure(422, 'INVALID_PAYLOAD', 'Approval payload is malformed');
    }

    if (payload.action === 'create') {
      if (
        payload.originalUrl === null ||
        payload.category === null ||
        payload.sourceId === null
      ) {
        return failure(422, 'INVALID_PAYLOAD', 'Create payload is incomplete');
      }

      const category = await getCategoryBySlug(db, payload.category);
      if (category === null) {
        return failure(422, 'INVALID_PAYLOAD', 'Category no longer exists');
      }
      const source = await getSourceById(db, payload.sourceId);
      if (source === null) {
        return failure(422, 'INVALID_PAYLOAD', 'Source no longer exists');
      }

      const baseSlug = `${payload.category}-${payload.date}-${slugify(payload.title)}`;
      const slug = await uniqueSlug(db, baseSlug);

      const statements = [
        db
          .prepare(
            `INSERT INTO Item
               (category_id, source_id, slug, title, original_url, kind,
                published_date, published_at, reading_time_sec)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, 240)`,
          )
          .bind(
            category.id,
            source.id,
            slug,
            payload.title,
            payload.originalUrl,
            payload.kind,
            payload.date,
            payload.publishedAt,
          ),
        ...payload.summaries.map((summary, index) =>
          db
            .prepare(
              `INSERT INTO Summary (item_id, bullet_index, headline, body)
               SELECT id, ?, ?, ? FROM Item WHERE slug = ?`,
            )
            .bind(index + 1, summary.headline, summary.body, slug),
        ),
        db
          .prepare(
            `UPDATE ApprovalItem
             SET status = 'executed', decided_at = ?
             WHERE id = ? AND workspace_id = ? AND status = 'pending'`,
          )
          .bind(now, approvalId, workspaceId),
        db
          .prepare(
            `UPDATE BotJob
             SET status = 'queued', updated_at = ?
             WHERE approval_id = ? AND workspace_id = ? AND status = 'awaiting_approval'`,
          )
          .bind(now, approvalId, workspaceId),
      ];

      const results = await db.batch(statements);
      const decisionIndex = payload.summaries.length + 1;
      if ((results[decisionIndex]?.meta.changes ?? 0) === 0) {
        return failure(409, 'CONFLICT', 'Approval was already decided');
      }

      return {
        ok: true,
        approvalId,
        decision: 'approve',
        status: 'executed',
        applied: true,
      };
    }

    if (payload.itemId === null) {
      return failure(422, 'INVALID_PAYLOAD', 'Reschedule payload is missing itemId');
    }
    const item = await getItemById(db, payload.itemId);
    if (item === null) {
      return failure(404, 'NOT_FOUND', 'Item no longer exists');
    }

    const results = await db.batch([
      db
        .prepare(`UPDATE Item SET published_date = ?, published_at = ? WHERE id = ?`)
        .bind(payload.date, payload.publishedAt, payload.itemId),
      db
        .prepare(
          `UPDATE ApprovalItem
           SET status = 'executed', decided_at = ?
           WHERE id = ? AND workspace_id = ? AND status = 'pending'`,
        )
        .bind(now, approvalId, workspaceId),
      db
        .prepare(
          `UPDATE BotJob
           SET status = 'queued', updated_at = ?
           WHERE approval_id = ? AND workspace_id = ? AND status = 'awaiting_approval'`,
        )
        .bind(now, approvalId, workspaceId),
    ]);

    if ((results[1]?.meta.changes ?? 0) === 0) {
      return failure(409, 'CONFLICT', 'Approval was already decided');
    }

    return {
      ok: true,
      approvalId,
      decision: 'approve',
      status: 'executed',
      applied: true,
    };
  }

  const results = await db.batch([
    db
      .prepare(
        `UPDATE ApprovalItem
         SET status = 'approved', decided_at = ?
         WHERE id = ? AND workspace_id = ? AND status = 'pending'`,
      )
      .bind(now, approvalId, workspaceId),
    db
      .prepare(
        `UPDATE BotJob
         SET status = 'queued', updated_at = ?
         WHERE approval_id = ? AND workspace_id = ? AND status = 'awaiting_approval'`,
      )
      .bind(now, approvalId, workspaceId),
  ]);

  if ((results[0]?.meta.changes ?? 0) === 0) {
    return failure(409, 'CONFLICT', 'Approval was already decided');
  }

  return {
    ok: true,
    approvalId,
    decision: 'approve',
    status: 'approved',
    applied: false,
  };
}
