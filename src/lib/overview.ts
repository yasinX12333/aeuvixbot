/**
 * Aggregates the single control-plane payload used by both `/api/bot/overview`
 * and the server-rendered dashboard.
 */

import {
  countOpenJobs,
  countPendingApprovals,
  countPulseResponses,
  countUrgentApprovals,
  getWorkspace,
  listActiveSponsors,
  listCategories,
  listPendingApprovals,
  listRecentJobs,
  listRecentSuggestions,
  listRunwayItems,
  listSources,
  suggestionBreakdown,
} from './db';
import type { AggRow } from './db';
import { DbError } from './db';
import {
  addDays,
  isoNow,
  monthDayShort,
  parseDateKey,
  weekdayShort,
  zonedDateKey,
  zonedHourToUtc,
} from './time';
import type {
  ApprovalItem,
  BreakdownEntry,
  MediaKit,
  Overview,
  RunwaySlot,
  RunwayStatus,
} from './types';

const ROLE_LABELS: Readonly<Record<string, string>> = {
  student: 'Student',
  engineer: 'Engineer',
  'tech-lead': 'Tech lead',
  'founder-exec': 'Founder / exec',
  other: 'Other',
};

const BUYING_LABELS: Readonly<Record<string, string>> = {
  personal: 'Personal use',
  recommend: 'Recommends tools',
  'approve-buy': 'Approves budget',
};

const TEAM_LABELS: Readonly<Record<string, string>> = {
  solo: 'Solo',
  'startup-2-50': 'Startup 2–50',
  'enterprise-50-plus': 'Enterprise 50+',
};

const CONTENT_LABELS: Readonly<Record<string, string>> = {
  'deep-dives': 'Deep dives',
  'ai-models': 'AI models',
  'devops-infra': 'DevOps infra',
  'shifttab-video': 'Shifttab video',
  'audio-briefings': 'Audio briefings',
};

function toBreakdown(
  rows: readonly AggRow[],
  labels: Readonly<Record<string, string>>,
  total: number,
): BreakdownEntry[] {
  const counts = new Map<string, number>();
  for (const row of rows) {
    counts.set(row.bucket, row.total);
  }
  return Object.entries(labels).map(([key, label]) => {
    const count = counts.get(key) ?? 0;
    const percent = total === 0 ? 0 : Math.round((count / total) * 1000) / 10;
    return { key, label, count, percent };
  });
}

function formatBreakdown(entries: readonly BreakdownEntry[]): string {
  const active = entries.filter((entry) => entry.count > 0);
  if (active.length === 0) return 'No data yet';
  return active.map((entry) => `${entry.label} ${entry.percent}%`).join(' · ');
}

function buildMediaKit(
  total: number,
  role: BreakdownEntry[],
  buyingInfluence: BreakdownEntry[],
  teamSize: BreakdownEntry[],
  contentPreference: BreakdownEntry[],
): MediaKit {
  const ranked = [...contentPreference].sort(
    (left, right) => right.count - left.count || left.label.localeCompare(right.label),
  );
  const leader = ranked[0] ?? null;
  const topContentPreference = leader !== null && leader.count > 0 ? leader : null;

  const lines = [
    `Deployd Reader Pulse — ${total} response${total === 1 ? '' : 's'}`,
    `Role: ${formatBreakdown(role)}`,
    `Buying influence: ${formatBreakdown(buyingInfluence)}`,
    `Team size: ${formatBreakdown(teamSize)}`,
    `Top content preference: ${
      topContentPreference === null
        ? 'No data yet'
        : `${topContentPreference.label} (${topContentPreference.percent}%)`
    }`,
  ];

  return {
    totalResponses: total,
    role,
    buyingInfluence,
    teamSize,
    contentPreference,
    topContentPreference,
    summaryText: lines.join('\n'),
  };
}

function payloadDate(payloadJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(payloadJson);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    const date = (parsed as Record<string, unknown>)['date'];
    if (typeof date !== 'string') return null;
    return parseDateKey(date) === null ? null : date;
  } catch {
    return null;
  }
}

function buildRunway(
  dates: readonly string[],
  timeZone: string,
  publishHour: number,
  items: Awaited<ReturnType<typeof listRunwayItems>>,
  approvals: readonly ApprovalItem[],
): RunwaySlot[] {
  const itemsByDate = new Map<string, (typeof items)[number]>();
  for (const item of items) {
    itemsByDate.set(item.published_date, item);
  }

  const pendingByDate = new Map<string, ApprovalItem>();
  for (const approval of approvals) {
    if (approval.category !== 'publish_edition' || approval.status !== 'pending') continue;
    const date = payloadDate(approval.payload_json);
    if (date !== null && !pendingByDate.has(date)) {
      pendingByDate.set(date, approval);
    }
  }

  return dates.map((date) => {
    const item = itemsByDate.get(date) ?? null;
    const pending = pendingByDate.get(date) ?? null;
    let status: RunwayStatus = 'red';
    if (pending !== null) status = 'amber';
    else if (item !== null) status = 'green';

    return {
      date,
      weekday: weekdayShort(date, timeZone),
      shortDate: monthDayShort(date, timeZone),
      slotAt: zonedHourToUtc(date, publishHour, timeZone),
      status,
      item,
      pendingApproval:
        pending === null ? null : { id: pending.id, title: pending.title },
    };
  });
}

export async function buildOverview(
  db: D1Database,
  workspaceId: string,
  now: Date = new Date(),
): Promise<Overview> {
  const workspace = await getWorkspace(db, workspaceId);
  if (workspace === null) {
    throw new DbError('WORKSPACE_NOT_FOUND', `Workspace not found: ${workspaceId}`);
  }

  const timeZone = workspace.target_publish_tz;
  const publishHour = workspace.target_publish_hour;
  const startDate = zonedDateKey(now, timeZone);
  const dates: string[] = [];
  for (let offset = 0; offset < 7; offset += 1) {
    dates.push(addDays(startDate, offset));
  }
  const endDate = dates[dates.length - 1] ?? startDate;

  const [
    items,
    approvals,
    sponsors,
    jobs,
    suggestions,
    categories,
    sources,
    roleRows,
    buyingRows,
    teamRows,
    contentRows,
    totalResponses,
    pendingApprovals,
    urgentApprovals,
    openJobs,
  ] = await Promise.all([
    listRunwayItems(db, startDate, endDate),
    listPendingApprovals(db, workspaceId),
    listActiveSponsors(db, startDate),
    listRecentJobs(db, workspaceId),
    listRecentSuggestions(db, 10),
    listCategories(db),
    listSources(db),
    suggestionBreakdown(db, 'role'),
    suggestionBreakdown(db, 'buying_influence'),
    suggestionBreakdown(db, 'team_size'),
    suggestionBreakdown(db, 'content_preference'),
    countPulseResponses(db),
    countPendingApprovals(db, workspaceId),
    countUrgentApprovals(db, workspaceId),
    countOpenJobs(db, workspaceId),
  ]);

  const runway = buildRunway(dates, timeZone, publishHour, items, approvals);
  const mediaKit = buildMediaKit(
    totalResponses,
    toBreakdown(roleRows, ROLE_LABELS, totalResponses),
    toBreakdown(buyingRows, BUYING_LABELS, totalResponses),
    toBreakdown(teamRows, TEAM_LABELS, totalResponses),
    toBreakdown(contentRows, CONTENT_LABELS, totalResponses),
  );

  return {
    workspace,
    generatedAt: isoNow(now),
    timezone: timeZone,
    publishHour,
    runway,
    approvals,
    sponsors,
    mediaKit,
    jobs,
    suggestions,
    categories,
    sources,
    counts: {
      scheduledSlots: runway.filter((slot) => slot.status === 'green').length,
      pendingApprovals,
      urgentApprovals,
      openJobs,
      activeSponsors: sponsors.length,
    },
  };
}
