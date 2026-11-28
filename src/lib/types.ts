/**
 * aeuviXbot control-plane types.
 *
 * Column names mirror `migrations/0010_aeuvixbot_core.sql` and Deployd's
 * existing `Item` / `Suggestion` / `SponsorSegment` tables.
 */

export type WorkspacePlan = 'founder' | 'pro' | 'team';

export type ApprovalSource = 'email' | 'github_actions' | 'opencode' | 'scheduler' | 'youtube';

export type ApprovalCategory =
  | 'publish_edition'
  | 'sponsor_reply'
  | 'code_pr'
  | 'youtube_update'
  | 'general';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed';

export type ApprovalPriority = 'normal' | 'urgent';

export type JobType = 'opencode_task' | 'ingest_news' | 'sponsor_pitch' | 'youtube_sync';

export type JobStatus = 'awaiting_approval' | 'queued' | 'running' | 'succeeded' | 'failed';

export type RunwayStatus = 'green' | 'amber' | 'red';

export type CategorySlug = 'web-dev' | 'mobile-dev' | 'ai-ml' | 'devops';

export type ItemKind = 'article' | 'release' | 'paper' | 'tool' | 'shifttab';

export interface Workspace {
  id: string;
  name: string;
  owner_email: string;
  plan: WorkspacePlan;
  target_publish_tz: string;
  target_publish_hour: number;
  created_at: string;
}

export interface ApprovalItem {
  id: number;
  workspace_id: string;
  source: ApprovalSource;
  category: ApprovalCategory;
  title: string;
  summary: string;
  payload_json: string;
  status: ApprovalStatus;
  priority: ApprovalPriority;
  telegram_message_id: string | null;
  discord_message_id: string | null;
  decided_at: string | null;
  created_at: string;
}

export interface BotJob {
  id: number;
  workspace_id: string;
  job_type: JobType;
  target_repo: string | null;
  prompt_or_payload: string;
  status: JobStatus;
  result_url: string | null;
  result_summary: string | null;
  approval_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface SponsorSlot {
  id: number;
  sponsor_name: string;
  headline: string;
  cta_text: string;
  cta_url: string;
  active_from: string;
  active_until: string;
}

export interface RunwayItem {
  id: number;
  slug: string;
  title: string;
  original_url: string;
  kind: ItemKind;
  published_date: string;
  published_at: string;
  category_slug: CategorySlug;
  category_name: string;
  source_name: string;
}

export interface CategoryOption {
  id: number;
  slug: CategorySlug;
  name: string;
}

export interface SourceOption {
  id: number;
  name: string;
  domain: string;
}

export interface BreakdownEntry {
  key: string;
  label: string;
  count: number;
  percent: number;
}

export interface MediaKit {
  totalResponses: number;
  role: BreakdownEntry[];
  buyingInfluence: BreakdownEntry[];
  teamSize: BreakdownEntry[];
  contentPreference: BreakdownEntry[];
  topContentPreference: BreakdownEntry | null;
  summaryText: string;
}

export interface PendingApprovalRef {
  id: number;
  title: string;
}

export type SuggestionKind = 'feature' | 'news-tip' | 'bug' | 'general';

export interface SuggestionItem {
  id: number;
  kind: SuggestionKind;
  message: string;
  content_preference: string | null;
  role: string | null;
  buying_influence: string | null;
  team_size: string | null;
  created_at: string;
}

export interface RunwaySlot {
  date: string;
  weekday: string;
  shortDate: string;
  slotAt: string;
  status: RunwayStatus;
  item: RunwayItem | null;
  pendingApproval: PendingApprovalRef | null;
}

export interface OverviewCounts {
  scheduledSlots: number;
  pendingApprovals: number;
  urgentApprovals: number;
  openJobs: number;
  activeSponsors: number;
}

export interface Overview {
  workspace: Workspace;
  generatedAt: string;
  timezone: string;
  publishHour: number;
  runway: RunwaySlot[];
  approvals: ApprovalItem[];
  sponsors: SponsorSlot[];
  mediaKit: MediaKit;
  jobs: BotJob[];
  suggestions: SuggestionItem[];
  categories: CategoryOption[];
  sources: SourceOption[];
  counts: OverviewCounts;
}

export interface AskContextSummary {
  scheduledSlots: number;
  emptySlots: number;
  pendingApprovals: number;
  urgentApprovals: number;
  openJobs: number;
  runningJobs: number;
  failedJobs: number;
  pulseResponses: number;
  topContentPreference: string | null;
  latestSuggestion: string | null;
}

export interface AskDiagnostics {
  hasGeminiKey: boolean;
  hasGroqKey: boolean;
  geminiError: string;
  groqError: string;
}

export interface AskResult {
  ok: true;
  briefing: string;
  source: 'gemini' | 'groq' | 'fallback';
  model: string | null;
  words: number;
  generatedAt: string;
  question: string | null;
  context: AskContextSummary;
  error: number | null;
  diagnostics: AskDiagnostics;
}

export interface ApprovalDecisionResult {
  ok: true;
  approvalId: number;
  decision: 'approve' | 'reject';
  status: ApprovalStatus;
  applied: boolean;
}

export interface QueuedJobResult {
  ok: true;
  jobId: number;
  status: JobStatus;
  approvalId: number | null;
}

export interface ScheduleResult {
  ok: true;
  approvalId: number;
  date: string;
  slotAt: string;
  mode: 'create' | 'reschedule';
}
