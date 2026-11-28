/**
 * "Ask aeuviXbot" briefing engine.
 *
 * Builds a compact, spoken-friendly briefing from live D1 state. Gemini is used
 * when `GEMINI_API_KEY` is configured; otherwise a deterministic D1 summary is
 * returned so local development and key-less deployments still work.
 */

import type { BotEnv } from './env';
import { buildOverview } from './overview';
import { isoNow } from './time';
import type { AskContextSummary, AskResult, Overview } from './types';

const MAX_WORDS = 90;
export const GEMINI_MODEL_CASCADE: readonly string[] = [
  'gemini-3.5-flash-lite',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
];
const GEMINI_TIMEOUT_MS = 9_000;
export const GROQ_MODEL_CASCADE: readonly string[] = [
  'openai/gpt-oss-120b',
  'openai/gpt-oss-20b',
];

function words(value: string): string[] {
  return value.trim().split(/\s+/).filter((word) => word.length > 0);
}

function limitWords(value: string, max = MAX_WORDS): string {
  const list = words(value);
  if (list.length <= max) return list.join(' ');
  return `${list.slice(0, max).join(' ')}.`;
}

function truncate(value: string, max: number): string {
  const trimmed = value.trim().replace(/\s+/g, ' ');
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

function summarize(overview: Overview): AskContextSummary {
  const empty = overview.runway.filter((slot) => slot.status === 'red');
  const latest = overview.suggestions[0];
  return {
    scheduledSlots: overview.counts.scheduledSlots,
    emptySlots: empty.length,
    pendingApprovals: overview.counts.pendingApprovals,
    urgentApprovals: overview.counts.urgentApprovals,
    openJobs: overview.counts.openJobs,
    runningJobs: overview.jobs.filter((job) => job.status === 'running').length,
    failedJobs: overview.jobs.filter((job) => job.status === 'failed').length,
    pulseResponses: overview.mediaKit.totalResponses,
    topContentPreference: overview.mediaKit.topContentPreference?.label ?? null,
    latestSuggestion: latest === undefined ? null : truncate(latest.message, 110),
  };
}

function fallbackBriefing(overview: Overview, context: AskContextSummary): string {
  const nextEmpty = overview.runway.find((slot) => slot.status === 'red');
  const parts: string[] = [];

  parts.push(
    `Deployd has ${context.scheduledSlots} of 7 runway slots filled for the next seven days.`,
  );

  if (nextEmpty !== undefined) {
    parts.push(`The next empty slot is ${nextEmpty.weekday}, ${nextEmpty.shortDate}.`);
  } else {
    parts.push('Every runway slot is filled.');
  }

  if (context.pendingApprovals === 0) {
    parts.push('No approvals are pending.');
  } else if (context.urgentApprovals > 0) {
    parts.push(
      `${context.pendingApprovals} approvals are pending, including ${context.urgentApprovals} urgent.`,
    );
  } else {
    parts.push(`${context.pendingApprovals} approvals are pending.`);
  }

  const jobParts: string[] = [];
  if (context.runningJobs > 0) jobParts.push(`${context.runningJobs} running`);
  if (context.failedJobs > 0) jobParts.push(`${context.failedJobs} failed`);
  parts.push(
    `${context.openJobs} jobs are open${jobParts.length > 0 ? `, ${jobParts.join(' and ')}` : ''}.`,
  );

  const pulseParts = [`${context.pulseResponses} Reader Pulse responses`];
  if (context.topContentPreference !== null) {
    pulseParts.push(`top preference ${context.topContentPreference}`);
  }
  parts.push(`${pulseParts.join(', ')}.`);

  if (context.latestSuggestion !== null) {
    parts.push(`Latest reader tip: ${context.latestSuggestion}`);
  }

  return limitWords(parts.join(' '));
}

interface GeminiPayload {
  candidates?: unknown;
}

function extractGeminiText(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const candidates = (payload as GeminiPayload).candidates;
  if (!Array.isArray(candidates) || candidates.length === 0) return null;
  const first = candidates[0];
  if (typeof first !== 'object' || first === null) return null;
  const content = (first as Record<string, unknown>)['content'];
  if (typeof content !== 'object' || content === null) return null;
  const parts = (content as Record<string, unknown>)['parts'];
  if (!Array.isArray(parts)) return null;
  const chunks: string[] = [];
  for (const part of parts) {
    if (typeof part !== 'object' || part === null) continue;
    const text = (part as Record<string, unknown>)['text'];
    if (typeof text === 'string' && text.trim().length > 0) {
      chunks.push(text.trim());
    }
  }
  if (chunks.length === 0) return null;
  return chunks.join(' ');
}

function buildPrompt(overview: Overview, context: AskContextSummary, question: string | null): string {
  const runway = overview.runway
    .map((slot) => {
      const title = slot.item === null ? 'empty' : slot.item.title;
      return `${slot.weekday} ${slot.shortDate}: ${slot.status} (${title})`;
    })
    .join('; ');

  const jobs = overview.jobs
    .slice(0, 6)
    .map((job) => `#${job.id} ${job.job_type} ${job.status}`)
    .join('; ');

  const lines = [
    'You are aeuviXbot, the Deployd control-plane voice. Write a spoken briefing for the operator.',
    'Rules: plain prose, no markdown, no bullet lists, no emoji, at most 90 words, only use the facts below.',
    `Time zone: ${overview.timezone}. Target publish hour: ${overview.publishHour}:00.`,
    `Runway: ${runway}.`,
    `Pending approvals: ${context.pendingApprovals}. Urgent approvals: ${context.urgentApprovals}.`,
    `Open jobs: ${context.openJobs}. Running: ${context.runningJobs}. Failed: ${context.failedJobs}. Recent: ${jobs || 'none'}.`,
    `Reader Pulse responses: ${context.pulseResponses}. Top content preference: ${context.topContentPreference ?? 'unknown'}.`,
    `Latest reader suggestion: ${context.latestSuggestion ?? 'none'}.`,
  ];

  if (question !== null) {
    lines.push(`Operator question to answer directly in the briefing: ${question}`);
  }

  return lines.join('\n');
}

interface GeminiSuccess {
  ok: true;
  text: string;
  model: string;
  provider: 'gemini' | 'groq';
}

interface GeminiFailure {
  ok: false;
  lastStatus: number | null;
  error: string;
}

type GeminiResult = GeminiSuccess | GeminiFailure;

async function geminiCascade(
  apiKey: string,
  models: readonly string[],
  prompt: string,
): Promise<GeminiResult> {
  let lastStatus: number | null = null;
  let error = 'not_called';

  for (const model of models) {
    try {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: prompt }] }],
            generationConfig: {
              temperature: 0.4,
              maxOutputTokens: 320,
              topP: 0.9,
            },
          }),
          signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
        },
      );

      if (!res.ok) {
        lastStatus = res.status;
        error = `${model}:${res.status}`;
        console.error('Gemini API error', res.status, await res.text());
        continue;
      }

      lastStatus = res.status;
      const payload: unknown = await res.json();
      const text = extractGeminiText(payload);
      if (text === null) continue;
      const cleaned = text.replace(/\s+/g, ' ').replace(/^["']|["']$/g, '').trim();
      if (cleaned.length > 0) {
        return { ok: true, text: limitWords(cleaned), model, provider: 'gemini' };
      }
    } catch (caught) {
      error = `${model}:network_error`;
      console.error('[GEMINI_ERROR]', 'request_failed', model, caught);
    }
  }

  return { ok: false, lastStatus, error };
}

function extractGroqText(payload: unknown): string | null {
  if (typeof payload !== 'object' || payload === null) return null;
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first = choices[0];
  if (typeof first !== 'object' || first === null) return null;
  const message = (first as { message?: unknown }).message;
  if (typeof message !== 'object' || message === null) return null;
  const content = (message as { content?: unknown }).content;
  if (typeof content !== 'string') return null;
  const trimmed = content.trim();
  return trimmed.length > 0 ? trimmed : null;
}

async function groqCascade(
  apiKey: string,
  prompt: string,
  question: string | null,
): Promise<GeminiResult> {
  let lastStatus: number | null = null;
  let error = 'not_called';

  for (const groqModel of GROQ_MODEL_CASCADE) {
    try {
      const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          'User-Agent': 'aeuviXbot/1.0',
        },
        body: JSON.stringify({
          model: groqModel,
          messages: [
            { role: 'system', content: prompt },
            { role: 'user', content: question ?? 'Give me a concise spoken briefing.' },
          ],
          temperature: 0.3,
          max_tokens: 512,
        }),
        signal: AbortSignal.timeout(GEMINI_TIMEOUT_MS),
      });

      if (!res.ok) {
        lastStatus = res.status;
        error = `${groqModel}:${res.status}`;
        console.error('Groq API error', res.status, await res.text());
        continue;
      }

      lastStatus = res.status;
      const payload: unknown = await res.json();
      const text = extractGroqText(payload);
      if (text === null) continue;
      return {
        ok: true,
        text: limitWords(text.replace(/\s+/g, ' ').trim()),
        model: groqModel,
        provider: 'groq',
      };
    } catch (caught) {
      error = `${groqModel}:network_error`;
      console.error('[GROQ_ERROR]', 'request_failed', groqModel, caught);
    }
  }

  return { ok: false, lastStatus, error };
}

export async function askBot(
  db: D1Database,
  env: BotEnv,
  question: string | null,
): Promise<AskResult> {
  const overview = await buildOverview(db, 'deployd', new Date());
  const context = summarize(overview);
  const generatedAt = isoNow();

  const apiKey = env.GEMINI_API_KEY?.trim();
  const groqKey = env.GROQ_API_KEY?.trim();
  const hasGeminiKey = apiKey !== undefined && apiKey.length > 0;
  const hasGroqKey = groqKey !== undefined && groqKey.length > 0;
  let lastStatus: number | null = null;
  let geminiError = 'not_called';
  let groqError = 'not_called';

  if (hasGeminiKey && apiKey !== undefined) {
    const prompt = buildPrompt(overview, context, question);
    const result = await geminiCascade(apiKey, GEMINI_MODEL_CASCADE, prompt);
    if (result.ok) {
      return {
        ok: true,
        briefing: result.text,
        source: 'gemini',
        model: result.model,
        words: words(result.text).length,
        generatedAt,
        question,
        context,
        error: null,
        diagnostics: { hasGeminiKey, hasGroqKey, geminiError, groqError },
      };
    }
    geminiError = result.error;
    lastStatus = result.lastStatus;
  }

  if (hasGroqKey && groqKey !== undefined) {
    const prompt = buildPrompt(overview, context, question);
    const result = await groqCascade(groqKey, prompt, question);
    if (result.ok) {
      return {
        ok: true,
        briefing: result.text,
        source: 'groq',
        model: result.model,
        words: words(result.text).length,
        generatedAt,
        question,
        context,
        error: null,
        diagnostics: { hasGeminiKey, hasGroqKey, geminiError, groqError },
      };
    }
    groqError = result.error;
    lastStatus = result.lastStatus ?? lastStatus;
  }

  const briefing = fallbackBriefing(overview, context);
  return {
    ok: true,
    briefing,
    source: 'fallback',
    model: null,
    words: words(briefing).length,
    generatedAt,
    question,
    context,
    error: lastStatus,
    diagnostics: { hasGeminiKey, hasGroqKey, geminiError, groqError },
  };
}
