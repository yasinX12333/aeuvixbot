import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { askBot } from '../../../lib/ask';
import { requireDb } from '../../../lib/db';
import { toBotEnv } from '../../../lib/env';
import { errorResponse, jsonResponse, readJsonObject } from '../../../lib/http';

export const prerender = false;

export const POST: APIRoute = async ({ request }) => {
  const botEnv = toBotEnv(env);
  const body = await readJsonObject(request);

  let question: string | null = null;
  if (body !== null) {
    const raw = body['question'];
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length > 500) {
        return errorResponse('BAD_REQUEST', 'question must be 500 characters or fewer', 400);
      }
      question = trimmed.length > 0 ? trimmed : null;
    }
  }

  try {
    const askEnv = {
      ...botEnv,
      GEMINI_API_KEY: botEnv.GEMINI_API_KEY,
      GROQ_API_KEY: botEnv.GROQ_API_KEY,
    };
    const result = await askBot(requireDb(botEnv), askEnv, question);
    return jsonResponse(result);
  } catch (error) {
    console.error('[API_ERROR]', 'POST /api/bot/ask', error);
    return errorResponse('INTERNAL_ERROR', 'Failed to generate briefing', 500);
  }
};
