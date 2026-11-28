PRAGMA foreign_keys = OFF;

CREATE TABLE IF NOT EXISTS BotJob_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  workspace_id TEXT NOT NULL DEFAULT 'deployd' REFERENCES Workspace(id),
  job_type TEXT NOT NULL CHECK (job_type IN ('opencode_task', 'ingest_news', 'social_campaign', 'seo_audit', 'sponsor_pitch', 'youtube_sync')),
  target_repo TEXT,
  prompt_or_payload TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('awaiting_approval', 'queued', 'running', 'succeeded', 'failed')),
  result_url TEXT,
  result_summary TEXT,
  approval_id INTEGER REFERENCES ApprovalItem(id),
  dispatched_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);

INSERT INTO BotJob_new (id, workspace_id, job_type, target_repo, prompt_or_payload, status, result_url, result_summary, approval_id, created_at, updated_at)
SELECT id, workspace_id, job_type, target_repo, prompt_or_payload, status, result_url, result_summary, approval_id, created_at, updated_at
FROM BotJob;

DROP TABLE BotJob;
ALTER TABLE BotJob_new RENAME TO BotJob;

CREATE INDEX IF NOT EXISTS idx_botjob_workspace_status ON BotJob(workspace_id, status, created_at DESC);

PRAGMA foreign_keys = ON;
