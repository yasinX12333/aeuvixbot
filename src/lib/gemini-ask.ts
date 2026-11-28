/**
 * Gemini/Groq briefing entry point.
 *
 * The prompt/response implementation lives in `./ask`; this module exposes the
 * stable import path used by the control plane and the email reply composer,
 * plus the shared key/model wiring. Gemini is tried first, then Groq.
 */

import { env as workerEnv } from 'cloudflare:workers';
import type { BotEnv } from './env';
import { GEMINI_MODEL_CASCADE, GROQ_MODEL_CASCADE } from './ask';

export const GEMINI_MODEL_ID = GEMINI_MODEL_CASCADE[0] ?? 'gemini-3.5-flash-lite';
export const ASK_CASCADE = {
  gemini: GEMINI_MODEL_CASCADE,
  groq: GROQ_MODEL_CASCADE,
} as const;
export const ERROR_NOT_CALLED = 'not_called';
export type { AskDiagnostics } from './types';

export function geminiConfig(
  env: BotEnv = workerEnv as unknown as BotEnv,
): { apiKey: string | null; model: string; groqApiKey: string | null } {
  return {
    apiKey: env.GEMINI_API_KEY?.trim() ?? null,
    model: env.GEMINI_MODEL?.trim() || GEMINI_MODEL_ID,
    groqApiKey: env.GROQ_API_KEY?.trim() ?? null,
  };
}

export * from './ask';
