import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { requireDb } from '../../../lib/db';
import { decideApproval } from '../../../lib/decide';
import { toBotEnv } from '../../../lib/env';
import { isRecord, jsonResponse } from '../../../lib/http';
import {
  answerCallback,
  editDecisionMessage,
  parseCallbackData,
  verifyWebhookSecret,
} from '../../../lib/telegram';

export const prerender = false;

interface CallbackContext {
  callbackId: string;
  data: string;
  chatId: string | null;
  messageId: string | null;
}

function readCallback(update: Record<string, unknown>): CallbackContext | null {
  const callback = update['callback_query'];
  if (!isRecord(callback)) return null;

  const callbackId = callback['id'];
  const data = callback['data'];
  if (typeof callbackId !== 'string' || typeof data !== 'string') return null;

  let chatId: string | null = null;
  let messageId: string | null = null;
  const message = callback['message'];
  if (isRecord(message)) {
    const rawMessageId = message['message_id'];
    if (typeof rawMessageId === 'number') messageId = String(rawMessageId);
    const chat = message['chat'];
    if (isRecord(chat)) {
      const rawChatId = chat['id'];
      if (typeof rawChatId === 'number') chatId = String(rawChatId);
    }
  }

  return { callbackId, data, chatId, messageId };
}

export const POST: APIRoute = async ({ request }) => {
  const botEnv = toBotEnv(env);

  if (!verifyWebhookSecret(botEnv, request.headers.get('X-Telegram-Bot-Api-Secret-Token'))) {
    return jsonResponse({ ok: false, error: 'invalid_webhook_secret' }, 401);
  }

  let update: unknown;
  try {
    update = await request.json();
  } catch {
    return jsonResponse({ ok: true, ignored: true });
  }
  if (!isRecord(update)) {
    return jsonResponse({ ok: true, ignored: true });
  }

  const callback = readCallback(update);
  if (callback === null) {
    return jsonResponse({ ok: true, ignored: true });
  }

  const secret = botEnv.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (secret === undefined || secret.length === 0) {
    await answerCallback(botEnv, callback.callbackId, 'Webhook secret is not configured.');
    return jsonResponse({ ok: true, ignored: true });
  }

  const parsed = await parseCallbackData(secret, callback.data);
  if (parsed === null) {
    await answerCallback(botEnv, callback.callbackId, 'Invalid or expired approval button.');
    return jsonResponse({ ok: true, ignored: true, invalid_signature: true });
  }

  try {
    const outcome = await decideApproval(requireDb(botEnv), {
      approvalId: parsed.approvalId,
      decision: parsed.decision,
      workspaceId: 'deployd',
    });

    if (!outcome.ok) {
      await answerCallback(botEnv, callback.callbackId, outcome.message);
      if (callback.chatId !== null && callback.messageId !== null) {
        await editDecisionMessage(
          botEnv,
          callback.chatId,
          callback.messageId,
          `⚠️ Approval #${parsed.approvalId} · ${outcome.message}`,
        );
      }
      return jsonResponse({ ok: true, handled: false, error: outcome.code });
    }

    const label = outcome.decision === 'approve' ? '✅ Approved' : '❌ Rejected';
    await answerCallback(botEnv, callback.callbackId, `${label} · #${outcome.approvalId}`);
    if (callback.chatId !== null && callback.messageId !== null) {
      await editDecisionMessage(
        botEnv,
        callback.chatId,
        callback.messageId,
        `${label} · approval #${outcome.approvalId}\nStatus: ${outcome.status}`,
      );
    }

    return jsonResponse({
      ok: true,
      handled: true,
      approvalId: outcome.approvalId,
      decision: outcome.decision,
      status: outcome.status,
    });
  } catch (error) {
    console.error('[WEBHOOK_ERROR]', 'telegram callback', error);
    await answerCallback(botEnv, callback.callbackId, 'Decision failed. Try the cockpit.');
    return jsonResponse({ ok: true, handled: false, error: 'internal_error' });
  }
};
