/**
 * Marks an approval urgent and pushes it to Telegram.
 *
 * Escalation is best-effort: the D1 priority change always wins even when the
 * Telegram bot is not configured or the API call fails.
 */

import type { BotEnv } from './env';
import { getApproval, setTelegramMessageId, updateApprovalPriority } from './db';
import { sendApprovalMessage, sendVoiceNote } from './telegram';
import type { TelegramSendResult } from './telegram';
import type { ApprovalItem } from './types';

export interface EscalationResult {
  ok: boolean;
  approval: ApprovalItem | null;
  telegram: TelegramSendResult;
  voice: TelegramSendResult | null;
  error: string | null;
}

export async function escalateApproval(
  db: D1Database,
  env: BotEnv,
  approvalId: number,
  workspaceId: string,
  voiceUrl: string | null,
): Promise<EscalationResult> {
  const approval = await getApproval(db, approvalId, workspaceId);
  if (approval === null) {
    return {
      ok: false,
      approval: null,
      telegram: { sent: false, messageId: null, error: 'approval_not_found' },
      voice: null,
      error: 'approval_not_found',
    };
  }

  if (approval.status !== 'pending') {
    return {
      ok: false,
      approval,
      telegram: { sent: false, messageId: null, error: 'approval_not_pending' },
      voice: null,
      error: 'approval_not_pending',
    };
  }

  if (approval.priority !== 'urgent') {
    await updateApprovalPriority(db, approval.id, workspaceId, 'urgent');
  }

  const urgent: ApprovalItem = { ...approval, priority: 'urgent' };
  const telegram = await sendApprovalMessage(env, urgent);
  if (telegram.sent && telegram.messageId !== null) {
    await setTelegramMessageId(db, approval.id, workspaceId, telegram.messageId);
  }

  let voice: TelegramSendResult | null = null;
  if (voiceUrl !== null && voiceUrl.length > 0) {
    voice = await sendVoiceNote(env, voiceUrl, `Urgent approval #${approval.id}: ${approval.title}`);
  }

  return {
    ok: true,
    approval: urgent,
    telegram,
    voice,
    error: telegram.error,
  };
}
