-- aeuviXbot core, Phase 10A.
-- Multi-tenant-ready control plane layered onto Deployd's existing D1 schema.
-- Every cockpit table carries workspace_id so single-tenant `deployd` mode can
-- become multi-tenant SaaS without a schema rewrite.

CREATE TABLE IF NOT EXISTS Workspace (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_email TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT 'founder' CHECK (plan IN ('founder', 'pro', 'team')),
  target_publish_tz TEXT NOT NULL DEFAULT 'America/New_York',
  target_publish_hour INTEGER NOT NULL DEFAULT 7,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

INSERT OR IGNORE INTO Workspace (id, name, owner_email, plan, target_publish_tz, target_publish_hour)
VALUES ('deployd', 'Deployd by Aeuvix', 'hello@aeuvix.xyz', 'founder', 'America/New_York', 7);

CREATE TABLE IF NOT EXISTS ApprovalItem (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL DEFAULT 'deployd' REFERENCES Workspace(id),
  source TEXT NOT NULL CHECK (source IN ('email', 'github_actions', 'opencode', 'scheduler', 'youtube')),
  category TEXT NOT NULL CHECK (category IN ('publish_edition', 'sponsor_reply', 'code_pr', 'youtube_update', 'general')),
  title TEXT NOT NULL,
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'executed')),
  telegram_message_id TEXT,
  discord_message_id TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_approval_workspace_status ON ApprovalItem(workspace_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS EmailLog (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL DEFAULT 'deployd' REFERENCES Workspace(id),
  direction TEXT NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  from_addr TEXT NOT NULL,
  to_addr TEXT NOT NULL,
  subject TEXT NOT NULL,
  body_preview TEXT NOT NULL,
  classification TEXT NOT NULL DEFAULT 'general' CHECK (classification IN ('sponsor', 'reader_tip', 'admin', 'noise', 'general')),
  draft_reply TEXT,
  approval_id INTEGER REFERENCES ApprovalItem(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_emaillog_workspace_created ON EmailLog(workspace_id, created_at DESC);

CREATE TABLE IF NOT EXISTS BotJob (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL DEFAULT 'deployd' REFERENCES Workspace(id),
  job_type TEXT NOT NULL CHECK (job_type IN ('opencode_task', 'ingest_news', 'sponsor_pitch', 'youtube_sync')),
  target_repo TEXT,
  prompt_or_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('awaiting_approval', 'queued', 'running', 'succeeded', 'failed')),
  result_url TEXT,
  result_summary TEXT,
  approval_id INTEGER REFERENCES ApprovalItem(id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_botjob_workspace_status ON BotJob(workspace_id, status, created_at DESC);
