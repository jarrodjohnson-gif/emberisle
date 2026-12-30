// #1960: builds and posts the one comment of .github/workflows/claude-observe.yml. Claude's text arrives as structured
// output; this step, not Claude, posts it. Every HTML comment opener in the text is escaped, so no marker the flow reads
// (review-desk, owner-ok, owner-merge, merge-by-chat, owner-replaced) can appear, and no line can start a slash command.
// Anything shaped like a key or a long token is blanked too, in case a PR's text talks Claude into reading the
// environment into its answer.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MARKER = '<!-- claude-observe -->';
export const FIRST_LINE = '**Observe only.** An automated read by Claude Code. It is not a review, and no gate or merge counts it.';
const GITHUB_COMMENT_MAX = 65536;
// Only keep a long slash-separated string when it looks like a repo file path: a known file extension, no `..`,
// no key prefix, and no segment of 16+ characters that mixes letters and digits.
const PATH_SHAPED = /^(?!\/)(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.(?:[cm]?[jt]sx?|css|html|json|ya?ml|md|svg|png|webp|wasm|sh|txt)$/;
const SECRET_SEG = /^(?:gh[pousr]_|sk-|AKIA|ASIA|xox[baprs]-)|^(?=.*[A-Za-z])(?=.*\d).{16,}$/;
const isPath = (m) => PATH_SHAPED.test(m) && m.split('/').every((p) => p !== '..' && !SECRET_SEG.test(p));
export const redact = (s) => s.replace(/sk-ant-[\w-]+/g, '[redacted]').replace(/[A-Za-z0-9_\-+/=.]{40,}/g, (m) => isPath(m) ? m : '[redacted]');

export function observeComment(text, sha) {
  const head = `${MARKER}\n${FIRST_LINE}\n\n`;
  const tail = `\n\n<sub>Read at ${sha}</sub>\n`;
  // Escape first, then cut. A cut of the raw text can grow past GitHub's limit once `<!--` is escaped.
  const escaped = redact(String(text ?? '').trim())
    .replace(/<!--/g, '&lt;!--')
    .replace(/review-desk/gi, 'review desk')
    .split(/\r?\n/).map((line) => line.replace(/^(\s*)\//, '$1\\/')).join('\n');
  const room = GITHUB_COMMENT_MAX - head.length - tail.length - 1;
  const body = room > 0 ? escaped.slice(0, room) : '';
  return `${head}${body || '_No findings text was returned._'}${tail}`;
}

export async function post({ output, sha, number, repository, token, apiUrl = 'https://api.github.com', fetchImpl = fetch }) {
  const { summary } = JSON.parse(output);
  const response = await fetchImpl(`${apiUrl}/repos/${repository}/issues/${number}/comments`, {
    method: 'POST',
    headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: observeComment(summary, sha) }),
  });
  if (!response.ok) throw new Error(`GitHub API comment on #${number}: ${response.status} ${await response.text()}`);
  console.log(`claude-observe: posted ${(await response.json()).html_url}`);
}

// The error text of a failed run, from the action's execution file: only the result message's own words, cut short,
// redacted, and with no workflow command left in it.
export function failureText(messages) {
  const result = [...(Array.isArray(messages) ? messages : [])].reverse().find((m) => m?.type === 'result');
  if (!result) return 'no result message in the execution file';
  const words = [result.result, ...(Array.isArray(result.errors) ? result.errors : [])].filter((w) => typeof w === 'string' && w.trim()).join(' | ');
  return redact(words || `no error text (subtype ${result.subtype}, is_error ${result.is_error})`)
    .replace(/\s+/g, ' ').replace(/::/g, ': :').slice(0, 500);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === 'why') {
  let messages = null;
  try { messages = JSON.parse(readFileSync(process.env.EXECUTION_FILE, 'utf8')); } catch { /* reported below */ }
  console.log(`::warning::claude-observe: Claude did not finish: ${messages ? failureText(messages) : 'no execution file'}`);
} else if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await post({ output: process.env.STRUCTURED_OUTPUT, sha: process.env.HEAD_SHA, number: process.env.PR_NUMBER, repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN, apiUrl: process.env.GITHUB_API_URL });
}
