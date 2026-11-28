-- Phase 10C: urgent escalation + voice/ask support.
-- Adds operator priority to the approval queue and indexes urgent pending work.

ALTER TABLE ApprovalItem ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('normal', 'urgent'));

CREATE INDEX IF NOT EXISTS idx_approval_workspace_priority
  ON ApprovalItem(workspace_id, priority, status, created_at DESC);
