/// <reference path="../.astro/types.d.ts" />
/// <reference path="../worker-configuration.d.ts" />

declare namespace Cloudflare {
  interface Env {
    BOT_PASSWORD: string;
  }
}

interface Env {
  BOT_PASSWORD: string;
  BOT_ADMIN_TOKEN?: string;
  CF_ACCESS_AUD?: string;
  CF_ACCESS_TEAM_DOMAIN?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GROQ_API_KEY?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_WEBHOOK_SECRET?: string;
  TELEGRAM_CHAT_ID?: string;
  BOT_PUBLIC_URL?: string;
  GITHUB_TOKEN?: string;
  GITHUB_REPO?: string;
  'GH-PAT'?: string;
  GH_REPO?: string;
  GITHUB_WEBHOOK_SECRET?: string;
  EMAIL?: {
    send(message: {
      to: string | string[];
      from: string;
      subject: string;
      text?: string;
      html?: string;
    }): Promise<void>;
  };
}
