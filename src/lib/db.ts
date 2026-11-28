/**
 * Typed D1 accessors for the aeuviXbot control plane.
 *
 * The cockpit shares Deployd's production database. Reads stay explicit and
 * every helper logs a tagged error before throwing `DbError`.
 */

import type { BotEnv } from './env';
import type {
  ApprovalItem,
  ApprovalPriority,
  BotJob,
  CategoryOption,
  RunwayItem,
  SponsorSlot,
  SuggestionItem,
  Workspace,
} from './types';

export class DbError extends Error {
  readonly code: string;

  constructor(code: string, message: string, cause?: unknown) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = 'DbError';
    this.code = code;
  }
}

function reportDbError(code: string, message: string, error: unknown): never {
  console.error('[DB_ERROR]', code, message, error);
  throw new DbError(code, message, error);
}

export function requireDb(env: BotEnv): D1Database {
  if (env.DB === undefined) {
    throw new DbError('DB_MISSING', 'D1 binding DB is not configured for aeuviXbot');
  }
  return env.DB;
}

export interface WorkspaceRow extends Workspace {}

export interface ApprovalRow extends ApprovalItem {}

export interface JobRow extends BotJob {}

export interface SponsorRow extends SponsorSlot {}

export interface SuggestionRow extends SuggestionItem {}

export interface AggRow {
  bucket: string;
  total: number;
}

export interface CategoryRow {
  id: number;
  slug: CategoryOption['slug'];
  name: string;
}

export interface SourceRow {
  id: number;
  name: string;
  domain: string;
}

export interface ItemRow {
  id: number;
  category_id: number;
  source_id: number;
  slug: string;
  title: string;
  original_url: string;
  kind: RunwayItem['kind'];
  published_date: string;
  published_at: string;
}

export async function getWorkspace(
  db: D1Database,
  workspaceId: string,
): Promise<WorkspaceRow | null> {
  try {
    return await db
      .prepare(
        `SELECT id, name, owner_email, plan, target_publish_tz, target_publish_hour, created_at
         FROM Workspace
         WHERE id = ?`,
      )
      .bind(workspaceId)
      .first<WorkspaceRow>();
  } catch (error) {
    reportDbError('WORKSPACE_READ_FAILED', 'Failed to read workspace', error);
  }
}

export async function listCategories(db: D1Database): Promise<CategoryRow[]> {
  try {
    const result = await db
      .prepare(`SELECT id, slug, name FROM Category ORDER BY id ASC`)
      .all<CategoryRow>();
    return result.results;
  } catch (error) {
    reportDbError('CATEGORY_READ_FAILED', 'Failed to read categories', error);
  }
}

export async function listSources(db: D1Database): Promise<SourceRow[]> {
  try {
    const result = await db
      .prepare(`SELECT id, name, domain FROM Source ORDER BY name ASC`)
      .all<SourceRow>();
    return result.results;
  } catch (error) {
    reportDbError('SOURCE_READ_FAILED', 'Failed to read sources', error);
  }
}

export async function listRunwayItems(
  db: D1Database,
  startDate: string,
  endDate: string,
): Promise<RunwayItem[]> {
  try {
    const result = await db
      .prepare(
        `SELECT
           i.id,
           i.slug,
           i.title,
           i.original_url,
           i.kind,
           i.published_date,
           i.published_at,
           c.slug AS category_slug,
           c.name AS category_name,
           s.name AS source_name
         FROM Item i
         JOIN Category c ON c.id = i.category_id
         JOIN Source s ON s.id = i.source_id
         WHERE i.published_date BETWEEN ? AND ?
         ORDER BY i.published_date ASC, i.published_at ASC`,
      )
      .bind(startDate, endDate)
      .all<RunwayItem>();
    return result.results;
  } catch (error) {
    reportDbError('RUNWAY_READ_FAILED', 'Failed to read runway items', error);
  }
}

export async function listPendingApprovals(
  db: D1Database,
  workspaceId: string,
  limit = 50,
): Promise<ApprovalRow[]> {
  try {
    const result = await db
      .prepare(
        `SELECT id, workspace_id, source, category, title, summary, payload_json, status,
                priority, telegram_message_id, discord_message_id, decided_at, created_at
         FROM ApprovalItem
         WHERE workspace_id = ? AND status = 'pending'
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(workspaceId, limit)
      .all<ApprovalRow>();
    return result.results;
  } catch (error) {
    reportDbError('APPROVAL_READ_FAILED', 'Failed to read approval queue', error);
  }
}

export async function getApproval(
  db: D1Database,
  id: number,
  workspaceId: string,
): Promise<ApprovalRow | null> {
  try {
    return await db
      .prepare(
        `SELECT id, workspace_id, source, category, title, summary, payload_json, status,
                priority, telegram_message_id, discord_message_id, decided_at, created_at
         FROM ApprovalItem
         WHERE id = ? AND workspace_id = ?`,
      )
      .bind(id, workspaceId)
      .first<ApprovalRow>();
  } catch (error) {
    reportDbError('APPROVAL_READ_FAILED', 'Failed to read approval', error);
  }
}

export async function countPendingApprovals(
  db: D1Database,
  workspaceId: string,
): Promise<number> {
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM ApprovalItem WHERE workspace_id = ? AND status = 'pending'`,
      )
      .bind(workspaceId)
      .first<{ total: number }>();
    return row?.total ?? 0;
  } catch (error) {
    reportDbError('APPROVAL_COUNT_FAILED', 'Failed to count approvals', error);
  }
}

export async function countUrgentApprovals(
  db: D1Database,
  workspaceId: string,
): Promise<number> {
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM ApprovalItem
         WHERE workspace_id = ? AND status = 'pending' AND priority = 'urgent'`,
      )
      .bind(workspaceId)
      .first<{ total: number }>();
    return row?.total ?? 0;
  } catch (error) {
    reportDbError('APPROVAL_COUNT_FAILED', 'Failed to count urgent approvals', error);
  }
}

export async function updateApprovalPriority(
  db: D1Database,
  id: number,
  workspaceId: string,
  priority: ApprovalPriority,
): Promise<boolean> {
  try {
    const result = await db
      .prepare(
        `UPDATE ApprovalItem SET priority = ?
         WHERE id = ? AND workspace_id = ? AND status = 'pending'`,
      )
      .bind(priority, id, workspaceId)
      .run();
    return (result.meta.changes ?? 0) > 0;
  } catch (error) {
    reportDbError('APPROVAL_UPDATE_FAILED', 'Failed to update approval priority', error);
  }
}

export async function setTelegramMessageId(
  db: D1Database,
  id: number,
  workspaceId: string,
  messageId: string,
): Promise<void> {
  try {
    await db
      .prepare(
        `UPDATE ApprovalItem SET telegram_message_id = ?
         WHERE id = ? AND workspace_id = ?`,
      )
      .bind(messageId, id, workspaceId)
      .run();
  } catch (error) {
    reportDbError('APPROVAL_UPDATE_FAILED', 'Failed to store Telegram message id', error);
  }
}

export async function listRecentSuggestions(
  db: D1Database,
  limit = 10,
): Promise<SuggestionRow[]> {
  try {
    const result = await db
      .prepare(
        `SELECT id, kind, message, content_preference, role, buying_influence, team_size, created_at
         FROM Suggestion
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(limit)
      .all<SuggestionRow>();
    return result.results;
  } catch (error) {
    reportDbError('SUGGESTION_READ_FAILED', 'Failed to read Reader Pulse suggestions', error);
  }
}

export async function listActiveSponsors(
  db: D1Database,
  today: string,
): Promise<SponsorRow[]> {
  try {
    const result = await db
      .prepare(
        `SELECT id, sponsor_name, headline, cta_text, cta_url, active_from, active_until
         FROM SponsorSegment
         WHERE active_from <= ? AND active_until >= ?
         ORDER BY active_from ASC, id ASC`,
      )
      .bind(today, today)
      .all<SponsorRow>();
    return result.results;
  } catch (error) {
    reportDbError('SPONSOR_READ_FAILED', 'Failed to read sponsor slots', error);
  }
}

export async function listRecentJobs(
  db: D1Database,
  workspaceId: string,
  limit = 12,
): Promise<JobRow[]> {
  try {
    const result = await db
      .prepare(
        `SELECT id, workspace_id, job_type, target_repo, prompt_or_payload, status,
                result_url, result_summary, approval_id, created_at, updated_at
         FROM BotJob
         WHERE workspace_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(workspaceId, limit)
      .all<JobRow>();
    return result.results;
  } catch (error) {
    reportDbError('JOB_READ_FAILED', 'Failed to read job history', error);
  }
}

export async function countOpenJobs(db: D1Database, workspaceId: string): Promise<number> {
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total FROM BotJob
         WHERE workspace_id = ? AND status IN ('awaiting_approval', 'queued', 'running')`,
      )
      .bind(workspaceId)
      .first<{ total: number }>();
    return row?.total ?? 0;
  } catch (error) {
    reportDbError('JOB_COUNT_FAILED', 'Failed to count open jobs', error);
  }
}

export type SuggestionColumn = 'role' | 'buying_influence' | 'team_size' | 'content_preference';

const SUGGESTION_COLUMNS: readonly SuggestionColumn[] = [
  'role',
  'buying_influence',
  'team_size',
  'content_preference',
];

export async function suggestionBreakdown(
  db: D1Database,
  column: SuggestionColumn,
): Promise<AggRow[]> {
  if (!SUGGESTION_COLUMNS.includes(column)) {
    throw new DbError('INVALID_COLUMN', `Unsupported Suggestion column: ${column}`);
  }
  try {
    const result = await db
      .prepare(
        `SELECT ${column} AS bucket, COUNT(*) AS total
         FROM Suggestion
         WHERE ${column} IS NOT NULL
         GROUP BY ${column}
         ORDER BY total DESC`,
      )
      .all<AggRow>();
    return result.results;
  } catch (error) {
    reportDbError('PULSE_READ_FAILED', `Failed to aggregate Suggestion.${column}`, error);
  }
}

export async function countPulseResponses(db: D1Database): Promise<number> {
  try {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS total
         FROM Suggestion
         WHERE role IS NOT NULL
            OR buying_influence IS NOT NULL
            OR team_size IS NOT NULL
            OR content_preference IS NOT NULL`,
      )
      .first<{ total: number }>();
    return row?.total ?? 0;
  } catch (error) {
    reportDbError('PULSE_COUNT_FAILED', 'Failed to count Reader Pulse responses', error);
  }
}

export async function getItemById(db: D1Database, id: number): Promise<ItemRow | null> {
  try {
    return await db
      .prepare(
        `SELECT id, category_id, source_id, slug, title, original_url, kind, published_date, published_at
         FROM Item
         WHERE id = ?`,
      )
      .bind(id)
      .first<ItemRow>();
  } catch (error) {
    reportDbError('ITEM_READ_FAILED', 'Failed to read item', error);
  }
}

export async function itemSlugExists(db: D1Database, slug: string): Promise<boolean> {
  try {
    const row = await db
      .prepare(`SELECT 1 AS present FROM Item WHERE slug = ? LIMIT 1`)
      .bind(slug)
      .first<{ present: number }>();
    return row !== null;
  } catch (error) {
    reportDbError('SLUG_READ_FAILED', 'Failed to check item slug', error);
  }
}

export async function getCategoryBySlug(
  db: D1Database,
  slug: string,
): Promise<CategoryRow | null> {
  try {
    return await db
      .prepare(`SELECT id, slug, name FROM Category WHERE slug = ?`)
      .bind(slug)
      .first<CategoryRow>();
  } catch (error) {
    reportDbError('CATEGORY_READ_FAILED', 'Failed to read category', error);
  }
}

export async function getSourceById(db: D1Database, id: number): Promise<SourceRow | null> {
  try {
    return await db
      .prepare(`SELECT id, name, domain FROM Source WHERE id = ?`)
      .bind(id)
      .first<SourceRow>();
  } catch (error) {
    reportDbError('SOURCE_READ_FAILED', 'Failed to read source', error);
  }
}
