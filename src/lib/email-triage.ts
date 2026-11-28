/**
 * Inbound email triage for `*@aeuvix.xyz`.
 *
 * Parses the raw RFC 5322 message with postal-mime, applies a privacy filter
 * so automated/bulk mail never reaches the approval queue, and writes the
 * accepted message to EmailLog plus a pending ApprovalItem in one D1 batch.
 * All writes are scoped to the supplied workspace.
 */

import PostalMime from 'postal-mime';
import type { Address } from 'postal-mime';
import type { BotEnv } from './env';
import { isRecord } from './http';
import { GEMINI_MODEL_CASCADE } from './ask';
import { isoNow } from './time';

export const EMAIL_GEMINI_MODEL = GEMINI_MODEL_CASCADE[0] ?? 'gemini-3.5-flash-lite';

export function emailGeminiConfig(env: BotEnv): { apiKey: string | null; model: string } {
  return {
    apiKey: env.GEMINI_API_KEY?.trim() ?? null,
    model: env.GEMINI_MODEL?.trim() || EMAIL_GEMINI_MODEL,
  };
}

const CLASSIFICATIONS: readonly EmailClassification[] = [
  'sponsor',
  'reader_tip',
  'admin',
  'noise',
  'general',
];
const SENSITIVE_EMAIL = /otp|one-time|verification code|password reset|2fa|invoice|billing|receipt/i;
const GROQ_MODELS: readonly string[] = ['openai/gpt-oss-120b'];
const RETRYABLE_STATUS: ReadonlySet<number> = new Set([429, 500, 502, 503, 504]);
const EMAIL_TIMEOUT_MS = 9_000;

function isClassification(value: unknown): value is EmailClassification {
  return typeof value === 'string' && (CLASSIFICATIONS as readonly string[]).includes(value);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseClassification(value: string): { classification: EmailClassification; draftReply: string } | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!isRecord(parsed)) return null;
    const classification = parsed['classification'];
    if (!isClassification(classification)) return null;
    const draft = parsed['draftReply'];
    return {
      classification,
      draftReply: typeof draft === 'string' ? draft.trim().slice(0, 2000) : '',
    };
  } catch {
    return null;
  }
}

function geminiText(payload: unknown): string | null {
  if (!isRecord(payload)) return null;
  const candidates = payload['candidates'];
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const first = candidates[0];
  if (!isRecord(first)) return null;
  const content = first['content'];
  if (!isRecord(content)) return null;
  const parts = content['parts'];
  if (!Array.isArray(parts)) return null;
  for (const part of parts) {
    if (!isRecord(part)) continue;
    const text = part['text'];
    if (typeof text === 'string' && text.trim().length > 0) return text.trim();
  }
  return null;
}

function classificationPrompt(subject: string, text: string): string {
  return [
    'Classify this inbound email and draft a short reply.',
    'Reply with ONLY a JSON object: {"classification":"sponsor|reader_tip|admin|noise|general","draftReply":"..."}',
    `Subject: ${subject.slice(0, 300)}`,
    `Body: ${text.slice(0, 1200)}`,
  ].join('\n');
}

async function geminiEmailClassification(
  apiKey: string,
  subject: string,
  text: string,
): Promise<{ classification: EmailClassification; draftReply: string } | null> {
  for (const model of GEMINI_MODEL_CASCADE) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-goog-api-key': apiKey },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: classificationPrompt(subject, text) }] }],
            generationConfig: { temperature: 0.3, maxOutputTokens: 320 },
          }),
          signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
        },
      );
      if (!res.ok) {
        console.error('Gemini email API error', res.status, await res.text());
        if (RETRYABLE_STATUS.has(res.status)) await delay(400);
        continue;
      }
      const payload: unknown = await res.json();
      const textValue = geminiText(payload);
      if (textValue === null) continue;
      const parsed = parseClassification(textValue);
      if (parsed !== null) return parsed;
    } catch (error) {
      console.error('[GEMINI_EMAIL_ERROR]', model, error);
    }
  }
  return null;
}

async function groqEmailClassification(
  apiKey: string,
  subject: string,
  text: string,
): Promise<{ classification: EmailClassification; draftReply: string } | null> {
  for (const model of GROQ_MODELS) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model,
          messages: [
            {
              role: 'system',
              content:
                'Classify inbound email and draft a short reply. Return ONLY JSON: {"classification":"sponsor|reader_tip|admin|noise|general","draftReply":"..."}',
            },
            { role: 'user', content: classificationPrompt(subject, text) },
          ],
          temperature: 0.3,
          max_tokens: 512,
          response_format: { type: 'json_object' },
        }),
        signal: AbortSignal.timeout(EMAIL_TIMEOUT_MS),
      });
      if (!res.ok) {
        console.error('Groq email API error', res.status, await res.text());
        if (RETRYABLE_STATUS.has(res.status)) await delay(300);
        continue;
      }
      const payload: unknown = await res.json();
      if (!isRecord(payload)) continue;
      const choices = payload['choices'];
      if (!Array.isArray(choices) || choices.length === 0) continue;
      const first = choices[0];
      if (!isRecord(first)) continue;
      const message = first['message'];
      if (!isRecord(message)) continue;
      const content = message['content'];
      if (typeof content !== 'string') continue;
      const parsed = parseClassification(content);
      if (parsed !== null) return parsed;
    } catch (error) {
      console.error('[GROQ_EMAIL_ERROR]', model, error);
    }
  }
  return null;
}

export async function classifyAndDraftEmail(
  env: BotEnv,
  subject: string,
  text: string,
): Promise<{ classification: EmailClassification; draftReply: string }> {
  if (SENSITIVE_EMAIL.test(`${subject} ${text}`)) {
    return { classification: 'admin', draftReply: '' };
  }

  const geminiKey = env.GEMINI_API_KEY?.trim();
  if (geminiKey !== undefined && geminiKey.length > 0) {
    const result = await geminiEmailClassification(geminiKey, subject, text);
    if (result !== null) return result;
  }

  const groqKey = env.GROQ_API_KEY?.trim();
  if (groqKey !== undefined && groqKey.length > 0) {
    const result = await groqEmailClassification(groqKey, subject, text);
    if (result !== null) return result;
  }

  return { classification: classify(subject, text), draftReply: '' };
}

export type EmailClassification = 'sponsor' | 'reader_tip' | 'admin' | 'noise' | 'general';

export interface EmailTriageResult {
  skipped: boolean;
  reason: string | null;
  classification: EmailClassification;
  emailId: number | null;
  approvalId: number | null;
  subject: string;
  from: string;
}

const AUTOMATED_LOCAL_PARTS: ReadonlySet<string> = new Set([
  'no-reply',
  'noreply',
  'mailer-daemon',
  'postmaster',
  'notifications',
  'notification',
  'alerts',
  'bounce',
  'bounces',
]);

const AUTOMATED_SUBJECT =
  /(?:^|\b)(?:delivery status|failure notice|undeliverable|out of office|automatic reply|auto-reply|unsubscribe|newsletter|digest|order confirmation|security alert)\b/i;

function mailboxAddress(value: Address | undefined): string {
  if (value === undefined) return '';
  if (value.group !== undefined) {
    const first = value.group[0];
    return first === undefined ? '' : first.address;
  }
  return value.address;
}

function firstAddress(values: Address[] | undefined): string {
  if (values === undefined) return '';
  for (const value of values) {
    const address = mailboxAddress(value);
    if (address.length > 0) return address;
  }
  return '';
}

function isAutomated(from: string, subject: string): boolean {
  const at = from.indexOf('@');
  const local = at === -1 ? from.toLowerCase() : from.slice(0, at).toLowerCase();
  if (AUTOMATED_LOCAL_PARTS.has(local)) return true;
  return AUTOMATED_SUBJECT.test(subject);
}

function classify(subject: string, text: string): EmailClassification {
  const haystack = `${subject} ${text}`.toLowerCase();
  if (/sponsor|partnership|advertis|rate card|media kit|placement/.test(haystack)) return 'sponsor';
  if (/news tip|story idea|suggest|feature request|reader tip/.test(haystack)) return 'reader_tip';
  if (/admin|access|login|billing|invoice|account/.test(haystack)) return 'admin';
  return 'general';
}

function preview(text: string | undefined): string {
  const clean = (text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length <= 500 ? clean : `${clean.slice(0, 497)}…`;
}

export async function triageInboundEmail(
  raw: string | ArrayBuffer | ArrayBufferView,
  db: D1Database,
  workspaceId = 'deployd',
  env: BotEnv = {},
): Promise<EmailTriageResult> {
  const parsed = await PostalMime.parse(raw);
  const subject = (parsed.subject ?? '').trim();
  const from = mailboxAddress(parsed.from);
  const to = firstAddress(parsed.to);
  const replyTo = firstAddress(parsed.replyTo);
  const text = preview(parsed.text ?? parsed.html);
  const now = isoNow();

  if (from.length === 0 || isAutomated(from, subject)) {
    const result = await db
      .prepare(
        `INSERT INTO EmailLog
           (workspace_id, direction, from_addr, to_addr, subject, body_preview, classification, created_at)
         VALUES (?, 'inbound', ?, ?, ?, ?, 'noise', ?)`,
      )
      .bind(workspaceId, from, to, subject, text, now)
      .run();

    return {
      skipped: true,
      reason: from.length === 0 ? 'missing_sender' : 'automated_sender',
      classification: 'noise',
      emailId: Number(result.meta.last_row_id ?? 0),
      approvalId: null,
      subject,
      from,
    };
  }

  const { classification, draftReply } = await classifyAndDraftEmail(env, subject, text);
  const category = classification === 'sponsor' ? 'sponsor_reply' : 'general';
  const payload = JSON.stringify({
    from,
    to,
    replyTo,
    subject,
    messageId: parsed.messageId ?? null,
  });
  const title = `Email: ${subject.length > 0 ? subject : '(no subject)'}`;

  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO ApprovalItem
           (workspace_id, source, category, title, summary, payload_json, status)
         VALUES (?, 'email', ?, ?, ?, ?, 'pending')`,
      )
      .bind(workspaceId, category, title, text, payload),
    db
      .prepare(
        `INSERT INTO EmailLog
           (workspace_id, direction, from_addr, to_addr, subject, body_preview, classification, draft_reply, approval_id, created_at)
         VALUES (?, 'inbound', ?, ?, ?, ?, ?, ?, last_insert_rowid(), ?)`,
      )
      .bind(workspaceId, from, to, subject, text, classification, draftReply.length > 0 ? draftReply : null, now),
  ]);

  return {
    skipped: false,
    reason: null,
    classification,
    emailId: Number(results[1]?.meta.last_row_id ?? 0),
    approvalId: Number(results[0]?.meta.last_row_id ?? 0),
    subject,
    from,
  };
}
