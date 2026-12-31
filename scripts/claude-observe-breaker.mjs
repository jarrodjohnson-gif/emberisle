#!/usr/bin/env node
// 10SA: auth breaker for .github/workflows/claude-observe.yml.
// Claude's token answered 401 on every sampled observe run in December 2026, and each run still installed Claude Code
// and called it. This step looks at earlier runs of the same workflow and skips the Claude step while the newest run
// that actually called Claude failed with 401 less than PROBE_HOURS ago. After that window one run probes again, so a
// replaced token recovers without anyone editing the workflow.
// Breaker-skipped runs are ignored, so a busy day of skips cannot hide the last 401.
// Fails open: any API error, missing log, timeout or unexpected shape means "do not skip".
// Reads only the Actions API with the job token (needs actions: read). Prints one line; writes skip= to GITHUB_OUTPUT.
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PROBE_HOURS = 24;
export const LOOKUP_BUDGET_MS = 15000;
export const REQUEST_TIMEOUT_MS = 8000;
export const MAX_RUNS = 80;
const AUTH_FAIL = /claude-observe: Claude did not finish:[^\n]*(401|Invalid bearer token|not logged in|authentication_error|OAuth token)/i;
const BREAKER_SKIP = /claude-observe-breaker: skip/i;
const CLAUDE_RAN_OK = /claude-observe: posted /i;
const CLAUDE_STEP = /claude-code-action/i;

export function isClaudeStep(step) {
  return CLAUDE_STEP.test(String(step?.name ?? ''));
}

// Decide from earlier runs, newest first. Each entry: { createdAt: ms, log: string, claudeConclusion?: string }.
// Breaker-skipped runs are ignored. The newest run that actually called Claude decides: a recent 401 skips, a 401
// older than the probe window runs, and any other outcome runs so a recovered token is not held behind an old 401.
export function decide(runs, now, probeHours = PROBE_HOURS) {
  for (const r of runs) {
    const log = String(r.log ?? '');
    const conclusion = r.claudeConclusion;
    if (conclusion === 'skipped' || (BREAKER_SKIP.test(log) && !AUTH_FAIL.test(log) && conclusion !== 'failure' && conclusion !== 'success')) continue;
    if (conclusion === 'success' || CLAUDE_RAN_OK.test(log)) return { skip: false, reason: 'newest earlier run finished Claude without an auth failure' };
    if (AUTH_FAIL.test(log)) {
      const ageH = (now - r.createdAt) / 3.6e6;
      if (ageH < probeHours) return { skip: true, reason: 'earlier run failed auth ' + ageH.toFixed(1) + 'h ago; next probe after ' + probeHours + 'h' };
      return { skip: false, reason: 'last auth failure was ' + ageH.toFixed(1) + 'h ago; probing again' };
    }
    if (!log && conclusion !== 'failure') return { skip: false, reason: 'missing log, not skipping' };
    if (conclusion === 'failure' || /claude-observe: Claude did not finish:/i.test(log)) {
      return { skip: false, reason: 'newest earlier Claude failure was not auth' };
    }
    return { skip: false, reason: 'newest earlier run did not fail auth' };
  }
  return { skip: false, reason: 'no earlier auth failure found' };
}

export async function lookup({
  repo,
  token,
  api = 'https://api.github.com',
  selfRun = '',
  fetchImpl = fetch,
  now = Date.now(),
  timeoutMs = REQUEST_TIMEOUT_MS,
  budgetMs = LOOKUP_BUDGET_MS,
  maxRuns = MAX_RUNS,
} = {}) {
  if (!repo || !token) return { skip: false, reason: 'no repository or token' };
  try {
    return await lookupPages({ repo, token, api, selfRun, fetchImpl, now, timeoutMs, budgetMs, maxRuns });
  } catch (e) {
    return { skip: false, reason: 'lookup failed, not skipping: ' + String(e?.message ?? e).slice(0, 120) };
  }
}

async function lookupPages({ repo, token, api, selfRun, fetchImpl, now, timeoutMs, budgetMs, maxRuns }) {
  const deadline = Date.now() + budgetMs;
  const headers = { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token, 'X-GitHub-Api-Version': '2022-11-28' };
  const get = async (url, raw = false) => {
    const left = deadline - Date.now();
    if (left <= 0) throw new Error('lookup budget exceeded');
    const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(Math.max(1, Math.min(timeoutMs, left))) });
    if (!res.ok) throw new Error(res.status + ' for ' + String(url).replace(api, ''));
    return raw ? res.text() : res.json();
  };

  const collected = [];
  let examined = 0;
  for (let page = 1; page <= 3; page++) {
    const list = await get(api + '/repos/' + repo + '/actions/workflows/claude-observe.yml/runs?status=completed&per_page=100&page=' + page);
    const batch = list.workflow_runs ?? [];
    for (const run of batch) {
      if (String(run.id) === selfRun) continue;
      if (run.conclusion === 'skipped') continue;
      examined++;
      if (examined > maxRuns) return { skip: false, reason: 'lookup cap reached, not skipping' };
      const jobs = await get(api + '/repos/' + repo + '/actions/runs/' + run.id + '/jobs?per_page=5');
      const job = (jobs.jobs ?? [])[0];
      if (!job || job.conclusion === 'skipped') continue;
      const step = (job.steps ?? []).find(isClaudeStep);
      if (step?.conclusion === 'skipped') {
        collected.push({ createdAt: Date.parse(run.created_at), log: 'claude-observe-breaker: skip', claudeConclusion: 'skipped' });
        continue;
      }
      if (step?.conclusion === 'success') {
        collected.push({ createdAt: Date.parse(run.created_at), log: '', claudeConclusion: 'success' });
        return decide(collected, now);
      }
      let log = '';
      try { log = await get(api + '/repos/' + repo + '/actions/jobs/' + job.id + '/logs', true); } catch { log = ''; }
      collected.push({ createdAt: Date.parse(run.created_at), log, claudeConclusion: step?.conclusion });
      const d = decide(collected, now);
      if (d.reason !== 'no earlier auth failure found') return d;
    }
    if (batch.length < 100) break;
  }
  return decide(collected, now);
}

async function main() {
  const out = (skip, reason) => {
    console.log('claude-observe-breaker: ' + (skip ? 'skip' : 'run') + ' (' + reason + ')');
    if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, 'skip=' + (skip ? 'true' : 'false') + '\n');
  };
  try {
    const d = await lookup({
      repo: process.env.GITHUB_REPOSITORY,
      token: process.env.GH_TOKEN,
      api: process.env.GITHUB_API_URL || 'https://api.github.com',
      selfRun: String(process.env.GITHUB_RUN_ID || ''),
    });
    out(d.skip, d.reason);
  } catch (e) {
    out(false, 'lookup failed, not skipping: ' + String(e?.message ?? e).slice(0, 120));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
