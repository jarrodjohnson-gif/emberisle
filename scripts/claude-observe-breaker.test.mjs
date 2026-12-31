import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { decide, lookup } from './claude-observe-breaker.mjs';

const H = 3.6e6;
const now = Date.parse('2026-12-31T18:00:00Z');
const auth = 'blah\n##[warning]claude-observe: Claude did not finish: Failed to authenticate. API Error: 401 Invalid bearer token\n';
const skip = 'claude-observe-breaker: skip (earlier run failed auth 2.0h ago; next probe after 24h)\n';
const ok = 'claude-observe: posted https://github.com/x/y/pull/1#issuecomment-1\n';
const other = 'claude-observe: Claude did not finish: quota exceeded\n';

assert.deepEqual(decide([], now).skip, false, 'no history: run');
assert.equal(decide([{ createdAt: now - 2 * H, log: auth }], now).skip, true, 'recent 401: skip');
assert.equal(decide([{ createdAt: now - 25 * H, log: auth }], now).skip, false, '401 older than 24h: probe');
assert.equal(decide([{ createdAt: now - 1 * H, log: skip }, { createdAt: now - 3 * H, log: auth }], now).skip, true, 'breaker-skipped runs are looked through');
assert.equal(decide([{ createdAt: now - 1 * H, log: skip }, { createdAt: now - 30 * H, log: auth }], now).skip, false, 'looked-through 401 older than 24h: probe');
assert.equal(decide([{ createdAt: now - 1 * H, log: ok }, { createdAt: now - 3 * H, log: auth }], now).skip, false, 'a posted comment means auth works');
assert.equal(decide([{ createdAt: now - 1 * H, log: other }, { createdAt: now - 3 * H, log: auth }], now).skip, false, 'a later non-auth failure means auth recovered');
assert.equal(decide([{ createdAt: now - 1 * H, log: '' }], now).skip, false, 'missing log: run');
assert.equal(decide([{ createdAt: now - 2 * H, log: auth, claudeConclusion: 'success' }], now).skip, true, 'continue-on-error 401 still skips');
assert.equal(decide([{ createdAt: now - 1 * H, log: ok, claudeConclusion: 'success' }, { createdAt: now - 3 * H, log: auth }], now).skip, false, 'a posted comment means auth works');
assert.equal(decide(Array.from({ length: 8 }, (_, i) => ({ createdAt: now - (i + 1) * H, log: skip, claudeConclusion: 'skipped' })).concat([{ createdAt: now - 10 * H, log: auth }]), now).skip, true, 'more than six skip runs still see the 401');

const noisy = ('x'.repeat(200) + '\n').repeat(50000) + auth;
const t0 = Date.now();
assert.equal(decide([{ createdAt: now - 2 * H, log: noisy }], now).skip, true, 'noisy 10 MB log still detected');
console.log('noisy log bytes', noisy.length, 'decide ms', Date.now() - t0);

const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });

function apiMock({ runs, jobs, logs, listStatus = 200, hang = false }) {
  return async (url, opts = {}) => {
    if (hang) {
      await new Promise((_, reject) => {
        const timer = setTimeout(() => reject(new Error('hang')), 5000);
        opts.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(opts.signal.reason ?? new Error('aborted')); });
      });
    }
    const u = String(url);
    if (u.includes('/actions/workflows/claude-observe.yml/runs')) {
      if (listStatus !== 200) return json({ message: 'no' }, listStatus);
      return json({ workflow_runs: runs });
    }
    const jobMatch = u.match(/\/actions\/runs\/(\d+)\/jobs/);
    if (jobMatch) return json({ jobs: [jobs[jobMatch[1]]] });
    const logMatch = u.match(/\/actions\/jobs\/(\d+)\/logs/);
    if (logMatch) {
      const log = logs[logMatch[1]];
      if (log == null) return json('missing', 404);
      return json(log);
    }
    return json({ message: 'unexpected ' + u }, 500);
  };
}

const recent = new Date(now - 2 * H).toISOString();
const claudeFail = { id: 11, conclusion: 'success', steps: [{ name: 'Run anthropics/claude-code-action@abc', conclusion: 'success' }] };
const claudeSkip = { id: 22, conclusion: 'success', steps: [{ name: 'Run anthropics/claude-code-action@abc', conclusion: 'skipped' }] };
const claudeOk = { id: 33, conclusion: 'success', steps: [{ name: 'Run anthropics/claude-code-action@abc', conclusion: 'success' }] };

assert.equal((await lookup({
  repo: 'o/r', token: 't', api: 'https://api.test', now,
  fetchImpl: apiMock({
    runs: [{ id: 1, created_at: recent, conclusion: 'success' }],
    jobs: { 1: claudeFail },
    logs: { 11: auth },
  }),
})).skip, true, 'mock: earlier 401 skips');

assert.equal((await lookup({
  repo: 'o/r', token: 't', api: 'https://api.test', now,
  fetchImpl: apiMock({
    runs: [
      { id: 2, created_at: new Date(now - 1 * H).toISOString(), conclusion: 'success' },
      { id: 1, created_at: recent, conclusion: 'success' },
    ],
    jobs: { 2: claudeSkip, 1: claudeFail },
    logs: { 11: auth },
  }),
})).skip, true, 'mock: skip runs are looked through without fetching their logs');

assert.equal((await lookup({
  repo: 'o/r', token: 't', api: 'https://api.test', now,
  fetchImpl: apiMock({
    runs: [{ id: 3, created_at: recent, conclusion: 'success' }],
    jobs: { 3: claudeOk },
    logs: { 33: ok },
  }),
})).skip, false, 'mock: successful Claude step runs');

assert.equal((await lookup({
  repo: 'o/r', token: 't', api: 'https://api.test', now,
  fetchImpl: apiMock({ runs: [], jobs: {}, logs: {}, listStatus: 500 }),
})).skip, false, 'mock: HTTP 500 fails open');

assert.equal((await lookup({
  repo: 'o/r', token: 't', api: 'https://api.test', now,
  fetchImpl: apiMock({
    runs: [{ id: 1, created_at: recent, conclusion: 'success' }],
    jobs: { 1: claudeFail },
    logs: {},
  }),
})).skip, false, 'mock: missing log fails open');

assert.equal((await lookup({
  repo: 'o/r', token: 't', api: 'https://api.test', now, timeoutMs: 50, budgetMs: 80,
  fetchImpl: apiMock({ runs: [], jobs: {}, logs: {}, hang: true }),
})).skip, false, 'mock: timeout fails open');

assert.equal((await lookup({ repo: 'o/r', token: '', api: 'https://api.test' })).skip, false, 'mock: no token fails open');

const skipRuns = Array.from({ length: 8 }, (_, i) => ({ id: 100 + i, created_at: new Date(now - (i + 1) * 0.2 * H).toISOString(), conclusion: 'success' }));
const skipJobs = Object.fromEntries(skipRuns.map((r) => [r.id, { id: 200 + (r.id - 100), conclusion: 'success', steps: [{ name: 'Run anthropics/claude-code-action@abc', conclusion: 'skipped' }] }]));
assert.equal((await lookup({
  repo: 'o/r', token: 't', api: 'https://api.test', now,
  fetchImpl: apiMock({
    runs: [...skipRuns, { id: 1, created_at: recent, conclusion: 'success' }],
    jobs: { ...skipJobs, 1: claudeFail },
    logs: { 11: auth },
  }),
})).skip, true, 'mock: eight skip runs still find the 401');

const dir = mkdtempSync(join(tmpdir(), 'claude-observe-breaker-'));
const outFile = join(dir, 'github-output');
const cli = spawnSync(process.execPath, [fileURLToPath(new URL('./claude-observe-breaker.mjs', import.meta.url))], {
  encoding: 'utf8',
  env: { ...process.env, GITHUB_REPOSITORY: '', GH_TOKEN: '', GITHUB_OUTPUT: outFile },
});
assert.equal(cli.status, 0, 'cli fail-open exits 0');
assert.match(cli.stdout, /claude-observe-breaker: run \(no repository or token\)/);
assert.equal(readFileSync(outFile, 'utf8'), 'skip=false\n');
rmSync(dir, { recursive: true, force: true });

console.log('breaker decide tests: PASS');
