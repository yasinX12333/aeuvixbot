/**
 * Dispatcher for the `aeuvixbot-runner.yml` workflow_dispatch job.
 *
 * Uses the GitHub REST API with native fetch so a queued BotJob can launch the
 * unattended runner with the exact input keys the workflow expects.
 */

import type { BotEnv } from './env';

export const GITHUB_WORKFLOW_FILE = 'aeuvixbot-runner.yml';

export interface GithubDispatchInput {
  jobId: number;
  jobType: string;
  targetRepo: string;
  prompt: string;
}

export interface GithubDispatchResult {
  ok: boolean;
  status: number;
  error: string | null;
}

export async function dispatchGithubWorkflow(
  env: BotEnv,
  input: GithubDispatchInput,
): Promise<GithubDispatchResult> {
  const token = env.GITHUB_TOKEN?.trim() || env['GH-PAT']?.trim();
  const repo = env.GITHUB_REPO?.trim() || env.GH_REPO?.trim();
  if (token === undefined || token.length === 0) {
    return { ok: false, status: 0, error: 'github_token_missing' };
  }
  if (repo === undefined || repo.length === 0) {
    return { ok: false, status: 0, error: 'github_repo_missing' };
  }

  try {
    const response = await fetch(
      `https://api.github.com/repos/${repo}/actions/workflows/${GITHUB_WORKFLOW_FILE}/dispatches`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'Content-Type': 'application/json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'aeuviXbot/1.0',
        },
        body: JSON.stringify({
          ref: 'main',
          inputs: {
            job_id: String(input.jobId),
            job_type: input.jobType,
            target_repo: input.targetRepo,
            prompt: input.prompt,
          },
        }),
      },
    );

    if (!response.ok) {
      console.error('[GITHUB_DISPATCH_ERROR]', response.status, await response.text());
      return { ok: false, status: response.status, error: 'dispatch_failed' };
    }

    return { ok: true, status: response.status, error: null };
  } catch (error) {
    console.error('[GITHUB_DISPATCH_ERROR]', 'request_failed', error);
    return { ok: false, status: 0, error: 'network_error' };
  }
}
