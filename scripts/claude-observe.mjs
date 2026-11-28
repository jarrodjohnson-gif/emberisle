// #1960: builds and posts the one comment of .github/workflows/claude-observe.yml. Claude's text arrives as structured
// output; this step, not Claude, posts it. Every HTML comment opener in the text is escaped, so no marker the flow reads
// (review-desk, owner-ok, owner-merge, merge-by-chat, owner-replaced) can appear, and no line can start a slash command.
import { pathToFileURL } from 'node:url';

export const MARKER = '<!-- claude-observe -->';
export const FIRST_LINE = '**Observe only.** An automated read by Claude Code. It is not a review, and no gate or merge counts it.';
const MAX = 60000;

export function observeComment(text, sha) {
  const body = String(text ?? '').trim().slice(0, MAX)
    .replace(/<!--/g, '&lt;!--')
    .replace(/review-desk/gi, 'review desk')
    .split(/\r?\n/).map((line) => line.replace(/^(\s*)\//, '$1\\/')).join('\n');
  return `${MARKER}\n${FIRST_LINE}\n\n${body || '_No findings text was returned._'}\n\n<sub>Read at ${sha}</sub>\n`;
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await post({ output: process.env.STRUCTURED_OUTPUT, sha: process.env.HEAD_SHA, number: process.env.PR_NUMBER, repository: process.env.GITHUB_REPOSITORY, token: process.env.GITHUB_TOKEN, apiUrl: process.env.GITHUB_API_URL });
}
