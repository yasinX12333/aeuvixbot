/**
 * Telegram escalation for urgent approvals.
 *
 * Messages carry signed inline-keyboard callback data so the public webhook can
 * prove a button press originated from a message we sent, in addition to the
 * `X-Telegram-Bot-Api-Secret-Token` header check.
 */

import type { BotEnv } from './env';
import { timingSafeEqual } from './auth';
import type { ApprovalItem } from './types';

const API_BASE = 'https://api.telegram.org/bot';

export interface TelegramConfig {
  token: string;
  chatId: string;
  secret: string;
}

export interface TelegramSendResult {
  sent: boolean;
  messageId: string | null;
  error: string | null;
}

export interface TelegramCallback {
  approvalId: number;
  decision: 'approve' | 'reject';
}

export function telegramConfig(env: BotEnv): TelegramConfig | null {
  const token = env.TELEGRAM_BOT_TOKEN?.trim();
  const chatId = env.TELEGRAM_CHAT_ID?.trim();
  const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (token === undefined || token.length === 0) return null;
  if (chatId === undefined || chatId.length === 0) return null;
  if (secret === undefined || secret.length === 0) return null;
  return { token, chatId, secret };
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

async function signature(secret: string, approvalId: number, decision: 'approve' | 'reject'): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`ax:${approvalId}:${decision}`),
  );
  return bytesToHex(new Uint8Array(mac)).slice(0, 16);
}

export async function callbackData(
  secret: string,
  approvalId: number,
  decision: 'approve' | 'reject',
): Promise<string> {
  const short = decision === 'approve' ? 'a' : 'r';
  const sig = await signature(secret, approvalId, decision);
  return `ax:${approvalId}:${short}:${sig}`;
}

export async function parseCallbackData(
  secret: string,
  data: string,
): Promise<TelegramCallback | null> {
  const parts = data.split(':');
  if (parts.length !== 4) return null;
  const [prefix, idRaw, decisionRaw, sig] = parts;
  if (prefix !== 'ax' || idRaw === undefined || decisionRaw === undefined || sig === undefined) {
    return null;
  }
  const approvalId = Number(idRaw);
  if (!Number.isInteger(approvalId) || approvalId <= 0) return null;
  const decision = decisionRaw === 'a' ? 'approve' : decisionRaw === 'r' ? 'reject' : null;
  if (decision === null) return null;
  const expected = await signature(secret, approvalId, decision);
  return timingSafeEqual(sig, expected) ? { approvalId, decision } : null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function approvalText(approval: ApprovalItem): string {
  const summary = approval.summary.length > 320 ? `${approval.summary.slice(0, 317)}…` : approval.summary;
  return [
    `🚨 <b>URGENT APPROVAL #${approval.id}</b>`,
    `<b>${escapeHtml(approval.title)}</b>`,
    escapeHtml(summary),
    `<i>${escapeHtml(approval.source)} · ${escapeHtml(approval.category)}</i>`,
  ].join('\n');
}

async function callTelegram(
  config: TelegramConfig,
  method: string,
  payload: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(`${API_BASE}${config.token}/${method}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      console.error('[TELEGRAM_ERROR]', method, response.status);
      return null;
    }
    const body: unknown = await response.json();
    if (typeof body !== 'object' || body === null) return null;
    return body as Record<string, unknown>;
  } catch (error) {
    console.error('[TELEGRAM_ERROR]', method, error);
    return null;
  }
}

export async function sendApprovalMessage(
  env: BotEnv,
  approval: ApprovalItem,
): Promise<TelegramSendResult> {
  const config = telegramConfig(env);
  if (config === null) {
    return { sent: false, messageId: null, error: 'telegram_not_configured' };
  }

  const approveData = await callbackData(config.secret, approval.id, 'approve');
  const rejectData = await callbackData(config.secret, approval.id, 'reject');

  const body = await callTelegram(config, 'sendMessage', {
    chat_id: config.chatId,
    text: approvalText(approval),
    parse_mode: 'HTML',
    disable_web_page_preview: true,
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ Approve', callback_data: approveData },
          { text: '❌ Reject', callback_data: rejectData },
        ],
      ],
    },
  });

  if (body === null || body['ok'] !== true) {
    return { sent: false, messageId: null, error: 'telegram_send_failed' };
  }

  const result = body['result'];
  let messageId: string | null = null;
  if (typeof result === 'object' && result !== null) {
    const raw = (result as Record<string, unknown>)['message_id'];
    if (typeof raw === 'number') messageId = String(raw);
  }

  return { sent: true, messageId, error: null };
}

export async function sendVoiceNote(
  env: BotEnv,
  voiceUrl: string,
  caption: string,
): Promise<TelegramSendResult> {
  const config = telegramConfig(env);
  if (config === null) {
    return { sent: false, messageId: null, error: 'telegram_not_configured' };
  }

  let parsed: URL;
  try {
    parsed = new URL(voiceUrl);
  } catch {
    return { sent: false, messageId: null, error: 'invalid_voice_url' };
  }
  if (parsed.protocol !== 'https:') {
    return { sent: false, messageId: null, error: 'invalid_voice_url' };
  }

  const body = await callTelegram(config, 'sendVoice', {
    chat_id: config.chatId,
    voice: parsed.href,
    caption: caption.length > 1000 ? `${caption.slice(0, 997)}…` : caption,
  });

  if (body === null || body['ok'] !== true) {
    return { sent: false, messageId: null, error: 'telegram_voice_failed' };
  }

  return { sent: true, messageId: null, error: null };
}

export async function answerCallback(
  env: BotEnv,
  callbackQueryId: string,
  text: string,
): Promise<void> {
  const config = telegramConfig(env);
  if (config === null) return;
  await callTelegram(config, 'answerCallbackQuery', {
    callback_query_id: callbackQueryId,
    text: text.slice(0, 190),
    show_alert: false,
  });
}

export async function editDecisionMessage(
  env: BotEnv,
  chatId: string,
  messageId: string,
  text: string,
): Promise<void> {
  const config = telegramConfig(env);
  if (config === null) return;
  const numericChat = Number(chatId);
  const numericMessage = Number(messageId);
  if (!Number.isFinite(numericChat) || !Number.isInteger(numericMessage)) return;
  await callTelegram(config, 'editMessageText', {
    chat_id: numericChat,
    message_id: numericMessage,
    text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  });
}

export function verifyWebhookSecret(env: BotEnv, header: string | null): boolean {
  const secret = env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (secret === undefined || secret.length === 0) return true;
  if (header === null || header.length === 0) return false;
  return timingSafeEqual(header, secret);
}
